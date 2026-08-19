import type {
  AnalyticsMetric,
  ContentKind,
  PlatformAdapter,
} from "@social-man/platform-core";
import { decideRetry } from "@social-man/queue";
import { DomainError, ids, type ErrorCategory } from "@social-man/shared";

import {
  bestEffortObserveRateLimits,
  type RateLimitManager,
} from "./rate-limit-manager.js";

export interface AnalyticsSyncLease {
  readonly id: string;
  readonly workspaceId: string;
  readonly socialAccountId: string;
  readonly platform: string;
  readonly providerAccountId: string;
  readonly claimedBy: string;
  readonly stateVersion: number;
  readonly failureCount: number;
}

export interface AnalyticsSyncFailure {
  readonly category: ErrorCategory;
  readonly safeMessage: string;
  readonly nextSyncAt: Date;
}

export interface AnalyticsPostSubject {
  readonly platformPostRecordId: string;
  readonly platformPostId: string;
  readonly contentKind: ContentKind;
  readonly publishedAt: Date;
}

export interface AnalyticsObservation {
  readonly subjectType: "ACCOUNT" | "POST";
  readonly platformPostRecordId: string | null;
  readonly platformPostId: string | null;
  readonly metric: AnalyticsMetric;
}

export interface AnalyticsSyncRepository {
  claimDue(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly AnalyticsSyncLease[]>;
  listPostSubjects(
    lease: AnalyticsSyncLease,
    publishedSince: Date,
    contentKinds: readonly ContentKind[],
    limit: number,
  ): Promise<readonly AnalyticsPostSubject[]>;
  complete(
    lease: AnalyticsSyncLease,
    observations: readonly AnalyticsObservation[],
    processedPostRecordIds: readonly string[],
    nextSyncAt: Date,
  ): Promise<boolean>;
  fail(
    lease: AnalyticsSyncLease,
    failure: AnalyticsSyncFailure,
  ): Promise<boolean>;
  deferForRateLimit(lease: AnalyticsSyncLease, resetAt: Date): Promise<boolean>;
}

export interface AnalyticsSyncResult {
  readonly claimed: number;
  readonly completed: number;
  readonly observations: number;
  readonly retried: number;
  readonly rateLimited: number;
  readonly failed: number;
  readonly staleCompletions: number;
}

export interface AnalyticsSyncProcessorOptions {
  readonly repository: AnalyticsSyncRepository;
  readonly adapters: ReadonlyMap<string, PlatformAdapter>;
  readonly rateLimitManager: RateLimitManager;
  readonly workerId: string;
  readonly batchSize: number;
  readonly staleAfterMs: number;
  readonly callTimeoutMs: number;
  readonly syncIntervalMs: number;
  readonly lookbackDays: number;
  readonly lookbackDaysByPlatform?: Readonly<Record<string, number>>;
  readonly metrics: readonly string[];
  readonly metricsByPlatform?: Readonly<Record<string, readonly string[]>>;
  readonly postAnalyticsByPlatform?: Readonly<
    Record<
      string,
      {
        readonly metrics: readonly string[];
        readonly contentKinds: readonly ContentKind[];
        readonly lookbackDays: number;
        readonly maxPostsPerCycle: number;
      }
    >
  >;
  readonly now?: () => Date;
  readonly random?: () => number;
}

function errorDetails(error: unknown): {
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

export class AnalyticsSyncProcessor {
  private readonly now: () => Date;
  private readonly random: () => number;

  public constructor(private readonly options: AnalyticsSyncProcessorOptions) {
    if (
      !Number.isInteger(options.lookbackDays) ||
      options.lookbackDays < 1 ||
      options.lookbackDays > 366 ||
      options.metrics.length < 1
    ) {
      throw new Error("Analytics sync configuration is invalid");
    }
    if (
      Object.values(options.metricsByPlatform ?? {}).some(
        (metrics) => metrics.length < 1,
      ) ||
      Object.values(options.lookbackDaysByPlatform ?? {}).some(
        (days) => !Number.isInteger(days) || days < 1 || days > 366,
      ) ||
      Object.values(options.postAnalyticsByPlatform ?? {}).some(
        (config) =>
          config.metrics.length < 1 ||
          config.contentKinds.length < 1 ||
          !Number.isInteger(config.lookbackDays) ||
          config.lookbackDays < 1 ||
          config.lookbackDays > 730 ||
          !Number.isInteger(config.maxPostsPerCycle) ||
          config.maxPostsPerCycle < 1 ||
          config.maxPostsPerCycle > 100,
      )
    ) {
      throw new Error("Platform analytics configuration is invalid");
    }
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
  }

  public async processDue(signal: AbortSignal): Promise<AnalyticsSyncResult> {
    const totals = {
      claimed: 0,
      completed: 0,
      observations: 0,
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
    );
    totals.claimed = leases.length;
    for (const lease of leases) {
      if (abortRequested(signal)) break;
      const outcome = await this.processLease(lease, signal);
      if (!outcome.applied) totals.staleCompletions += 1;
      else if (outcome.kind === "completed") {
        totals.completed += 1;
        totals.observations += outcome.observations;
      } else {
        totals[outcome.kind] += 1;
      }
    }
    return totals;
  }

  private async processLease(
    lease: AnalyticsSyncLease,
    parentSignal: AbortSignal,
  ): Promise<
    | {
        readonly applied: boolean;
        readonly kind: "completed";
        readonly observations: number;
      }
    | {
        readonly applied: boolean;
        readonly kind: "retried" | "rateLimited" | "failed";
      }
  > {
    const adapter = this.options.adapters.get(lease.platform);
    if (adapter?.analytics?.query === undefined) {
      const applied = await this.options.repository.fail(lease, {
        category: "PLATFORM_ERROR",
        safeMessage:
          "Analytics synchronization is unavailable for this adapter",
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
      const observedAt = this.now();
      const currentDay = Date.UTC(
        observedAt.getUTCFullYear(),
        observedAt.getUTCMonth(),
        observedAt.getUTCDate(),
      );
      const end = new Date(currentDay - 86_400_000);
      const lookbackDays =
        this.options.lookbackDaysByPlatform?.[lease.platform] ??
        this.options.lookbackDays;
      const start = new Date(end.getTime() - (lookbackDays - 1) * 86_400_000);
      const context = {
        workspaceId: ids.workspace(lease.workspaceId),
        accountId: ids.account(lease.socialAccountId),
        requestId: `analytics-sync:${lease.id}:${String(lease.stateVersion)}`,
        correlationId: lease.id,
        deadline: new Date(observedAt.getTime() + this.options.callTimeoutMs),
        signal: controller.signal,
      };
      const accountQuery = {
        subjectType: "ACCOUNT" as const,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        metrics:
          this.options.metricsByPlatform?.[lease.platform] ??
          this.options.metrics,
      };
      const requirements =
        adapter.analytics.getQuotaRequirements?.(context, accountQuery) ?? [];
      if (requirements.length > 0) {
        const reservation = await this.options.rateLimitManager.reserve({
          workspaceId: lease.workspaceId,
          socialAccountId: lease.socialAccountId,
          subjectType: "SYNC_CURSOR",
          subjectId: lease.id,
          platform: lease.platform,
          operationKey: `analytics-sync:${String(lease.stateVersion)}`,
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
      const accountMetrics = await adapter.analytics.query(
        context,
        accountQuery,
      );
      const observations: AnalyticsObservation[] = accountMetrics.map(
        (metric) => ({
          subjectType: "ACCOUNT",
          platformPostRecordId: null,
          platformPostId: null,
          metric,
        }),
      );
      const processedPostRecordIds: string[] = [];
      const postConfig = this.options.postAnalyticsByPlatform?.[lease.platform];
      if (postConfig !== undefined) {
        const publishedSince = new Date(
          observedAt.getTime() - postConfig.lookbackDays * 86_400_000,
        );
        const posts = await this.options.repository.listPostSubjects(
          lease,
          publishedSince,
          postConfig.contentKinds,
          postConfig.maxPostsPerCycle,
        );
        for (const post of posts) {
          if (abortRequested(parentSignal)) {
            throw new DomainError(
              "NETWORK_ERROR",
              "Analytics synchronization was cancelled",
              { retryable: true },
            );
          }
          const postQuery = {
            subjectType: "POST" as const,
            platformPostId: post.platformPostId,
            startAt: post.publishedAt.toISOString(),
            endAt: observedAt.toISOString(),
            metrics: postConfig.metrics,
          };
          const postRequirements =
            adapter.analytics.getQuotaRequirements?.(context, postQuery) ?? [];
          if (postRequirements.length > 0) {
            const reservation = await this.options.rateLimitManager.reserve({
              workspaceId: lease.workspaceId,
              socialAccountId: lease.socialAccountId,
              subjectType: "SYNC_CURSOR",
              subjectId: lease.id,
              platform: lease.platform,
              operationKey: `analytics-sync:${String(lease.stateVersion)}:${post.platformPostRecordId}`,
              requirements: postRequirements,
            });
            if (!reservation.allowed) {
              const applied = await this.options.repository.complete(
                lease,
                observations,
                processedPostRecordIds,
                reservation.resetAt,
              );
              return { applied, kind: "rateLimited" };
            }
          }
          const postMetrics = await adapter.analytics.query(context, postQuery);
          observations.push(
            ...postMetrics.map((metric) => ({
              subjectType: "POST" as const,
              platformPostRecordId: post.platformPostRecordId,
              platformPostId: post.platformPostId,
              metric,
            })),
          );
          processedPostRecordIds.push(post.platformPostRecordId);
        }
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
      const applied = await this.options.repository.complete(
        lease,
        observations,
        processedPostRecordIds,
        new Date(observedAt.getTime() + this.options.syncIntervalMs),
      );
      return {
        applied,
        kind: "completed",
        observations: observations.length,
      };
    } catch (error) {
      await bestEffortObserveRateLimits(
        this.options.rateLimitManager,
        adapter,
        {
          workspaceId: ids.workspace(lease.workspaceId),
          accountId: ids.account(lease.socialAccountId),
          requestId: `analytics-sync:${lease.id}:${String(lease.stateVersion)}`,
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
      const details = errorDetails(error);
      const decision = decideRetry({
        category: details.category,
        retryable: details.retryable,
        attempt: lease.failureCount + 1,
        maxAttempts: 8,
        now: this.now(),
        ...(details.retryAfter === undefined
          ? {}
          : { retryAfter: details.retryAfter }),
        baseDelayMs: 30_000,
        maxDelayMs: 6 * 60 * 60_000,
        random: this.random,
      });
      const retrying = decision.action === "RETRY_AT";
      const applied = await this.options.repository.fail(lease, {
        category: details.category,
        safeMessage: retrying
          ? "Analytics synchronization will be retried"
          : "Analytics synchronization requires operator review",
        nextSyncAt: retrying
          ? decision.retryAt
          : new Date(this.now().getTime() + 24 * 60 * 60_000),
      });
      return { applied, kind: retrying ? "retried" : "failed" };
    } finally {
      clearTimeout(timeout);
      parentSignal.removeEventListener("abort", abortFromParent);
    }
  }
}
