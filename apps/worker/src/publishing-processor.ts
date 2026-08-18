import type {
  PlatformAdapter,
  PublishMedia,
  PublishResult,
} from "@social-man/platform-core";
import type {
  EncryptedSecret,
  TransientSecretVault,
} from "@social-man/oauth-core";
import { DomainError, ids, type ErrorCategory } from "@social-man/shared";
import { decideRetry } from "@social-man/queue";

import {
  bestEffortObserveRateLimits,
  type RateLimitManager,
} from "./rate-limit-manager.js";

export interface PublishingTargetLease {
  readonly id: string;
  readonly workspaceId: string;
  readonly socialAccountId: string;
  readonly platform: string;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly kind: "TEXT" | "IMAGE" | "VIDEO" | "SHORT" | "STORY";
  readonly title: string | null;
  readonly text: string;
  readonly platformFields: Readonly<Record<string, unknown>>;
  readonly media: readonly PublishingMediaLease[];
  readonly thumbnail: PublishingMediaLease | null;
  readonly providerOperationState: EncryptedSecret | null;
}

export interface PublishingMediaLease {
  readonly mediaAssetId: string;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationSeconds: number | null;
}

export interface MediaDownloadUrlSigner {
  createDownloadUrl(
    key: string,
    expiresInSeconds: number,
  ): Promise<{ readonly url: string; readonly expiresAt: Date }>;
}

export interface PublishingFailure {
  readonly category: ErrorCategory;
  readonly providerCode: string | null;
  readonly safeMessage: string;
  readonly retryable: boolean;
  readonly nextStatus:
    "RETRYING" | "WAITING_RATE_LIMIT" | "RECONCILING" | "FAILED";
  readonly nextAttemptAt: Date | null;
}

export interface PublishingRepository {
  claimDueTargets(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly PublishingTargetLease[]>;
  completePublished(
    target: PublishingTargetLease,
    result: PublishResult,
  ): Promise<boolean>;
  completeFailed(
    target: PublishingTargetLease,
    failure: PublishingFailure,
  ): Promise<boolean>;
  checkpointProviderOperation(
    target: PublishingTargetLease,
    encryptedState: EncryptedSecret,
  ): Promise<boolean>;
  deferForRateLimit(
    target: PublishingTargetLease,
    resetAt: Date,
    quotaTypes: readonly string[],
  ): Promise<boolean>;
}

export interface PublishingCycleResult {
  readonly claimed: number;
  readonly published: number;
  readonly retried: number;
  readonly reconciling: number;
  readonly rateLimited: number;
  readonly failed: number;
  readonly staleCompletions: number;
}

export interface PublishingProcessorOptions {
  readonly repository: PublishingRepository;
  readonly adapters: ReadonlyMap<string, PlatformAdapter>;
  readonly workerId: string;
  readonly batchSize: number;
  readonly staleAfterMs: number;
  readonly callTimeoutMs: number;
  readonly mediaUrlSigner?: MediaDownloadUrlSigner;
  readonly operationStateVault?: TransientSecretVault;
  readonly rateLimitManager?: RateLimitManager;
  readonly now?: () => Date;
  readonly random?: () => number;
}

function safeFailure(error: unknown): {
  readonly category: ErrorCategory;
  readonly providerCode: string | null;
  readonly retryAfter: Date | undefined;
  readonly retryable: boolean;
} {
  if (error instanceof DomainError) {
    const providerCode =
      "providerCode" in error && typeof error.providerCode === "string"
        ? error.providerCode
        : null;
    return {
      category: error.category,
      providerCode,
      retryAfter: error.retryAfter,
      retryable: error.retryable,
    };
  }
  return {
    category: "UNKNOWN_ERROR",
    providerCode: null,
    retryAfter: undefined,
    retryable: false,
  };
}

function abortRequested(signal: AbortSignal): boolean {
  return signal.aborted;
}

export class PublishingProcessor {
  private readonly now: () => Date;
  private readonly random: () => number;

  public constructor(private readonly options: PublishingProcessorOptions) {
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
  }

  public async processDue(signal: AbortSignal): Promise<PublishingCycleResult> {
    if (signal.aborted) {
      return {
        claimed: 0,
        published: 0,
        retried: 0,
        reconciling: 0,
        rateLimited: 0,
        failed: 0,
        staleCompletions: 0,
      };
    }
    const targets = await this.options.repository.claimDueTargets(
      this.options.workerId,
      this.options.batchSize,
      this.options.staleAfterMs,
    );
    const totals = {
      claimed: targets.length,
      published: 0,
      retried: 0,
      reconciling: 0,
      rateLimited: 0,
      failed: 0,
      staleCompletions: 0,
    };

    for (const target of targets) {
      if (abortRequested(signal)) {
        break;
      }
      const completed = await this.processTarget(target, signal);
      if (!completed.applied) {
        totals.staleCompletions += 1;
      } else {
        totals[completed.outcome] += 1;
      }
    }
    return totals;
  }

