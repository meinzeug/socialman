import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import type {
  AuthService,
  SessionPrincipal,
  WorkspaceMembership,
} from "@social-man/auth";
import {
  SUPPORTED_MEDIA_TYPES,
  mediaKind,
  type ObjectHead,
  type ObjectStorage,
  type SupportedMediaType,
} from "@social-man/media";
import { DomainError, type UserId, type WorkspaceId } from "@social-man/shared";

import type { WorkspaceActor } from "./workspace-routes.js";

const workspaceParamsSchema = z.object({ workspaceId: z.uuid() }).strict();
const mediaParamsSchema = workspaceParamsSchema
  .extend({ mediaAssetId: z.uuid() })
  .strict();
const uploadBodySchema = z
  .object({
    originalName: z.string().trim().min(1).max(500),
    contentType: z.enum(SUPPORTED_MEDIA_TYPES),
    sizeBytes: z
      .number()
      .int()
      .min(1)
      .max(5 * 1024 * 1024 * 1024),
  })
  .strict();

export interface MediaAssetView {
  readonly id: string;
  readonly kind: "IMAGE" | "VIDEO";
  readonly state:
    | "UPLOADING"
    | "QUARANTINED"
    | "INSPECTING"
    | "READY"
    | "REJECTED"
    | "DELETED";
  readonly originalName: string;
  readonly declaredMimeType: string | null;
  readonly detectedMimeType: string | null;
  readonly sizeBytes: number | null;
  readonly sha256: string | null;
  readonly probeData: Readonly<Record<string, unknown>> | null;
  readonly rejectionReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MediaUploadRecord {
  readonly asset: MediaAssetView;
  readonly storageKey: string;
  readonly uploadExpiresAt: Date;
  readonly declaredSizeBytes: number;
  readonly declaredMimeType: SupportedMediaType;
}

export interface MediaRepository {
  createUpload(
    actor: WorkspaceActor,
    input: {
      readonly originalName: string;
      readonly contentType: SupportedMediaType;
      readonly kind: "IMAGE" | "VIDEO";
      readonly sizeBytes: number;
      readonly expiresAt: Date;
      readonly correlationId: string;
    },
  ): Promise<MediaUploadRecord>;
  getUpload(
    actor: WorkspaceActor,
    mediaAssetId: string,
  ): Promise<MediaUploadRecord>;
  completeUpload(
    actor: WorkspaceActor,
    input: {
      readonly mediaAssetId: string;
      readonly head: ObjectHead;
      readonly correlationId: string;
    },
  ): Promise<MediaAssetView>;
  listMedia(
    actor: WorkspaceActor,
    limit: number,
  ): Promise<readonly MediaAssetView[]>;
  getMedia(
    actor: WorkspaceActor,
    mediaAssetId: string,
  ): Promise<MediaAssetView>;
}

export interface MediaRoutesOptions {
  readonly service: Pick<AuthService, "authenticate" | "authorizeWorkspace">;
  readonly repository: MediaRepository;
  readonly storage: ObjectStorage;
  readonly allowedOrigin: string;
  readonly cookieName: string;
  readonly uploadTtlSeconds?: number;
  readonly now?: () => Date;
}

function parseOrThrow<Output>(
  schema: z.ZodType<Output>,
  value: unknown,
): Output {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new DomainError("VALIDATION_ERROR", "Invalid request");
  }
  return result.data;
}

function singleHeader(
  value: string | readonly string[] | undefined,
): string | undefined {
  return typeof value === "string" ? value : value?.[0];
}

function requireTrustedOrigin(request: FastifyRequest, origin: string): void {
  if (singleHeader(request.headers.origin) !== origin) {
    throw new DomainError("PERMISSION_ERROR", "Request origin is not allowed");
  }
}

