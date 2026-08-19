import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { finished } from "node:stream/promises";

import type { ObjectStorage } from "@social-man/media";
import { decideRetry } from "@social-man/queue";
import { DomainError, type ErrorCategory } from "@social-man/shared";

export const PRIVACY_EXPORT_TABLES = [
  "brands",
  "social_accounts",
  "oauth_credentials",
  "oauth_authorization_states",
  "account_capabilities",
  "media_assets",
  "media_variants",
  "content_items",
  "content_variants",
  "publishing_jobs",
  "publishing_targets",
  "publishing_attempts",
  "platform_posts",
  "comment_threads",
  "comments",
  "ai_provider_configs",
  "ai_analyses",
  "ai_tool_requests",
  "ai_usage_records",
  "ai_budget_reservations",
  "moderation_rules",
  "moderation_rule_evaluations",
  "moderation_actions",
  "moderation_bulk_previews",
  "webhook_events",
  "sync_cursors",
  "outbox_events",
  "analytics_snapshots",
  "rate_limit_buckets",
  "provider_quota_debits",
  "audit_logs",
  "notifications",
] as const;

export type PrivacyExportTable = (typeof PRIVACY_EXPORT_TABLES)[number];

export interface PrivacyExportLease {
  readonly id: string;
  readonly workspaceId: string;
  readonly requestedById: string;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly availabilityDays: number;
}

export interface PrivacyDeletionLease {
  readonly id: string;
  readonly workspaceId: string;
  readonly requestedById: string;
  readonly requestedAt: Date;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
}

export interface PrivacyExportHeader {
  readonly workspace: Readonly<Record<string, unknown>>;
  readonly members: readonly Readonly<Record<string, unknown>>[];
  readonly retentionPolicy: Readonly<Record<string, unknown>>;
}

export interface PrivacyExportRow {
  readonly cursor: string;
  readonly dataJson: string;
}

export interface PrivacyObject {
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string | null;
  readonly mimeType: string | null;
}

export interface ExpiredPrivacyExport {
  readonly id: string;
  readonly workspaceId: string;
  readonly objectKey: string;
}

export interface PrivacyFailure {
  readonly retry: boolean;
  readonly category: ErrorCategory;
  readonly safeMessage: string;
  readonly retryAt: Date | null;
}

