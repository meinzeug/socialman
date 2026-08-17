import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import type { AuthService, SessionTokenCodec } from "@social-man/auth";
import { DomainError } from "@social-man/shared";

const loginBodySchema = z
  .object({
    email: z.email().max(320),
    password: z.string().min(1).max(1_024),
  })
  .strict();

export interface AuthRoutesOptions {
  readonly service: Pick<
    AuthService,
    "authenticate" | "listWorkspaces" | "login" | "logout"
  >;
  readonly tokenCodec: SessionTokenCodec;
  readonly allowedOrigin: string;
  readonly cookieName: string;
  readonly cookieSecure: boolean;
  readonly sessionTtlSeconds: number;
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

function requestContext(
  request: FastifyRequest,
  tokenCodec: SessionTokenCodec,
) {
  const userAgent = singleHeader(request.headers["user-agent"]);
  return {
    requestId: request.id,
    ipAddressHash: tokenCodec.fingerprint(request.ip),
    ...(userAgent === undefined
      ? {}
      : { userAgentHash: tokenCodec.fingerprint(userAgent) }),
  };
}

function cookieOptions(options: AuthRoutesOptions) {
  return {
    httpOnly: true,
    maxAge: options.sessionTtlSeconds,
    path: "/",
    sameSite: "lax" as const,
    secure: options.cookieSecure,
  };
}

export function registerAuthRoutes(
  api: FastifyInstance,
  options: AuthRoutesOptions,
): void {
  api.post(
    "/api/v1/auth/login",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      requireTrustedOrigin(request, options.allowedOrigin);
      const parsed = loginBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw new DomainError("VALIDATION_ERROR", "Invalid login request");
      }
      const result = await options.service.login({
        ...parsed.data,
        ...requestContext(request, options.tokenCodec),
      });
      void reply.header("cache-control", "no-store");
      void reply.setCookie(
        options.cookieName,
        result.token,
        cookieOptions(options),
      );
      return {
        data: {
          user: {
            id: result.principal.userId,
            displayName: result.principal.displayName,
            email: result.principal.normalizedEmail,
          },
          expiresAt: result.principal.expiresAt.toISOString(),
        },
      };
    },
  );

  api.post("/api/v1/auth/logout", async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    await options.service.logout(
      request.cookies[options.cookieName],
      requestContext(request, options.tokenCodec),
    );
    void reply.clearCookie(options.cookieName, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: options.cookieSecure,
    });
    void reply.header("cache-control", "no-store");
    return reply.code(204).send();
  });

  api.get("/api/v1/auth/session", async (request, reply) => {
    const principal = await options.service.authenticate(
      request.cookies[options.cookieName],
    );
    const workspaces = await options.service.listWorkspaces(principal);
    void reply.header("cache-control", "no-store");
    return {
      data: {
        user: {
          id: principal.userId,
          displayName: principal.displayName,
          email: principal.normalizedEmail,
        },
        expiresAt: principal.expiresAt.toISOString(),
        workspaces: workspaces.map((membership) => ({
          id: membership.workspaceId,
          slug: membership.workspaceSlug,
          name: membership.workspaceName,
          role: membership.role,
        })),
      },
    };
  });
}