async function authorize(
  request: FastifyRequest,
  options: MediaRoutesOptions,
  workspaceId: string,
  permission: "WORKSPACE_READ" | "MEDIA_WRITE",
): Promise<{
  readonly actor: {
    readonly userId: UserId;
    readonly workspaceId: WorkspaceId;
  };
  readonly membership: WorkspaceMembership;
}> {
  const principal: SessionPrincipal = await options.service.authenticate(
    request.cookies[options.cookieName],
  );
  const membership = await options.service.authorizeWorkspace(
    principal,
    workspaceId,
    permission,
  );
  return {
    actor: { userId: principal.userId, workspaceId: membership.workspaceId },
    membership,
  };
}

function assertUploadedObject(
  upload: MediaUploadRecord,
  head: ObjectHead,
  now: Date,
): void {
  if (upload.asset.state !== "UPLOADING") {
    throw new DomainError("VALIDATION_ERROR", "Media upload is not pending");
  }
  if (upload.uploadExpiresAt.getTime() < now.getTime()) {
    throw new DomainError("VALIDATION_ERROR", "Media upload session expired");
  }
  if (head.sizeBytes !== upload.declaredSizeBytes) {
    throw new DomainError(
      "MEDIA_ERROR",
      "Uploaded object size differs from the declared size",
    );
  }
  if (head.contentType !== upload.declaredMimeType) {
    throw new DomainError(
      "MEDIA_ERROR",
      "Uploaded object content type differs from the signed type",
    );
  }
  if (head.metadata["asset-id"] !== upload.asset.id) {
    throw new DomainError(
      "MEDIA_ERROR",
      "Uploaded object metadata does not match the media asset",
    );
  }
}

export function registerMediaRoutes(
  api: FastifyInstance,
  options: MediaRoutesOptions,
): void {
  const base = "/api/v1/workspaces/:workspaceId/media";
  const uploadTtlSeconds = options.uploadTtlSeconds ?? 15 * 60;
  const now = options.now ?? (() => new Date());

  api.post(`${base}/uploads`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const body = parseOrThrow(uploadBodySchema, request.body);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "MEDIA_WRITE",
    );
    const expiresAt = new Date(now().getTime() + uploadTtlSeconds * 1_000);
    const upload = await options.repository.createUpload(actor, {
      originalName: body.originalName,
      contentType: body.contentType,
      kind: mediaKind(body.contentType),
      sizeBytes: body.sizeBytes,
      expiresAt,
      correlationId: request.correlationId,
    });
    const signed = await options.storage.createUploadUrl({
      key: upload.storageKey,
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
      metadata: {
        "asset-id": upload.asset.id,
        "workspace-id": params.workspaceId,
      },
      expiresInSeconds: uploadTtlSeconds,
    });
    void reply.code(201);
    return {
      data: {
        asset: upload.asset,
        upload: {
          url: signed.url,
          method: signed.method,
          headers: signed.headers,
          expiresAt: signed.expiresAt.toISOString(),
        },
      },
    };
  });

  api.post(`${base}/:mediaAssetId/complete`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(mediaParamsSchema, request.params);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "MEDIA_WRITE",
    );
    const upload = await options.repository.getUpload(
      actor,
      params.mediaAssetId,
    );
    const head = await options.storage.headObject(upload.storageKey);
    if (head === null) {
      throw new DomainError("MEDIA_ERROR", "Uploaded object was not found");
    }
    assertUploadedObject(upload, head, now());
    const asset = await options.repository.completeUpload(actor, {
      mediaAssetId: params.mediaAssetId,
      head,
      correlationId: request.correlationId,
    });
    void reply.code(202);
    return { data: asset };
  });

  api.get(base, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(
      z
        .object({ limit: z.coerce.number().int().min(1).max(100).default(50) })
        .strict(),
      request.query,
    );
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.listMedia(actor, query.limit) };
  });

  api.get(`${base}/:mediaAssetId`, async (request, reply) => {
    const params = parseOrThrow(mediaParamsSchema, request.params);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.getMedia(actor, params.mediaAssetId),
    };
  });
}