  private async processTarget(
    target: PublishingTargetLease,
    parentSignal: AbortSignal,
  ): Promise<{
    readonly applied: boolean;
    readonly outcome:
      "published" | "retried" | "reconciling" | "rateLimited" | "failed";
  }> {
    const adapter = this.options.adapters.get(target.platform);
    if (adapter?.publishing === undefined) {
      const applied = await this.options.repository.completeFailed(target, {
        category: "PLATFORM_ERROR",
        providerCode: null,
        safeMessage: "Publishing is unavailable for this platform adapter",
        retryable: false,
        nextStatus: "FAILED",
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
    let result: PublishResult;
    try {
      const media = await this.resolveMedia(
        target,
        adapter.publishing.mediaUrlTtlSeconds ?? 15 * 60,
      );
      const providerOperationState =
        await this.readProviderOperationState(target);
      const context = {
        workspaceId: ids.workspace(target.workspaceId),
        accountId: ids.account(target.socialAccountId),
        requestId: `publish:${target.id}:${String(target.attemptNumber)}`,
        correlationId: target.correlationId,
        deadline: new Date(this.now().getTime() + this.options.callTimeoutMs),
        signal: controller.signal,
        idempotencyKey: target.idempotencyKey,
        ...(providerOperationState === undefined
          ? {}
          : { providerOperationState }),
        checkpointProviderOperation: async (
          state: Readonly<Record<string, unknown>>,
        ) => {
          await this.checkpointProviderOperation(target, state);
        },
      };
      const publishRequest = {
        targetId: ids.publishingTarget(target.id),
        kind: target.kind,
        title: target.title,
        text: target.text,
        media,
        thumbnail: await this.resolveThumbnail(
          target,
          adapter.publishing.mediaUrlTtlSeconds ?? 15 * 60,
        ),
        platformFields: target.platformFields,
      };
      const quotaRequirements =
        adapter.publishing.getQuotaRequirements?.(context, publishRequest) ??
        [];
      if (quotaRequirements.length > 0) {
        if (this.options.rateLimitManager === undefined) {
          throw new DomainError(
            "UNKNOWN_ERROR",
            "Provider quota manager is unavailable",
          );
        }
        const reservation = await this.options.rateLimitManager.reserve({
          workspaceId: target.workspaceId,
          socialAccountId: target.socialAccountId,
          subjectType: "PUBLISHING_TARGET",
          subjectId: target.id,
          publishingTargetId: target.id,
          platform: target.platform,
          operationKey: `publish:${String(target.attemptNumber)}`,
          requirements: quotaRequirements,
        });
        if (!reservation.allowed) {
          const applied = await this.options.repository.deferForRateLimit(
            target,
            reservation.resetAt,
            reservation.quotaTypes,
          );
          return { applied, outcome: "rateLimited" };
        }
      }
      result = await adapter.publishing.publish(context, publishRequest);
      if (this.options.rateLimitManager !== undefined) {
        await bestEffortObserveRateLimits(
          this.options.rateLimitManager,
          adapter,
          context,
          {
            workspaceId: target.workspaceId,
            socialAccountId: target.socialAccountId,
            platform: target.platform,
          },
        );
      }
    } catch (error) {
      if (this.options.rateLimitManager !== undefined) {
        await bestEffortObserveRateLimits(
          this.options.rateLimitManager,
          adapter,
          {
            workspaceId: ids.workspace(target.workspaceId),
            accountId: ids.account(target.socialAccountId),
            requestId: `publish:${target.id}:${String(target.attemptNumber)}`,
            correlationId: target.correlationId,
            deadline: new Date(
              this.now().getTime() + this.options.callTimeoutMs,
            ),
            signal: controller.signal,
            idempotencyKey: target.idempotencyKey,
          },
          {
            workspaceId: target.workspaceId,
            socialAccountId: target.socialAccountId,
            platform: target.platform,
          },
        );
      }
      return await this.completeAdapterFailure(target, error);
    } finally {
      clearTimeout(timeout);
      parentSignal.removeEventListener("abort", abortFromParent);
    }

    if (result.status === "PUBLISHED") {
      const applied = await this.options.repository.completePublished(
        target,
        result,
      );
      return { applied, outcome: "published" };
    }
    const applied = await this.options.repository.completeFailed(target, {
      category: "OUTCOME_UNKNOWN",
      providerCode: null,
      safeMessage: "Publishing outcome requires reconciliation",
      retryable: true,
      nextStatus: "RECONCILING",
      nextAttemptAt: new Date(this.now().getTime() + 30_000),
    });
    return { applied, outcome: "reconciling" };
  }

  private async resolveMedia(
    target: PublishingTargetLease,
    expiresInSeconds: number,
  ): Promise<readonly PublishMedia[]> {
    if (target.media.length === 0) return [];
    if (this.options.mediaUrlSigner === undefined) {
      throw new DomainError(
        "MEDIA_ERROR",
        "Media URL signing is unavailable in this worker",
      );
    }
    return Promise.all(
      target.media.map(async (media) => {
        const signed = await this.options.mediaUrlSigner?.createDownloadUrl(
          media.storageKey,
          expiresInSeconds,
        );
        if (signed === undefined) {
          throw new DomainError(
            "MEDIA_ERROR",
            "Media URL signing is unavailable in this worker",
          );
        }
        return {
          mediaAssetId: media.mediaAssetId,
          downloadUrl: signed.url,
          mimeType: media.mimeType,
          sha256: media.sha256,
          sizeBytes: media.sizeBytes,
          width: media.width,
          height: media.height,
          durationSeconds: media.durationSeconds,
        };
      }),
    );
  }

  private async resolveThumbnail(
    target: PublishingTargetLease,
    expiresInSeconds: number,
  ): Promise<PublishMedia | null> {
    if (target.thumbnail === null) return null;
    const [thumbnail] = await this.resolveMedia(
      {
        ...target,
        media: [target.thumbnail],
      },
      expiresInSeconds,
    );
    return thumbnail ?? null;
  }

  private async readProviderOperationState(
    target: PublishingTargetLease,
  ): Promise<Readonly<Record<string, unknown>> | undefined> {
    if (target.providerOperationState === null) return undefined;
    if (this.options.operationStateVault === undefined) {
      throw new DomainError(
        "UNKNOWN_ERROR",
        "Provider operation state vault is unavailable",
      );
    }
    const plaintext = await this.options.operationStateVault.decrypt(
      target.providerOperationState,
      this.operationStateBinding(target),
    );
    const parsed: unknown = JSON.parse(plaintext);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new DomainError(
        "UNKNOWN_ERROR",
        "Provider operation state is invalid",
      );
    }
    return parsed as Readonly<Record<string, unknown>>;
  }

  private async checkpointProviderOperation(
    target: PublishingTargetLease,
    state: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (this.options.operationStateVault === undefined) {
      throw new DomainError(
        "UNKNOWN_ERROR",
        "Provider operation state vault is unavailable",
      );
    }
    const serialized = JSON.stringify(state);
    if (Buffer.byteLength(serialized, "utf8") > 65_536) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Provider operation state is too large",
      );
    }
    const encrypted = await this.options.operationStateVault.encrypt(
      serialized,
      this.operationStateBinding(target),
    );
    const applied = await this.options.repository.checkpointProviderOperation(
      target,
      encrypted,
    );
    if (!applied) {
      throw new DomainError(
        "OUTCOME_UNKNOWN",
        "Publishing lease changed before provider checkpoint",
        { retryable: true },
      );
    }
  }

