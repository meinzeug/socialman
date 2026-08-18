import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { ObjectStorage } from "@social-man/media";
import { DomainError } from "@social-man/shared";

import {
  PrivacyProcessor,
  type PrivacyDeletionLease,
  type PrivacyExportLease,
  type PrivacyFailure,
  type PrivacyRepository,
} from "./privacy-processor.js";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";

function exportLease(
  overrides: Partial<PrivacyExportLease> = {},
): PrivacyExportLease {
  return {
    id: "00000000-0000-4000-8000-000000000003",
    workspaceId,
    requestedById: userId,
    stateVersion: 2,
    attemptNumber: 1,
    maxAttempts: 5,
    availabilityDays: 7,
    ...overrides,
  };
}

function deletionLease(
  overrides: Partial<PrivacyDeletionLease> = {},
): PrivacyDeletionLease {
  return {
    id: "00000000-0000-4000-8000-000000000004",
    workspaceId,
    requestedById: userId,
    requestedAt: new Date("2026-08-01T00:00:00.000Z"),
    stateVersion: 3,
    attemptNumber: 1,
    maxAttempts: 5,
    ...overrides,
  };
}

class FakeRepository implements PrivacyRepository {
  public exports: readonly PrivacyExportLease[] = [];
  public deletions: readonly PrivacyDeletionLease[] = [];
  public exportFailure: PrivacyFailure | null = null;
  public deletionFailure: PrivacyFailure | null = null;
  public completedExport: {
    readonly objectKey: string;
    readonly manifest: Readonly<Record<string, unknown>>;
  } | null = null;
  public completedDeletion: number | null = null;

  public applyRetentionBatch(): Promise<number> {
    return Promise.resolve(1);
  }
  public listExpiredExports() {
    return Promise.resolve([
      { id: "expired", workspaceId, objectKey: "expired.tar.gz" },
    ]);
  }
  public markExportExpired(): Promise<boolean> {
    return Promise.resolve(true);
  }
  public claimExports(): Promise<readonly PrivacyExportLease[]> {
    return Promise.resolve(this.exports);
  }
  public loadExportHeader() {
    return Promise.resolve({
      workspace: { id: workspaceId, name: "Demo" },
      members: [{ role: "OWNER", user: { email: "owner@example.test" } }],
      retentionPolicy: { rawPayloadDays: 30 },
    });
  }
  public listExportRows(
    _lease: PrivacyExportLease,
    table: string,
    afterId: string | null,
  ) {
    return Promise.resolve(
      table === "brands" && afterId === null
        ? [
            {
              cursor: "00000000-0000-4000-8000-000000000010",
              dataJson: '{"name":"Brand"}',
            },
          ]
        : [],
    );
  }
  public listWorkspaceObjects(
    _workspaceId: string,
    includePrivacyExports: boolean,
  ) {
    return Promise.resolve(
      includePrivacyExports
        ? [
            {
              storageKey: "archive",
              sizeBytes: 4,
              sha256: null,
              mimeType: null,
            },
          ]
        : [
            {
              storageKey: "media",
              sizeBytes: 4,
              sha256: "hash",
              mimeType: "video/mp4",
            },
          ],
    );
  }
  public completeExport(
    _lease: PrivacyExportLease,
    result: {
      readonly objectKey: string;
      readonly manifest: Readonly<Record<string, unknown>>;
    },
  ): Promise<boolean> {
    this.completedExport = result;
    return Promise.resolve(true);
  }
  public failExport(
    _lease: PrivacyExportLease,
    failure: PrivacyFailure,
  ): Promise<boolean> {
    this.exportFailure = failure;
    return Promise.resolve(true);
  }
  public claimDeletions(): Promise<readonly PrivacyDeletionLease[]> {
    return Promise.resolve(this.deletions);
  }
  public listCredentialAccountIds(): Promise<readonly string[]> {
    return Promise.resolve(["account-1"]);
  }
  public completeDeletion(
    _lease: PrivacyDeletionLease,
    deletedObjectCount: number,
  ): Promise<boolean> {
    this.completedDeletion = deletedObjectCount;
    return Promise.resolve(true);
  }
  public failDeletion(
    _lease: PrivacyDeletionLease,
    failure: PrivacyFailure,
  ): Promise<boolean> {
    this.deletionFailure = failure;
    return Promise.resolve(true);
  }
}

