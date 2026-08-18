import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import type { AuthService, SessionPrincipal } from "@social-man/auth";
import { parseOAuthState, type OAuthService } from "@social-man/oauth-core";
import { DomainError } from "@social-man/shared";

const workspaceParamsSchema = z.object({ workspaceId: z.uuid() }).strict();
const accountParamsSchema = workspaceParamsSchema
  .extend({ accountId: z.uuid() })
  .strict();
const callbackParamsSchema = z
  .object({ platform: z.string().min(1).max(40) })
  .strict();
const callbackQuerySchema = z
  .object({
    state: z.string().min(80).max(512),
    code: z.string().min(1).max(8_192).optional(),
    error: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,100}$/u)
      .optional(),
    error_description: z.string().max(1_000).optional(),
  })
  .strict()
  .refine(
    (query) => (query.code === undefined) !== (query.error === undefined),
  );
const connectBodySchema = z
  .object({
    brandId: z.uuid(),
    platform: z.string().regex(/^[a-z0-9-]{1,40}$/u),
  })
  .strict();

export interface OAuthRoutesOptions {
  readonly service: OAuthService;
  readonly authService: Pick<
    AuthService,
    "authenticate" | "authorizeWorkspace"
  >;
  readonly allowedOrigin: string;
  readonly appBaseUrl: string;
  readonly apiBaseUrl: string;
  readonly cookieName: string;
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

function parseOrThrow<Output>(
  schema: z.ZodType<Output>,
  value: unknown,
): Output {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new DomainError("VALIDATION_ERROR", "Invalid OAuth request");
  }
  return result.data;
}

async function authenticate(
  request: FastifyRequest,
  options: OAuthRoutesOptions,
): Promise<SessionPrincipal> {
  return options.authService.authenticate(request.cookies[options.cookieName]);
}

function providerAvailable(service: OAuthService, slug: string): boolean {
  return service.listProviders().some((provider) => provider.slug === slug);
}

function accountRedirect(
  appBaseUrl: string,
  outcome: "connected" | "error",
): URL {
  const destination = new URL("/accounts", appBaseUrl);
  destination.searchParams.set("oauth", outcome);
  return destination;
}

export function registerOAuthRoutes(
  api: FastifyInstance,
  options: OAuthRoutesOptions,
): void {
  const workspaceBase = "/api/v1/workspaces/:workspaceId";

  api.get(`${workspaceBase}/oauth/providers`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const principal = await authenticate(request, options);
    await options.authService.authorizeWorkspace(
      principal,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: options.service.listProviders() };
  });

  api.post(`${workspaceBase}/accounts/connect`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const body = parseOrThrow(connectBodySchema, request.body);
    if (!providerAvailable(options.service, body.platform)) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Platform OAuth is not configured",
      );
    }
    const principal = await authenticate(request, options);
    await options.authService.authorizeWorkspace(
      principal,
      params.workspaceId,
      "ACCOUNTS_MANAGE",
    );
    const redirectUri = new URL(
      `/api/v1/oauth/${encodeURIComponent(body.platform)}/callback`,
      options.apiBaseUrl,
    ).toString();
    const authorization = await options.service.begin({
      workspaceId: params.workspaceId,
      userId: principal.userId,
      brandId: body.brandId,
      platformSlug: body.platform,
      redirectUri,
    });
    void reply.code(201).header("cache-control", "no-store");
    return { data: authorization };
  });

  api.delete(`${workspaceBase}/accounts/:accountId`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(accountParamsSchema, request.params);
    const principal = await authenticate(request, options);
    await options.authService.authorizeWorkspace(
      principal,
      params.workspaceId,
      "ACCOUNTS_MANAGE",
    );
    await options.service.disconnect({
      workspaceId: params.workspaceId,
      accountId: params.accountId,
      userId: principal.userId,
      correlationId: request.correlationId,
    });
    return reply.code(204).send();
  });

  api.get("/api/v1/oauth/:platform/callback", async (request, reply) => {
    const params = parseOrThrow(callbackParamsSchema, request.params);
    const query = parseOrThrow(callbackQuerySchema, request.query);
    let parsedState: ReturnType<typeof parseOAuthState>;
    try {
      parsedState = parseOAuthState(query.state);
    } catch {
      throw new DomainError("AUTH_ERROR", "Invalid OAuth callback");
    }
    const principal = await authenticate(request, options);
    await options.authService.authorizeWorkspace(
      principal,
      parsedState.workspaceId,
      "ACCOUNTS_MANAGE",
    );
    if (query.error !== undefined) {
      try {
        await options.service.reject({
          userId: principal.userId,
          state: query.state,
          expectedPlatformSlug: params.platform,
          providerError: query.error,
        });
      } catch {
        // The browser receives only the generic OAuth outcome below.
      }
      return await reply
        .code(303)
        .header("cache-control", "no-store")
        .redirect(accountRedirect(options.appBaseUrl, "error").toString());
    }
    try {
      await options.service.complete({
        userId: principal.userId,
        state: query.state,
        expectedPlatformSlug: params.platform,
        code: query.code ?? "",
        correlationId: request.correlationId,
      });
      return await reply
        .code(303)
        .header("cache-control", "no-store")
        .redirect(accountRedirect(options.appBaseUrl, "connected").toString());
    } catch {
      return await reply
        .code(303)
        .header("cache-control", "no-store")
        .redirect(accountRedirect(options.appBaseUrl, "error").toString());
    }
  });
}
