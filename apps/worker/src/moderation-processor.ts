import type {
  CommentMutationResult,
  PlatformAdapter,
} from "@social-man/platform-core";
import { decideRetry } from "@social-man/queue";
import { DomainError, ids, type ErrorCategory } from "@social-man/shared";

import {
  bestEffortObserveRateLimits,
  type RateLimitManager,
} from "./rate-limit-manager.js";

export interface ModerationLease {
  readonly id: string;
  readonly workspaceId: string;
  readonly commentId: string;
  readonly socialAccountId: string;
  readonly platform: string;
  readonly platformCommentId: string;
  readonly action: "REPLY" | "HIDE" | "UNHIDE" | "DELETE";
  readonly requestedPayload: Readonly<Record<string, unknown>>;
  readonly idempotencyKey: string;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
}

export interface ModerationFailure {
  readonly status: "APPROVED" | "FAILED";
  readonly category: ErrorCategory;
  readonly safeMessage: string;
  readonly nextAttemptAt: Date | null;
}

export interface ModerationRepository {
  claimDueActions(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly ModerationLease[]>;
  completeAction(
    lease: ModerationLease,
    result: CommentMutationResult,
  ): Promise<boolean>;
  failAction(
    lease: ModerationLease,
    failure: ModerationFailure,
  ): Promise<boolean>;
  deferForRateLimit(lease: ModerationLease, resetAt: Date): Promise<boolean>;
}

export interface ModerationCycleResult {
  readonly claimed: number;
  readonly completed: number;
  readonly retried: number;
  readonly failed: number;
  readonly rateLimited: number;
  readonly staleCompletions: number;
}

export interface ModerationProcessorOptions {
  readonly repository: ModerationRepository;
  readonly adapters: ReadonlyMap<string, PlatformAdapter>;
  readonly workerId: string;
  readonly batchSize: number;
  readonly staleAfterMs: number;
  readonly callTimeoutMs: number;
  readonly rateLimitManager: RateLimitManager;
  readonly now?: () => Date;
  readonly random?: () => number;
}

function failureDetails(error: unknown): {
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

function replyText(lease: ModerationLease): string {
  const value = lease.requestedPayload["text"];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Reply action is missing validated reply text",
    );
  }
  return value.trim();
}

function abortRequested(signal: AbortSignal): boolean {
  return signal.aborted;
}

export class ModerationProcessor {
  private readonly now: () => Date;
  private readonly random: () => number;

  public constructor(private readonly options: ModerationProcessorOptions) {
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
  }

  public async processDue(signal: AbortSignal): Promise<ModerationCycleResult> {
    if (signal.aborted) {
      return {
        claimed: 0,
        completed: 0,
        retried: 0,
        failed: 0,
        rateLimited: 0,
        staleCompletions: 0,
      };
    }
    const leases = await this.options.repository.claimDueActions(
      this.options.workerId,
      this.options.batchSize,
      this.options.staleAfterMs,
    );
    const totals = {
      claimed: leases.length,
      completed: 0,
      retried: 0,
      failed: 0,
      rateLimited: 0,
      staleCompletions: 0,
    };
    for (const lease of leases) {
      if (abortRequested(signal)) {
        break;
      }
      const outcome = await this.processLease(lease, signal);
      if (!outcome.applied) {
        totals.staleCompletions += 1;
      } else {
        totals[outcome.outcome] += 1;
      }
    }
    return totals;
  }

