import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  inspectFile,
  probeMediaFile,
  type InspectedFile,
  type MediaProbe,
  type ObjectStorage,
} from "@social-man/media";
import { decideRetry } from "@social-man/queue";
import { DomainError, type ErrorCategory } from "@social-man/shared";

export interface MediaLease {
  readonly id: string;
  readonly workspaceId: string;
  readonly storageKey: string;
  readonly declaredMimeType: string;
  readonly declaredSizeBytes: number;
  readonly declaredKind: "IMAGE" | "VIDEO";
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
}

export interface MediaInspectionResult {
  readonly file: InspectedFile;
  readonly probe: MediaProbe;
}

export interface MediaFailure {
  readonly state: "QUARANTINED" | "REJECTED";
  readonly category: ErrorCategory;
  readonly safeMessage: string;
  readonly nextAttemptAt: Date | null;
}

export interface MediaRepository {
  claimDueMedia(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly MediaLease[]>;
  completeMedia(
    lease: MediaLease,
    inspection: MediaInspectionResult,
  ): Promise<boolean>;
  failMedia(lease: MediaLease, failure: MediaFailure): Promise<boolean>;
}

export interface MediaProcessorOptions {
  readonly repository: MediaRepository;
  readonly storage: ObjectStorage;
  readonly workerId: string;
  readonly batchSize: number;
  readonly staleAfterMs: number;
  readonly processingTimeoutMs: number;
  readonly maxFileSizeBytes: number;
  readonly now?: () => Date;
  readonly random?: () => number;
}

export interface MediaCycleResult {
  readonly claimed: number;
  readonly completed: number;
  readonly retried: number;
  readonly rejected: number;
  readonly staleCompletions: number;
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
  return { category: "MEDIA_ERROR", retryable: false };
}

function abortRequested(signal: AbortSignal): boolean {
  return signal.aborted;
}

export class MediaProcessor {
  private readonly now: () => Date;
  private readonly random: () => number;

  public constructor(private readonly options: MediaProcessorOptions) {
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
  }

  public async processDue(signal: AbortSignal): Promise<MediaCycleResult> {
    if (signal.aborted) {
      return {
        claimed: 0,
        completed: 0,
        retried: 0,
        rejected: 0,
        staleCompletions: 0,
      };
    }
    const leases = await this.options.repository.claimDueMedia(
      this.options.workerId,
      this.options.batchSize,
      this.options.staleAfterMs,
    );
    const totals = {
      claimed: leases.length,
      completed: 0,
      retried: 0,
      rejected: 0,
      staleCompletions: 0,
    };
    for (const lease of leases) {
      if (abortRequested(signal)) break;
      const result = await this.processLease(lease, signal);
      if (!result.applied) totals.staleCompletions += 1;
      else totals[result.outcome] += 1;
    }
    return totals;
  }

  private async processLease(
    lease: MediaLease,
    parentSignal: AbortSignal,
  ): Promise<{
    readonly applied: boolean;
    readonly outcome: "completed" | "retried" | "rejected";
  }> {
    const directory = await mkdtemp(join(tmpdir(), "socialman-media-"));
    const localPath = join(directory, "original");
    const controller = new AbortController();
    const abortFromParent = (): void => controller.abort();
    parentSignal.addEventListener("abort", abortFromParent, { once: true });
    const timeout = setTimeout(
      () => controller.abort(),
      this.options.processingTimeoutMs,
    );
    try {
      const maximum = Math.min(
        lease.declaredSizeBytes,
        this.options.maxFileSizeBytes,
      );
      await this.options.storage.downloadToFile(
        lease.storageKey,
        localPath,
        maximum,
        controller.signal,
      );
      const file = await inspectFile(localPath);
      if (file.sizeBytes !== lease.declaredSizeBytes) {
        throw new DomainError(
          "MEDIA_ERROR",
          "Downloaded media size differs from the declared upload size",
        );
      }
      if (file.kind !== lease.declaredKind) {
        throw new DomainError(
          "MEDIA_ERROR",
          "Detected media kind differs from the declared kind",
        );
      }
      if (file.detectedMimeType !== lease.declaredMimeType) {
        throw new DomainError(
          "MEDIA_ERROR",
          "Detected media type differs from the declared content type",
        );
      }
      const probe = await probeMediaFile(localPath, {
        timeoutMs: Math.min(this.options.processingTimeoutMs, 60_000),
        signal: controller.signal,
      });
      const applied = await this.options.repository.completeMedia(lease, {
        file,
        probe,
      });
      return { applied, outcome: "completed" };
    } catch (error) {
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
        baseDelayMs: 2_000,
        maxDelayMs: 5 * 60_000,
        random: this.random,
      });
      const retry = decision.action === "RETRY_AT";
      const applied = await this.options.repository.failMedia(lease, {
        state: retry ? "QUARANTINED" : "REJECTED",
        category: failure.category,
        safeMessage: retry
          ? "Media inspection will be retried"
          : "Uploaded media failed security or format inspection",
        nextAttemptAt: retry ? decision.retryAt : null,
      });
      return { applied, outcome: retry ? "retried" : "rejected" };
    } finally {
      clearTimeout(timeout);
      parentSignal.removeEventListener("abort", abortFromParent);
      await rm(directory, { recursive: true, force: true });
    }
  }
}