export interface PrivacyRepository {
  applyRetentionBatch(limit: number): Promise<number>;
  listExpiredExports(limit: number): Promise<readonly ExpiredPrivacyExport[]>;
  markExportExpired(exportId: string, objectKey: string): Promise<boolean>;
  claimExports(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly PrivacyExportLease[]>;
  loadExportHeader(lease: PrivacyExportLease): Promise<PrivacyExportHeader>;
  listExportRows(
    lease: PrivacyExportLease,
    table: PrivacyExportTable,
    afterId: string | null,
    limit: number,
  ): Promise<readonly PrivacyExportRow[]>;
  listWorkspaceObjects(
    workspaceId: string,
    includePrivacyExports: boolean,
  ): Promise<readonly PrivacyObject[]>;
  completeExport(
    lease: PrivacyExportLease,
    result: {
      readonly objectKey: string;
      readonly sha256: string;
      readonly sizeBytes: number;
      readonly manifest: Readonly<Record<string, unknown>>;
      readonly expiresAt: Date;
    },
  ): Promise<boolean>;
  failExport(
    lease: PrivacyExportLease,
    failure: PrivacyFailure,
  ): Promise<boolean>;
  claimDeletions(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly PrivacyDeletionLease[]>;
  listCredentialAccountIds(workspaceId: string): Promise<readonly string[]>;
  completeDeletion(
    lease: PrivacyDeletionLease,
    deletedObjectCount: number,
  ): Promise<boolean>;
  failDeletion(
    lease: PrivacyDeletionLease,
    failure: PrivacyFailure,
  ): Promise<boolean>;
}

export interface PrivacyProcessorOptions {
  readonly repository: PrivacyRepository;
  readonly storage: ObjectStorage;
  readonly workerId: string;
  readonly batchSize: number;
  readonly staleAfterMs: number;
  readonly processingTimeoutMs: number;
  readonly exportPageSize?: number;
  readonly now?: () => Date;
  readonly random?: () => number;
  readonly archiveDirectory?: (
    directory: string,
    outputPath: string,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly disconnectAccount: (input: {
    readonly workspaceId: string;
    readonly accountId: string;
    readonly userId: string;
    readonly correlationId: string;
  }) => Promise<void>;
}

export interface PrivacyCycleResult {
  readonly retentionPoliciesApplied: number;
  readonly exportsCompleted: number;
  readonly exportsRetried: number;
  readonly exportsFailed: number;
  readonly exportsExpired: number;
  readonly deletionsCompleted: number;
  readonly deletionsRetried: number;
  readonly deletionsFailed: number;
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

async function writeLine(
  destination: ReturnType<typeof createWriteStream>,
  value: string,
): Promise<void> {
  if (!destination.write(`${value}\n`, "utf8")) {
    await once(destination, "drain");
  }
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(
    path,
  ) as unknown as AsyncIterable<Uint8Array>) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

async function defaultArchiveDirectory(
  directory: string,
  outputPath: string,
  signal: AbortSignal,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "tar",
      ["-czf", outputPath, "-C", directory, "data.ndjson", "objects"],
      { shell: false, stdio: ["ignore", "ignore", "pipe"], signal },
    );
    let settled = false;
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 2_048) stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolve();
      else {
        reject(
          new DomainError("MEDIA_ERROR", "Privacy archive creation failed", {
            details: { exitCode: code, diagnostic: stderr.slice(0, 500) },
          }),
        );
      }
    });
  });
}

function failureDetails(
  error: unknown,
  attempt: number,
  maxAttempts: number,
  now: Date,
  random: () => number,
): PrivacyFailure {
  const category =
    error instanceof DomainError ? error.category : "UNKNOWN_ERROR";
  const retryable = error instanceof DomainError ? error.retryable : true;
  const decision = decideRetry({
    category,
    retryable,
    attempt,
    maxAttempts,
    now,
    baseDelayMs: 5_000,
    maxDelayMs: 30 * 60_000,
    random,
  });
  return {
    retry: decision.action === "RETRY_AT",
    category,
    safeMessage:
      decision.action === "RETRY_AT"
        ? "Privacy operation will be retried"
        : "Privacy operation requires operator review",
    retryAt: decision.action === "RETRY_AT" ? decision.retryAt : null,
  };
}

export class PrivacyProcessor {
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly archiveDirectory: NonNullable<
    PrivacyProcessorOptions["archiveDirectory"]
  >;

  public constructor(private readonly options: PrivacyProcessorOptions) {
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.archiveDirectory = options.archiveDirectory ?? defaultArchiveDirectory;
  }

