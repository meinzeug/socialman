import { once } from "node:events";

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import type {
  AuthService,
  SessionPrincipal,
  WorkspaceMembership,
} from "@social-man/auth";
import { DomainError, type UserId, type WorkspaceId } from "@social-man/shared";

const workspaceParamsSchema = z.object({ workspaceId: z.uuid() }).strict();
const eventQuerySchema = z
  .object({
    after: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export interface WorkspaceEventActor {
  readonly userId: UserId;
  readonly workspaceId: WorkspaceId;
}

export interface WorkspaceEventView {
  readonly id: string;
  readonly name: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly occurredAt: string;
}

export interface WorkspaceEventBatch {
  readonly events: readonly WorkspaceEventView[];
  readonly cursor: string | null;
  readonly resetRequired: boolean;
}

export interface WorkspaceEventRepository {
  listEvents(
    actor: WorkspaceEventActor,
    after: string | undefined,
    limit: number,
  ): Promise<WorkspaceEventBatch>;
}

export interface WorkspaceEventRoutesOptions {
  readonly service: Pick<AuthService, "authenticate" | "authorizeWorkspace">;
  readonly repository: WorkspaceEventRepository;
  readonly cookieName: string;
  readonly allowedOrigin: string;
  readonly pollIntervalMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly maxConnectionMs?: number;
  readonly maxConnections?: number;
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

async function authorize(
  request: FastifyRequest,
  options: WorkspaceEventRoutesOptions,
  workspaceId: string,
): Promise<WorkspaceEventActor> {
  const principal: SessionPrincipal = await options.service.authenticate(
    request.cookies[options.cookieName],
  );
  const membership: WorkspaceMembership =
    await options.service.authorizeWorkspace(
      principal,
      workspaceId,
      "WORKSPACE_READ",
    );
  return {
    userId: principal.userId,
    workspaceId: membership.workspaceId,
  };
}

function singleHeader(
  value: string | readonly string[] | undefined,
): string | undefined {
  return typeof value === "string" ? value : value?.[0];
}

export function formatSseEvent(event: WorkspaceEventView): string {
  return [
    `id: ${event.id}`,
    "event: workspace-event",
    `data: ${JSON.stringify(event)}`,
    "",
    "",
  ].join("\n");
}

async function wait(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, delayMs);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export function registerWorkspaceEventRoutes(
  api: FastifyInstance,
  options: WorkspaceEventRoutesOptions,
): void {
  const base = "/api/v1/workspaces/:workspaceId/events";
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000;
  const maxConnectionMs = options.maxConnectionMs ?? 25 * 60_000;
  const maxConnections = options.maxConnections ?? 200;
  let activeConnections = 0;
  const connections = new Set<AbortController>();

  api.addHook("preClose", () => {
    for (const connection of connections) connection.abort();
  });

  api.get(base, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(eventQuerySchema, request.query);
    const actor = await authorize(request, options, params.workspaceId);
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.listEvents(
        actor,
        query.after,
        query.limit,
      ),
    };
  });

  api.get(`${base}/stream`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const actor = await authorize(request, options, params.workspaceId);
    const lastEventId = singleHeader(request.headers["last-event-id"]);
    if (lastEventId !== undefined && !z.uuid().safeParse(lastEventId).success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid event cursor");
    }
    if (activeConnections >= maxConnections) {
      throw new DomainError(
        "RATE_LIMIT",
        "Realtime connection capacity is temporarily exhausted",
        { retryable: true },
      );
    }

    activeConnections += 1;
    const controller = new AbortController();
    connections.add(controller);
    const close = (): void => controller.abort();
    request.raw.once("close", close);
    reply.hijack();
    reply.raw.writeHead(200, {
      "access-control-allow-credentials": "true",
      "access-control-allow-origin": options.allowedOrigin,
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "content-type": "text/event-stream; charset=utf-8",
      "cross-origin-resource-policy": "cross-origin",
      vary: "Origin",
      "x-accel-buffering": "no",
    });
    reply.raw.flushHeaders();
    reply.raw.write("retry: 3000\n\n");

    let cursor = lastEventId;
    let lastHeartbeatAt = Date.now();
    const expiresAt = Date.now() + maxConnectionMs;
    try {
      while (!controller.signal.aborted && Date.now() < expiresAt) {
        const batch = await options.repository.listEvents(actor, cursor, 100);
        if (batch.resetRequired) {
          reply.raw.write("event: workspace-reset\ndata: {}\n\n");
        }
        for (const event of batch.events) {
          if (!reply.raw.write(formatSseEvent(event))) {
            const drained = once(reply.raw, "drain", {
              signal: AbortSignal.timeout(5_000),
            }).then(
              () => true,
              () => false,
            );
            if (!(await drained)) {
              controller.abort();
              break;
            }
          }
        }
        cursor = batch.cursor ?? cursor;
        if (Date.now() - lastHeartbeatAt >= heartbeatIntervalMs) {
          reply.raw.write(`: heartbeat ${String(Date.now())}\n\n`);
          lastHeartbeatAt = Date.now();
        }
        await wait(pollIntervalMs, controller.signal);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        request.log.warn(
          {
            errorName: error instanceof Error ? error.name : "UnknownError",
            workspaceId: actor.workspaceId,
          },
          "Realtime stream interrupted",
        );
      }
    } finally {
      request.raw.off("close", close);
      connections.delete(controller);
      activeConnections -= 1;
      if (!reply.raw.destroyed) reply.raw.end();
    }
  });
}
