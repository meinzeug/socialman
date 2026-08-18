import type {
  PlatformAdapter,
  UnifiedPlatformComment,
} from "@social-man/platform-core";
import { decideRetry } from "@social-man/queue";
import { DomainError, ids, type ErrorCategory } from "@social-man/shared";

import {
  bestEffortObserveRateLimits,
  type RateLimitManager,
} from "./rate-limit-manager.js";

export interface CommentSyncLease {
  readonly id: string;
  readonly workspaceId: string;
  readonly socialAccountId: string;
  readonly platform: string;
  readonly claimedBy: string;
  readonly stateVersion: number;
  readonly cursor: string | null;
  readonly highWaterAt: Date | null;
  readonly fullScan: boolean;
  readonly cycleStartedAt: Date;
  readonly failureCount: number;
}

export interface CommentSyncFailure {
  readonly category: ErrorCategory;
  readonly safeMessage: string;
  readonly nextSyncAt: Date;
}

export interface CommentSyncRepository {
  claimDue(
    workerId: string,
    limit: number,
    staleAfterMs: number,
    fullResyncAfterMs: number,
  ): Promise<readonly CommentSyncLease[]>;
  completePage(
    lease: CommentSyncLease,
    items: readonly UnifiedPlatformComment[],
    nextCursor: string | null,
    nextCycleAt: Date,
  ): Promise<boolean>;
  fail(lease: CommentSyncLease, failure: CommentSyncFailure): Promise<boolean>;
  deferForRateLimit(lease: CommentSyncLease, resetAt: Date): Promise<boolean>;
}

export interface CommentSyncCycleResult {
  readonly claimed: number;
  readonly pages: number;
  readonly comments: number;
  readonly completedCycles: number;
  readonly retried: number;
  readonly rateLimited: number;
  readonly failed: number;
  readonly staleCompletions: number;
}

export interface CommentSyncProcessorOptions {
  readonly repository: CommentSyncRepository;
  readonly adapters: ReadonlyMap<string, PlatformAdapter>;
  readonly rateLimitManager: RateLimitManager;
  readonly workerId: string;
  readonly batchSize: number;
  readonly pageSize: number;
  readonly staleAfterMs: number;
  readonly callTimeoutMs: number;
  readonly syncIntervalMs: number;
  readonly fullResyncAfterMs: number;
  readonly now?: () => Date;
  readonly random?: () => number;
}

function failure(error: unknown): {
  readonly category: ErrorCategory;
  readonly retryable: boolean;
  readonly retryAfter?: Date;
} {
  if (error instanceof DomainError) {
    return {
      category: error.category,
      retryable: error.retryable,
      ...(error.retryAfter === undefined
        ? {}
        : { retryAfter: error.retryAfter }),
    };
  }
  return { category: "UNKNOWN_ERROR", retryable: false };
}

function abortRequested(signal: AbortSignal): boolean {
  return signal.aborted;
}

export class CommentSyncProcessor {
  private readonly now: () => Date;
  private readonly random: () => number;

  public constructor(private readonly options: CommentSyncProcessorOptions) {
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
  }

  public async processDue(
    signal: AbortSignal,
  ): Promise<CommentSyncCycleResult> {
    const totals = {
      claimed: 0,
      pages: 0,
      comments: 0,
      completedCycles: 0,
      retried: 0,
      rateLimited: 0,
      failed: 0,
      staleCompletions: 0,
    };
    if (signal.aborted) return totals;
    const leases = await this.options.repository.claimDue(
      this.options.workerId,
      this.options.batchSize,
      this.options.staleAfterMs,
      this.options.fullResyncAfterMs,
    );
    totals.claimed = leases.length;
    for (const lease of leases) {
      if (abortRequested(signal)) break;
      const outcome = await this.processLease(lease, signal);
      if (!outcome.applied) totals.staleCompletions += 1;
      else if (outcome.kind === "page") {
        totals.pages += 1;
        totals.comments += outcome.comments;
        if (outcome.completedCycle) totals.completedCycles += 1;
      } else {
        totals[outcome.kind] += 1;
      }
    }
    return totals;
  }

