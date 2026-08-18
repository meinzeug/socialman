import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import type { AuthService, SessionPrincipal } from "@social-man/auth";
import type { ObjectStorage } from "@social-man/media";
import { DomainError, type UserId, type WorkspaceId } from "@social-man/shared";

const workspaceParamsSchema = z.object({ workspaceId: z.uuid() }).strict();
const exportParamsSchema = workspaceParamsSchema
  .extend({ exportId: z.uuid() })
  .strict();
const retentionSchema = z
  .object({
    rawPayloadDays: z.int().min(1).max(365),
    commentRetentionDays: z.int().min(30).max(3_650),
    analyticsRetentionDays: z.int().min(30).max(3_650),
    aiPayloadDays: z.int().min(1).max(365),
    notificationDays: z.int().min(7).max(3_650),
    auditDays: z.int().min(365).max(3_650),
    outboxDays: z.int().min(7).max(365),
    exportAvailabilityDays: z.int().min(1).max(30),
    backupMaximumDays: z.int().min(1).max(365),
  })
  .strict();
const deletionSchema = z
  .object({ confirmation: z.string().min(1).max(80) })
  .strict();

export interface PrivacyActor {
  readonly userId: UserId;
  readonly workspaceId: WorkspaceId;
}

export type RetentionPolicyView = z.output<typeof retentionSchema> & {
  readonly lastAppliedAt: string | null;
  readonly updatedAt: string;
};

export interface PrivacyExportView {
  readonly id: string;
  readonly status: "QUEUED" | "PROCESSING" | "READY" | "FAILED" | "EXPIRED";
  readonly sha256: string | null;
  readonly sizeBytes: number | null;
  readonly downloadAvailable: boolean;
  readonly expiresAt: string | null;
  readonly completedAt: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

export interface WorkspaceDeletionView {
  readonly id: string;
  readonly status: "PENDING" | "PROCESSING" | "FAILED";
  readonly scheduledFor: string;
  readonly createdAt: string;
  readonly lastError: string | null;
}

export interface PrivacyOverview {
  readonly workspaceSlug: string;
  readonly policy: RetentionPolicyView;
  readonly exports: readonly PrivacyExportView[];
  readonly deletion: WorkspaceDeletionView | null;
}

export interface PrivacyRepository {
  getOverview(actor: PrivacyActor): Promise<PrivacyOverview>;
  updateRetention(
    actor: PrivacyActor,
    policy: z.output<typeof retentionSchema>,
    correlationId: string,
  ): Promise<RetentionPolicyView>;
  requestExport(
    actor: PrivacyActor,
    correlationId: string,
  ): Promise<PrivacyExportView>;
  getExportDownload(
    actor: PrivacyActor,
    exportId: string,
  ): Promise<{ readonly objectKey: string; readonly expiresAt: Date }>;
  requestDeletion(
    actor: PrivacyActor,
    confirmation: string,
    correlationId: string,
  ): Promise<WorkspaceDeletionView>;
  cancelDeletion(actor: PrivacyActor, correlationId: string): Promise<void>;
}

export interface PrivacyRoutesOptions {
  readonly service: Pick<AuthService, "authenticate" | "authorizeWorkspace">;
  readonly repository: PrivacyRepository;
  readonly storage: Pick<ObjectStorage, "createDownloadUrl">;
  readonly allowedOrigin: string;
  readonly cookieName: string;
}

function parseOrThrow<Output>(
  schema: z.ZodType<Output>,
  value: unknown,
): Output {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DomainError("VALIDATION_ERROR", "Invalid privacy request");
  }
  return parsed.data;
}

function singleHeader(
  value: string | readonly string[] | undefined,
): string | undefined {
  return typeof value === "string" ? value : value?.[0];
}

function requireTrustedOrigin(
  request: FastifyRequest,
  allowedOrigin: string,
): void {
  if (singleHeader(request.headers.origin) !== allowedOrigin) {
    throw new DomainError("PERMISSION_ERROR", "Request origin is not allowed");
  }
}

async function actor(
  request: FastifyRequest,
  options: PrivacyRoutesOptions,
  workspaceId: string,
  permission: "WORKSPACE_READ" | "WORKSPACE_MANAGE" | "WORKSPACE_DELETE",
): Promise<PrivacyActor> {
  const principal: SessionPrincipal = await options.service.authenticate(
    request.cookies[options.cookieName],
  );
  const membership = await options.service.authorizeWorkspace(
    principal,
    workspaceId,
    permission,
  );
  return { userId: principal.userId, workspaceId: membership.workspaceId };
}

export function registerPrivacyRoutes(
  api: FastifyInstance,
  options: PrivacyRoutesOptions,
): void {
  const base = "/api/v1/workspaces/:workspaceId/privacy";

  api.get(base, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const authorized = await actor(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.getOverview(authorized) };
  });

  api.patch(`${base}/retention`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const policy = parseOrThrow(retentionSchema, request.body);
    const authorized = await actor(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_MANAGE",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.updateRetention(
        authorized,
        policy,
        request.correlationId,
      ),
    };
  });

  api.post(
    `${base}/exports`,
    { config: { rateLimit: { max: 3, timeWindow: "1 hour" } } },
    async (request, reply) => {
      requireTrustedOrigin(request, options.allowedOrigin);
      const params = parseOrThrow(workspaceParamsSchema, request.params);
      const authorized = await actor(
        request,
        options,
        params.workspaceId,
        "WORKSPACE_MANAGE",
      );
      void reply.code(202).header("cache-control", "no-store");
      return {
        data: await options.repository.requestExport(
          authorized,
          request.correlationId,
        ),
      };
    },
  );

  api.get(`${base}/exports/:exportId/download`, async (request, reply) => {
    const params = parseOrThrow(exportParamsSchema, request.params);
    const authorized = await actor(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    const downloadable = await options.repository.getExportDownload(
      authorized,
      params.exportId,
    );
    const ttlSeconds = Math.max(
      1,
      Math.min(
        300,
        Math.floor((downloadable.expiresAt.getTime() - Date.now()) / 1_000),
      ),
    );
    const signed = await options.storage.createDownloadUrl(
      downloadable.objectKey,
      ttlSeconds,
    );
    void reply.header("cache-control", "no-store");
    return {
      data: { url: signed.url, expiresAt: signed.expiresAt.toISOString() },
    };
  });

  api.post(`${base}/deletion`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const body = parseOrThrow(deletionSchema, request.body);
    const authorized = await actor(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_DELETE",
    );
    void reply.code(202).header("cache-control", "no-store");
    return {
      data: await options.repository.requestDeletion(
        authorized,
        body.confirmation,
        request.correlationId,
      ),
    };
  });

  api.delete(`${base}/deletion`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const authorized = await actor(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_DELETE",
    );
    await options.repository.cancelDeletion(authorized, request.correlationId);
    return reply.code(204).send();
  });
}