  private async processLease(
    lease: ModerationLease,
    parentSignal: AbortSignal,
  ): Promise<{
    readonly applied: boolean;
    readonly outcome: "completed" | "retried" | "failed" | "rateLimited";
  }> {
    const adapter = this.options.adapters.get(lease.platform);
    const commentOperationAvailable =
      lease.action === "REPLY"
        ? adapter?.comments?.reply !== undefined
        : adapter?.comments?.moderate !== undefined;
    if (!commentOperationAvailable || adapter?.comments === undefined) {
      const applied = await this.options.repository.failAction(lease, {
        status: "FAILED",
        category: "PLATFORM_ERROR",
        safeMessage:
          "Comment mutations are unavailable for this platform adapter",
        nextAttemptAt: null,
      });
      return { applied, outcome: "failed" };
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
        requestId: `moderation:${lease.id}:${String(lease.attemptNumber)}`,
        correlationId: lease.id,
        deadline: new Date(this.now().getTime() + this.options.callTimeoutMs),
        signal: controller.signal,
        idempotencyKey: lease.idempotencyKey,
      };
      const replyRequest =
        lease.action === "REPLY"
          ? {
              platformCommentId: lease.platformCommentId,
              text: replyText(lease),
            }
          : undefined;
      const requirements =
        lease.action === "REPLY"
          ? (adapter.comments.getReplyQuotaRequirements?.(
              context,
              replyRequest ?? {
                platformCommentId: lease.platformCommentId,
                text: replyText(lease),
              },
            ) ?? [])
          : (adapter.comments.getModerationQuotaRequirements?.(
              context,
              lease.platformCommentId,
              lease.action,
            ) ?? []);
      if (requirements.length > 0) {
        const reservation = await this.options.rateLimitManager.reserve({
          workspaceId: lease.workspaceId,
          socialAccountId: lease.socialAccountId,
          subjectType: "MODERATION_ACTION",
          subjectId: lease.id,
          platform: lease.platform,
          operationKey: `moderation:${String(lease.stateVersion)}`,
          requirements,
        });
        if (!reservation.allowed) {
          const applied = await this.options.repository.deferForRateLimit(
            lease,
            reservation.resetAt,
          );
          return { applied, outcome: "rateLimited" };
        }
      }
      let result: CommentMutationResult;
      if (lease.action === "REPLY") {
        if (adapter.comments.reply === undefined) {
          throw new DomainError(
            "PLATFORM_ERROR",
            "Comment reply operation is unavailable",
          );
        }
        if (replyRequest === undefined) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Reply action is missing validated reply text",
          );
        }
        result = await adapter.comments.reply(context, replyRequest);
      } else {
        if (adapter.comments.moderate === undefined) {
          throw new DomainError(
            "PLATFORM_ERROR",
            "Comment moderation operation is unavailable",
          );
        }
        result = await adapter.comments.moderate(
          context,
          lease.platformCommentId,
          lease.action,
        );
      }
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
      const applied = await this.options.repository.completeAction(
        lease,
        result,
      );
      return { applied, outcome: "completed" };
    } catch (error) {
      await bestEffortObserveRateLimits(
        this.options.rateLimitManager,
        adapter,
        {
          workspaceId: ids.workspace(lease.workspaceId),
          accountId: ids.account(lease.socialAccountId),
          requestId: `moderation:${lease.id}:${String(lease.attemptNumber)}`,
          correlationId: lease.id,
          deadline: new Date(this.now().getTime() + this.options.callTimeoutMs),
          signal: controller.signal,
          idempotencyKey: lease.idempotencyKey,
        },
        {
          workspaceId: lease.workspaceId,
          socialAccountId: lease.socialAccountId,
          platform: lease.platform,
        },
      );
      const failure = failureDetails(error);
      const decision = decideRetry({
        category: failure.category,
        retryable: failure.retryable,
        attempt: lease.attemptNumber,
        maxAttempts: lease.maxAttempts,
        now: this.now(),
        ...(failure.retryAfter === undefined
          ? {}
          : { retryAfter: failure.retryAfter }),
        baseDelayMs: 1_000,
        maxDelayMs: 15 * 60_000,
        random: this.random,
      });
      const retry = decision.action === "RETRY_AT";
      const applied = await this.options.repository.failAction(lease, {
        status: retry ? "APPROVED" : "FAILED",
        category: failure.category,
        safeMessage: retry
          ? "Platform moderation action will be retried"
          : "Platform moderation action failed",
        nextAttemptAt: retry ? decision.retryAt : null,
      });
      return { applied, outcome: retry ? "retried" : "failed" };
    } finally {
      clearTimeout(timeout);
      parentSignal.removeEventListener("abort", abortFromParent);
    }
  }
}