  public async processDue(signal: AbortSignal): Promise<PrivacyCycleResult> {
    const result: PrivacyCycleResult = {
      retentionPoliciesApplied: 0,
      exportsCompleted: 0,
      exportsRetried: 0,
      exportsFailed: 0,
      exportsExpired: 0,
      deletionsCompleted: 0,
      deletionsRetried: 0,
      deletionsFailed: 0,
    };
    if (isAborted(signal)) return result;
    const retentionPoliciesApplied =
      await this.options.repository.applyRetentionBatch(
        Math.min(this.options.batchSize, 10),
      );
    let exportsExpired = 0;
    const expired = await this.options.repository.listExpiredExports(
      this.options.batchSize,
    );
    for (const item of expired) {
      if (isAborted(signal)) break;
      await this.options.storage.deleteObject(item.objectKey, signal);
      if (
        await this.options.repository.markExportExpired(item.id, item.objectKey)
      ) {
        exportsExpired += 1;
      }
    }
    let exportsCompleted = 0;
    let exportsRetried = 0;
    let exportsFailed = 0;
    const exports = await this.options.repository.claimExports(
      this.options.workerId,
      Math.min(this.options.batchSize, 2),
      this.options.staleAfterMs,
    );
    for (const lease of exports) {
      if (isAborted(signal)) break;
      const outcome = await this.processExport(lease, signal);
      if (outcome === "completed") exportsCompleted += 1;
      else if (outcome === "retried") exportsRetried += 1;
      else exportsFailed += 1;
    }
    let deletionsCompleted = 0;
    let deletionsRetried = 0;
    let deletionsFailed = 0;
    const deletions = await this.options.repository.claimDeletions(
      this.options.workerId,
      Math.min(this.options.batchSize, 2),
      this.options.staleAfterMs,
    );
    for (const lease of deletions) {
      if (isAborted(signal)) break;
      const outcome = await this.processDeletion(lease, signal);
      if (outcome === "completed") deletionsCompleted += 1;
      else if (outcome === "retried") deletionsRetried += 1;
      else deletionsFailed += 1;
    }
    return {
      retentionPoliciesApplied,
      exportsCompleted,
      exportsRetried,
      exportsFailed,
      exportsExpired,
      deletionsCompleted,
      deletionsRetried,
      deletionsFailed,
    };
  }

