import { createHash, randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type {
  PlatformAdapter,
  PlatformCallContext,
  ProviderQuotaRequirement,
  RateLimitStatus,
} from "@social-man/platform-core";
import { DomainError } from "@social-man/shared";

export interface QuotaReservationInput {
  readonly workspaceId: string;
  readonly socialAccountId: string;
  readonly subjectType:
    "PUBLISHING_TARGET" | "SYNC_CURSOR" | "MODERATION_ACTION";
  readonly subjectId: string;
  readonly publishingTargetId?: string;
  readonly platform: string;
  readonly operationKey: string;
  readonly requirements: readonly ProviderQuotaRequirement[];
}

export type QuotaReservationResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly resetAt: Date;
      readonly quotaTypes: readonly string[];
    };

export interface RateLimitManager {
  reserve(input: QuotaReservationInput): Promise<QuotaReservationResult>;
  observe?(input: RateLimitObservationInput): Promise<void>;
}

export interface RateLimitObservationInput {
  readonly workspaceId: string;
  readonly socialAccountId: string;
  readonly platform: string;
  readonly statuses: readonly RateLimitStatus[];
}

export async function bestEffortObserveRateLimits(
  manager: RateLimitManager,
  adapter: PlatformAdapter,
  context: PlatformCallContext,
  input: Omit<RateLimitObservationInput, "statuses">,
): Promise<void> {
  if (manager.observe === undefined || adapter.rateLimits === undefined) return;
  try {
    const statuses = await adapter.rateLimits.getStatus(context);
    if (statuses.length > 0) await manager.observe({ ...input, statuses });
  } catch {
    // Usage telemetry must never turn a successful provider mutation into a retry.
  }
}

interface BucketRow extends QueryResultRow {
  readonly id: string;
  readonly bucketKey: string;
  readonly quotaType: string;
  readonly limit: string;
  readonly consumed: string;
  readonly resetAt: Date;
  readonly windowStartedAt: Date;
}

interface LockedRequirement {
  readonly requirement: ProviderQuotaRequirement;
  readonly bucket: BucketRow;
  readonly debitKey: string;
  readonly alreadyDebited: boolean;
}

function integer(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new DomainError("UNKNOWN_ERROR", "Quota ledger value is invalid");
  }
  return parsed;
}

function validRequirement(
  requirement: ProviderQuotaRequirement,
  now: Date,
): {
  readonly windowStartedAt: Date;
  readonly resetAt: Date;
} {
  const windowStartedAt = new Date(requirement.windowStartedAt);
  const resetAt = new Date(requirement.resetAt);
  if (
    !/^[a-zA-Z0-9._:-]{1,200}$/u.test(requirement.bucketKey) ||
    !/^[a-zA-Z0-9._:-]{1,100}$/u.test(requirement.quotaType) ||
    !Number.isSafeInteger(requirement.units) ||
    requirement.units <= 0 ||
    !Number.isSafeInteger(requirement.limit) ||
    requirement.limit <= 0 ||
    requirement.units > requirement.limit ||
    !Number.isFinite(windowStartedAt.getTime()) ||
    !Number.isFinite(resetAt.getTime()) ||
    windowStartedAt > now ||
    resetAt <= now ||
    resetAt <= windowStartedAt ||
    !requirement.sourceUrl.startsWith("https://") ||
    requirement.sourceUrl.length > 1_000
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Provider quota requirement is invalid",
    );
  }
  return { windowStartedAt, resetAt };
}

function debitKey(
  operationKey: string,
  requirement: ProviderQuotaRequirement,
): string {
  const digest = createHash("sha256")
    .update(requirement.bucketKey)
    .digest("hex")
    .slice(0, 16);
  const window = new Date(requirement.windowStartedAt).getTime().toString(36);
  return `${operationKey}:${window}:${digest}`.slice(0, 240);
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database error.
  }
}