  private async processLease(
    lease: CommentSyncLease,
    parentSignal: AbortSignal,
  ): Promise<
    | {
        readonly applied: boolean;
        readonly kind: "page";
        readonly comments: number;
        readonly completedCycle: boolean;
      }
    | {
        readonly applied: boolean;
        readonly kind: "retried" | "rateLimited" | "failed";
      }
  > {
    const adapter = this.options.adapters.get(lease.platform);
    if (adapter?.comments?.list === undefined) {
      const applied = await this.options.repository.fail(lease, {
        category: "PLATFORM_ERROR",
        safeMessage: "Comment synchronization is unavailable for this adapter",
        nextSyncAt: new Date(this.now().getTime() + 24 * 60 * 60_000),
      });
      return { applied, kind: "failed" };
    }
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.options.callTimeoutMs,
    );
    const abortFromParent = (): void => controller.abort();
    parentSignal.addEventListener("abort", abortFromParent, { once: true });
    try {
      const context = {
        workspaceId: ids.workspace(lease.workspaceId),
        accountId: ids.account(lease.socialAccountId),
        requestId: `comment-sync:${lease.id}:${String(lease.stateVersion)}`,
        correlationId: lease.id,
        deadline: new Date(this.now().getTime() + this.options.callTimeoutMs),
        signal: controller.signal,
      };
      const request = {
        limit: this.options.pageSize,
        ...(lease.cursor === null ? {} : { cursor: lease.cursor }),
        ...(lease.highWaterAt === null || lease.fullScan
          ? {}
          : { since: lease.highWaterAt.toISOString() }),
      };
      const requirements =
        adapter.comments.getListQuotaRequirements?.(context, request) ?? [];
      if (requirements.length > 0) {
        const reservation = await this.options.rateLimitManager.reserve({
          workspaceId: lease.workspaceId,
          socialAccountId: lease.socialAccountId,
          subjectType: "SYNC_CURSOR",
          subjectId: lease.id,
          platform: lease.platform,
          operationKey: `comment-sync:${String(lease.stateVersion)}`,
          requirements,
        });
        if (!reservation.allowed) {
          const applied = await this.options.repository.deferForRateLimit(
            lease,
            reservation.resetAt,
          );
          return { applied, kind: "rateLimited" };
        }
      }
      const page = await adapter.comments.list(context, request);
      await bestEffortObserveRateLimits(
        this.options.rateLimitManager,
        adapter,
        context,
        {
          workspaceId: lease.workspaceId,
          socialAccountId: lease.socialAccountId,
          platform: lease.platform,
        },
      );
      const completedCycle = page.nextCursor === null;
      const applied = await this.options.repository.completePage(
        lease,
        page.items,
        page.nextCursor,
        new Date(this.now().getTime() + this.options.syncIntervalMs),
      );
      return {
        applied,
        kind: "page",
        comments: page.items.length,
        completedCycle,
      };
    } catch (error) {
      await bestEffortObserveRateLimits(
        this.options.rateLimitManager,
        adapter,
        {
          workspaceId: ids.workspace(lease.workspaceId),
          accountId: ids.account(lease.socialAccountId),
          requestId: `comment-sync:${lease.id}:${String(lease.stateVersion)}`,
          correlationId: lease.id,
          deadline: new Date(this.now().getTime() + this.options.callTimeoutMs),
          signal: controller.signal,
        },
        {
          workspaceId: lease.workspaceId,
          socialAccountId: lease.socialAccountId,
          platform: lease.platform,
        },
      );
      const details = failure(error);
      const decision = decideRetry({
        category: details.category,
        retryable: details.retryable,
        attempt: lease.failureCount + 1,
        maxAttempts: 8,
        now: this.now(),
        ...(details.retryAfter === undefined
          ? {}
          : { retryAfter: details.retryAfter }),
        baseDelayMs: 5_000,
        maxDelayMs: 6 * 60 * 60_000,
        random: this.random,
      });
      const retrying = decision.action === "RETRY_AT";
      const nextSyncAt = retrying
        ? decision.retryAt
        : new Date(this.now().getTime() + 24 * 60 * 60_000);
      const applied = await this.options.repository.fail(lease, {
        category: details.category,
        safeMessage: retrying
          ? "Comment synchronization will be retried"
          : "Comment synchronization requires operator review",
        nextSyncAt,
      });
      return { applied, kind: retrying ? "retried" : "failed" };
    } finally {
      clearTimeout(timeout);
      parentSignal.removeEventListener("abort", abortFromParent);
    }
  }
}