function fakeStorage(events: string[]): ObjectStorage {
  return {
    createUploadUrl: () => Promise.reject(new Error("not used")),
    createDownloadUrl: () => Promise.reject(new Error("not used")),
    headObject: () => Promise.resolve(null),
    downloadToFile: async (key, destination) => {
      events.push(`download:${key}`);
      await writeFile(destination, "data", { mode: 0o600 });
    },
    uploadFile: async (key, source) => {
      events.push(`upload:${key}:${String((await readFile(source)).length)}`);
    },
    deleteObject: (key) => {
      events.push(`delete:${key}`);
      return Promise.resolve();
    },
  };
}

function processor(
  repository: FakeRepository,
  events: string[],
  overrides: Partial<ConstructorParameters<typeof PrivacyProcessor>[0]> = {},
): PrivacyProcessor {
  return new PrivacyProcessor({
    repository,
    storage: fakeStorage(events),
    workerId: "worker-1",
    batchSize: 10,
    staleAfterMs: 60_000,
    processingTimeoutMs: 30_000,
    now: () => new Date("2026-08-18T12:00:00.000Z"),
    random: () => 0,
    archiveDirectory: async (directory, outputPath) => {
      const data = await readFile(join(directory, "data.ndjson"), "utf8");
      expect(data).toContain('"type":"workspace"');
      expect(data).toContain('"table":"brands"');
      expect(data).toContain('"storageKey":"media"');
      await writeFile(outputPath, "archive", { mode: 0o600 });
    },
    disconnectAccount: ({ accountId }) => {
      events.push(`disconnect:${accountId}`);
      return Promise.resolve();
    },
    ...overrides,
  });
}

describe("PrivacyProcessor", () => {
  it("expires archives and builds a bounded portable export", async () => {
    const repository = new FakeRepository();
    repository.exports = [exportLease()];
    const events: string[] = [];

    const result = await processor(repository, events).processDue(
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      retentionPoliciesApplied: 1,
      exportsExpired: 1,
      exportsCompleted: 1,
    });
    expect(events).toContain("delete:expired.tar.gz");
    expect(events).toContain("download:media");
    expect(repository.completedExport?.objectKey).toContain(
      `/privacy/exports/${exportLease().id}.tar.gz`,
    );
    expect(repository.completedExport?.manifest).toMatchObject({
      objectCount: 1,
      secretFieldsExcluded: true,
    });
  });

  it("revokes accounts and removes every referenced object before deletion", async () => {
    const repository = new FakeRepository();
    repository.deletions = [deletionLease()];
    const events: string[] = [];

    const result = await processor(repository, events).processDue(
      new AbortController().signal,
    );

    expect(result.deletionsCompleted).toBe(1);
    expect(events).toContain("disconnect:account-1");
    expect(events).toContain("delete:archive");
    expect(repository.completedDeletion).toBe(1);
  });

  it("dead-letters a non-retryable export failure", async () => {
    const repository = new FakeRepository();
    repository.exports = [exportLease()];
    const events: string[] = [];

    const result = await processor(repository, events, {
      archiveDirectory: () =>
        Promise.reject(
          new DomainError("VALIDATION_ERROR", "Invalid export", {
            retryable: false,
          }),
        ),
    }).processDue(new AbortController().signal);

    expect(result.exportsFailed).toBe(1);
    expect(repository.exportFailure).toMatchObject({
      retry: false,
      category: "VALIDATION_ERROR",
    });
  });
});