  private async processExport(
    lease: PrivacyExportLease,
    parentSignal: AbortSignal,
  ): Promise<"completed" | "retried" | "failed"> {
    const directory = await mkdtemp(join(tmpdir(), "socialman-privacy-"));
    const bundleDirectory = join(directory, "bundle");
    const objectDirectory = join(bundleDirectory, "objects");
    const dataPath = join(bundleDirectory, "data.ndjson");
    const archivePath = join(directory, "workspace-export.tar.gz");
    const timeoutSignal = AbortSignal.timeout(this.options.processingTimeoutMs);
    const signal = AbortSignal.any([parentSignal, timeoutSignal]);
    try {
      await mkdir(objectDirectory, { recursive: true, mode: 0o700 });
      const header = await this.options.repository.loadExportHeader(lease);
      const output = createWriteStream(dataPath, {
        encoding: "utf8",
        mode: 0o600,
      });
      const tableCounts: Record<string, number> = {};
      try {
        await writeLine(
          output,
          JSON.stringify({
            type: "manifest",
            format: "social-man-workspace-ndjson",
            version: 1,
            generatedAt: this.now().toISOString(),
            workspaceId: lease.workspaceId,
            secretFieldsExcluded: true,
          }),
        );
        await writeLine(
          output,
          JSON.stringify({ type: "workspace", data: header.workspace }),
        );
        await writeLine(
          output,
          JSON.stringify({
            type: "retention_policy",
            data: header.retentionPolicy,
          }),
        );
        for (const member of header.members) {
          await writeLine(
            output,
            JSON.stringify({ type: "workspace_member", data: member }),
          );
        }
        for (const table of PRIVACY_EXPORT_TABLES) {
          let afterId: string | null = null;
          let count = 0;
          for (;;) {
            const rows = await this.options.repository.listExportRows(
              lease,
              table,
              afterId,
              this.options.exportPageSize ?? 500,
            );
            for (const row of rows) {
              await writeLine(
                output,
                `{"type":"table_row","table":${JSON.stringify(table)},"data":${row.dataJson}}`,
              );
              afterId = row.cursor;
              count += 1;
            }
            if (rows.length < (this.options.exportPageSize ?? 500)) break;
          }
          tableCounts[table] = count;
        }
        const objects = await this.options.repository.listWorkspaceObjects(
          lease.workspaceId,
          false,
        );
        for (const [index, object] of objects.entries()) {
          const fileName = `${String(index).padStart(6, "0")}-${createHash(
            "sha256",
          )
            .update(object.storageKey)
            .digest("hex")}.bin`;
          const objectPath = join(objectDirectory, fileName);
          await this.options.storage.downloadToFile(
            object.storageKey,
            objectPath,
            object.sizeBytes,
            signal,
          );
          const objectStat = await stat(objectPath);
          if (objectStat.size !== object.sizeBytes) {
            throw new DomainError(
              "MEDIA_ERROR",
              "Privacy export object size changed during export",
              { retryable: true },
            );
          }
          await writeLine(
            output,
            JSON.stringify({
              type: "object",
              file: `objects/${fileName}`,
              storageKey: object.storageKey,
              sizeBytes: object.sizeBytes,
              sha256: object.sha256,
              mimeType: object.mimeType,
            }),
          );
        }
        output.end();
        await finished(output);
        await this.archiveDirectory(bundleDirectory, archivePath, signal);
        const archiveStat = await stat(archivePath);
        const archiveSha256 = await hashFile(archivePath);
        const objectKey = `workspaces/${lease.workspaceId}/privacy/exports/${lease.id}.tar.gz`;
        await this.options.storage.uploadFile(
          objectKey,
          archivePath,
          "application/gzip",
          {
            "workspace-id": lease.workspaceId,
            "privacy-export-id": lease.id,
            sha256: archiveSha256,
          },
          signal,
        );
        const completed = await this.options.repository.completeExport(lease, {
          objectKey,
          sha256: archiveSha256,
          sizeBytes: archiveStat.size,
          manifest: {
            format: "social-man-workspace-ndjson",
            version: 1,
            tableCounts,
            objectCount: objects.length,
            secretFieldsExcluded: true,
          },
          expiresAt: new Date(
            this.now().getTime() + lease.availabilityDays * 86_400_000,
          ),
        });
        if (!completed) {
          await this.options.storage.deleteObject(objectKey, signal);
          throw new DomainError(
            "UNKNOWN_ERROR",
            "Privacy export lease became stale",
            { retryable: true },
          );
        }
        return "completed";
      } finally {
        if (!output.closed) output.destroy();
      }
    } catch (error) {
      const failure = failureDetails(
        error,
        lease.attemptNumber,
        lease.maxAttempts,
        this.now(),
        this.random,
      );
      await this.options.repository.failExport(lease, failure);
      return failure.retry ? "retried" : "failed";
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async processDeletion(
    lease: PrivacyDeletionLease,
    signal: AbortSignal,
  ): Promise<"completed" | "retried" | "failed"> {
    try {
      const accountIds = await this.options.repository.listCredentialAccountIds(
        lease.workspaceId,
      );
      for (const accountId of accountIds) {
        await this.options.disconnectAccount({
          workspaceId: lease.workspaceId,
          accountId,
          userId: lease.requestedById,
          correlationId: `privacy-delete:${lease.id}`,
        });
      }
      const objects = await this.options.repository.listWorkspaceObjects(
        lease.workspaceId,
        true,
      );
      for (const object of objects) {
        if (isAborted(signal)) {
          throw new DomainError("NETWORK_ERROR", "Deletion was interrupted", {
            retryable: true,
          });
        }
        await this.options.storage.deleteObject(object.storageKey, signal);
      }
      const completed = await this.options.repository.completeDeletion(
        lease,
        objects.length,
      );
      if (!completed) {
        throw new DomainError(
          "UNKNOWN_ERROR",
          "Workspace deletion lease became stale",
          { retryable: true },
        );
      }
      return "completed";
    } catch (error) {
      const failure = failureDetails(
        error,
        lease.attemptNumber,
        lease.maxAttempts,
        this.now(),
        this.random,
      );
      await this.options.repository.failDeletion(lease, failure);
      return failure.retry ? "retried" : "failed";
    }
  }
}