  private operationStateBinding(target: PublishingTargetLease): string {
    return `publishing-target:${target.workspaceId}:${target.id}`;
  }

  private async completeAdapterFailure(
    target: PublishingTargetLease,
    error: unknown,
  ): Promise<{
    readonly applied: boolean;
    readonly outcome: "retried" | "reconciling" | "rateLimited" | "failed";
  }> {
    const failure = safeFailure(error);
    const decision = decideRetry({
      category: failure.category,
      retryable: failure.retryable,
      attempt: target.attemptNumber,
      maxAttempts: target.maxAttempts,
      now: this.now(),
      ...(failure.retryAfter === undefined
        ? {}
        : { retryAfter: failure.retryAfter }),
      baseDelayMs: 1_000,
      maxDelayMs: 15 * 60 * 1_000,
      random: this.random,
    });
    const nextStatus =
      failure.category === "RATE_LIMIT" && decision.action === "RETRY_AT"
        ? "WAITING_RATE_LIMIT"
        : decision.action === "RECONCILE"
          ? "RECONCILING"
          : decision.action === "RETRY_AT"
            ? "RETRYING"
            : "FAILED";
    const nextAttemptAt =
      decision.action === "RETRY_AT"
        ? decision.retryAt
        : decision.action === "RECONCILE"
          ? new Date(this.now().getTime() + 30_000)
          : null;
    const applied = await this.options.repository.completeFailed(target, {
      category: failure.category,
      providerCode: failure.providerCode,
      safeMessage:
        failure.category === "RATE_LIMIT"
          ? "Platform rate limit reached"
          : "Platform publishing request failed",
      retryable: failure.retryable,
      nextStatus,
      nextAttemptAt,
    });
    return {
      applied,
      outcome:
        nextStatus === "WAITING_RATE_LIMIT"
          ? "rateLimited"
          : nextStatus === "RETRYING"
            ? "retried"
            : nextStatus === "RECONCILING"
              ? "reconciling"
              : "failed",
    };
  }
}