export class PostgresRateLimitManager implements RateLimitManager {
  public constructor(
    private readonly database: Pool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async reserve(
    input: QuotaReservationInput,
  ): Promise<QuotaReservationResult> {
    if (input.requirements.length === 0) return { allowed: true };
    if (!/^[a-z0-9-]{1,40}$/u.test(input.platform)) {
      throw new DomainError("VALIDATION_ERROR", "Platform slug is invalid");
    }
    if (input.operationKey.length === 0 || input.operationKey.length > 180) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Quota operation key is invalid",
      );
    }
    const uniqueRequirements = new Map(
      input.requirements.map((requirement) => [
        requirement.bucketKey,
        requirement,
      ]),
    );
    if (uniqueRequirements.size !== input.requirements.length) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Provider quota requirements contain duplicate buckets",
      );
    }
    const requirements = [...uniqueRequirements.values()].sort((left, right) =>
      left.bucketKey.localeCompare(right.bucketKey),
    );
    const observedAt = this.now();
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const locked: LockedRequirement[] = [];
      for (const requirement of requirements) {
        const window = validRequirement(requirement, observedAt);
        const bucketResult = await client.query<BucketRow>(
          `
            INSERT INTO "provider_quota_buckets" (
              "id", "platformSlug", "bucketKey", "quotaType", "limit",
              "consumed", "windowStartedAt", "resetAt", "sourceUrl",
              "observedAt", "updatedAt"
            ) VALUES ($1::uuid, $2, $3, $4, $5::bigint, 0, $6, $7, $8, $9, $9)
            ON CONFLICT ("bucketKey") DO UPDATE SET
              "platformSlug" = EXCLUDED."platformSlug",
              "quotaType" = EXCLUDED."quotaType",
              "limit" = CASE
                WHEN "provider_quota_buckets"."windowStartedAt" <> EXCLUDED."windowStartedAt"
                  OR "provider_quota_buckets"."resetAt" <= $9
                THEN EXCLUDED."limit"
                ELSE GREATEST(EXCLUDED."limit", "provider_quota_buckets"."consumed")
              END,
              "consumed" = CASE
                WHEN "provider_quota_buckets"."windowStartedAt" <> EXCLUDED."windowStartedAt"
                  OR "provider_quota_buckets"."resetAt" <= $9
                THEN 0
                ELSE "provider_quota_buckets"."consumed"
              END,
              "windowStartedAt" = EXCLUDED."windowStartedAt",
              "resetAt" = EXCLUDED."resetAt",
              "sourceUrl" = EXCLUDED."sourceUrl",
              "observedAt" = EXCLUDED."observedAt",
              "updatedAt" = EXCLUDED."updatedAt"
            RETURNING "id"::text AS "id", "bucketKey", "quotaType",
              "limit"::text AS "limit", "consumed"::text AS "consumed",
              "resetAt", "windowStartedAt"
          `,
          [
            randomUUID(),
            input.platform,
            requirement.bucketKey,
            requirement.quotaType,
            requirement.limit,
            window.windowStartedAt,
            window.resetAt,
            requirement.sourceUrl,
            observedAt,
          ],
        );
        const bucket = bucketResult.rows[0];
        if (bucket === undefined) {
          throw new DomainError("UNKNOWN_ERROR", "Quota bucket disappeared");
        }
        const operationDebitKey = debitKey(input.operationKey, requirement);
        const existing = await client.query(
          `
            SELECT 1 FROM "provider_quota_debits"
            WHERE "workspaceId" = $1::uuid AND "subjectType" = $2
              AND "subjectId" = $3::uuid AND "operationKey" = $4
              AND "providerQuotaBucketId" = $5::uuid
          `,
          [
            input.workspaceId,
            input.subjectType,
            input.subjectId,
            operationDebitKey,
            bucket.id,
          ],
        );
        locked.push({
          requirement,
          bucket,
          debitKey: operationDebitKey,
          alreadyDebited: existing.rowCount === 1,
        });
      }

      const exhausted = locked.filter(
        ({ requirement, bucket, alreadyDebited }) =>
          !alreadyDebited &&
          integer(bucket.consumed) + requirement.units > integer(bucket.limit),
      );
      if (exhausted.length === 0) {
        for (const item of locked) {
          let snapshot = item.bucket;
          if (!item.alreadyDebited) {
            await this.applyDebit(client, input, item);
            snapshot = {
              ...item.bucket,
              consumed: String(
                integer(item.bucket.consumed) + item.requirement.units,
              ),
            };
          }
          await this.upsertWorkspaceSnapshot(
            client,
            input,
            snapshot,
            item.requirement.scope,
          );
        }
        await client.query("COMMIT");
        return { allowed: true };
      }

      for (const item of locked) {
        await this.upsertWorkspaceSnapshot(
          client,
          input,
          item.bucket,
          item.requirement.scope,
        );
      }
      await client.query("COMMIT");
      return {
        allowed: false,
        resetAt: new Date(
          Math.max(...exhausted.map(({ bucket }) => bucket.resetAt.getTime())),
        ),
        quotaTypes: exhausted.map(({ bucket }) => bucket.quotaType),
      };
    } catch (error) {
      await rollback(client);
      if (error instanceof DomainError) throw error;
      throw new DomainError("NETWORK_ERROR", "Quota ledger is unavailable", {
        cause: error,
        retryable: true,
      });
    } finally {
      client.release();
    }
  }

  public async observe(input: RateLimitObservationInput): Promise<void> {
    if (
      !/^[a-z0-9-]{1,40}$/u.test(input.platform) ||
      input.statuses.length > 50
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Provider rate-limit observation is invalid",
      );
    }
    for (const status of input.statuses) {
      const observedAt = new Date(status.observedAt);
      const resetAt = status.resetAt === null ? null : new Date(status.resetAt);
      if (
        !/^[a-zA-Z0-9._:-]{1,100}$/u.test(status.bucketKey) ||
        !Number.isFinite(observedAt.getTime()) ||
        (resetAt !== null && !Number.isFinite(resetAt.getTime())) ||
        (status.limit !== null &&
          (!Number.isSafeInteger(status.limit) || status.limit < 0)) ||
        (status.remaining !== null &&
          (!Number.isSafeInteger(status.remaining) || status.remaining < 0)) ||
        !new Set(["HEADER", "BODY", "CONFIG", "UNKNOWN"]).has(status.source) ||
        (status.limit !== null &&
          status.remaining !== null &&
          status.remaining > status.limit)
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Provider rate-limit observation is invalid",
        );
      }
      const digest = createHash("sha256")
        .update(`${input.platform}:${status.bucketKey}`)
        .digest("hex")
        .slice(0, 24);
      await this.database.query(
        `
          INSERT INTO "rate_limit_buckets" (
            "id", "workspaceId", "socialAccountId", "platformSlug", "bucketKey",
            "quotaType", "limit", "remaining", "resetAt", "observedAt", "source",
            "confidence"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7::bigint,
            $8::bigint, $9, $10, $11, 1)
          ON CONFLICT ("bucketKey") DO UPDATE SET
            "limit" = EXCLUDED."limit", "remaining" = EXCLUDED."remaining",
            "resetAt" = EXCLUDED."resetAt", "observedAt" = EXCLUDED."observedAt",
            "source" = EXCLUDED."source", "confidence" = 1
        `,
        [
          randomUUID(),
          input.workspaceId,
          input.socialAccountId,
          input.platform,
          `workspace:${input.workspaceId}:account:${input.socialAccountId}:${digest}`,
          status.bucketKey,
          status.limit,
          status.remaining,
          resetAt,
          observedAt,
          status.source,
        ],
      );
    }
  }

  private async applyDebit(
    client: PoolClient,
    input: QuotaReservationInput,
    item: LockedRequirement,
  ): Promise<void> {
    const updated = await client.query(
      `UPDATE "provider_quota_buckets" SET "consumed" = "consumed" + $2::bigint,
        "updatedAt" = $3 WHERE "id" = $1::uuid AND "consumed" + $2::bigint <= "limit"`,
      [item.bucket.id, item.requirement.units, this.now()],
    );
    if (updated.rowCount !== 1) {
      throw new DomainError("RATE_LIMIT", "Provider quota is exhausted", {
        retryAfter: item.bucket.resetAt,
        retryable: true,
      });
    }
    await client.query(
      `
        INSERT INTO "provider_quota_debits" (
          "id", "workspaceId", "subjectType", "subjectId", "publishingTargetId",
          "providerQuotaBucketId", "operationKey", "units", "createdAt"
        ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6::uuid, $7, $8::bigint, $9)
      `,
      [
        randomUUID(),
        input.workspaceId,
        input.subjectType,
        input.subjectId,
        input.publishingTargetId ?? null,
        item.bucket.id,
        item.debitKey,
        item.requirement.units,
        this.now(),
      ],
    );
  }

  private async upsertWorkspaceSnapshot(
    client: PoolClient,
    input: QuotaReservationInput,
    bucket: BucketRow,
    scope: ProviderQuotaRequirement["scope"],
  ): Promise<void> {
    const keyDigest = createHash("sha256")
      .update(bucket.bucketKey)
      .digest("hex")
      .slice(0, 24);
    await client.query(
      `
        INSERT INTO "rate_limit_buckets" (
          "id", "workspaceId", "socialAccountId", "platformSlug", "bucketKey",
          "quotaType", "limit", "remaining", "resetAt", "observedAt", "source",
          "confidence"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7::bigint,
          $8::bigint, $9, $10, 'CONFIG', 1)
        ON CONFLICT ("bucketKey") DO UPDATE SET
          "limit" = EXCLUDED."limit", "remaining" = EXCLUDED."remaining",
          "resetAt" = EXCLUDED."resetAt", "observedAt" = EXCLUDED."observedAt",
          "socialAccountId" = EXCLUDED."socialAccountId", "source" = 'CONFIG',
          "confidence" = 1
      `,
      [
        randomUUID(),
        input.workspaceId,
        scope === "ACCOUNT" ? input.socialAccountId : null,
        input.platform,
        `workspace:${input.workspaceId}:${keyDigest}`,
        bucket.quotaType,
        integer(bucket.limit),
        integer(bucket.limit) - integer(bucket.consumed),
        bucket.resetAt,
        this.now(),
      ],
    );
  }
}
