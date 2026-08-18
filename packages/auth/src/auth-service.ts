import { randomBytes } from "node:crypto";

import {
  DomainError,
  ids,
  type UserId,
  type WorkspaceId,
} from "@social-man/shared";

import { requirePermission, type Permission } from "./rbac.js";
import type { SessionTokenCodec } from "./session-token.js";
import type {
  AuthRepository,
  AuthRequestContext,
  PasswordHasher,
  SessionPrincipal,
  WorkspaceMembership,
} from "./types.js";

const MAX_PASSWORD_BYTES = 1_024;
const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1_000;

export interface LoginInput extends AuthRequestContext {
  readonly email: string;
  readonly password: string;
}

export interface LoginResult {
  readonly token: string;
  readonly principal: SessionPrincipal;
}

export interface AuthServiceOptions {
  readonly repository: AuthRepository;
  readonly passwordHasher: PasswordHasher;
  readonly tokenCodec: SessionTokenCodec;
  readonly dummyPasswordHash: string;
  readonly sessionTtlMs: number;
  readonly now?: () => Date;
}

export function normalizeEmail(email: string): string {
  return email.trim().normalize("NFKC").toLocaleLowerCase("en-US");
}

export class AuthService {
  private readonly now: () => Date;

  public constructor(private readonly options: AuthServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  public async login(input: LoginInput): Promise<LoginResult> {
    if (Buffer.byteLength(input.password, "utf8") > MAX_PASSWORD_BYTES) {
      throw new DomainError("VALIDATION_ERROR", "Invalid login request");
    }
    const normalizedEmail = normalizeEmail(input.email);
    const credential =
      await this.options.repository.findCredentialByNormalizedEmail(
        normalizedEmail,
      );
    const passwordValid = await this.options.passwordHasher.verify(
      credential?.passwordHash ?? this.options.dummyPasswordHash,
      input.password,
    );
    if (
      credential === undefined ||
      !passwordValid ||
      credential.status !== "ACTIVE" ||
      credential.passwordHash === null
    ) {
      await this.options.repository.recordFailedLogin({
        ...(credential === undefined ? {} : { userId: credential.id }),
        reason:
          credential !== undefined && credential.status !== "ACTIVE"
            ? "USER_DISABLED"
            : "INVALID_CREDENTIALS",
        ...this.requestContext(input),
      });
      throw new DomainError("AUTH_ERROR", "Invalid email or password");
    }

    const issued = this.options.tokenCodec.issue();
    const now = this.now();
    const principal = await this.options.repository.createSession({
      userId: credential.id,
      tokenHash: issued.tokenHash,
      expiresAt: new Date(now.getTime() + this.options.sessionTtlMs),
      ...this.requestContext(input),
    });
    return { token: issued.token, principal };
  }

  public async authenticate(
    token: string | undefined,
  ): Promise<SessionPrincipal> {
    const tokenHash =
      token === undefined
        ? undefined
        : this.options.tokenCodec.hashToken(token);
    if (tokenHash === undefined) {
      throw new DomainError("AUTH_ERROR", "Authentication required");
    }
    const now = this.now();
    const principal = await this.options.repository.findActiveSession(
      tokenHash,
      now,
    );
    if (principal === undefined) {
      throw new DomainError("AUTH_ERROR", "Authentication required");
    }
    if (now.getTime() - principal.expiresAt.getTime() >= 0) {
      throw new DomainError("AUTH_ERROR", "Authentication required");
    }
    await this.options.repository.touchSession(
      principal.sessionId,
      new Date(now.getTime() - SESSION_TOUCH_INTERVAL_MS),
    );
    return principal;
  }

  public async logout(
    token: string | undefined,
    context: AuthRequestContext,
  ): Promise<void> {
    const tokenHash =
      token === undefined
        ? undefined
        : this.options.tokenCodec.hashToken(token);
    if (tokenHash === undefined) {
      return;
    }
    await this.options.repository.revokeSession({
      tokenHash,
      reason: "LOGOUT",
      ...this.requestContext(context),
    });
  }

  public async listWorkspaces(
    principal: SessionPrincipal,
  ): Promise<readonly WorkspaceMembership[]> {
    return this.options.repository.listWorkspaceMemberships(principal.userId);
  }

  public async authorizeWorkspace(
    principal: SessionPrincipal,
    workspaceIdValue: string,
    permission: Permission,
  ): Promise<WorkspaceMembership> {
    let workspaceId: WorkspaceId;
    try {
      workspaceId = ids.workspace(workspaceIdValue);
    } catch {
      throw new DomainError("VALIDATION_ERROR", "Invalid workspace identifier");
    }
    const membership = await this.options.repository.findWorkspaceMembership(
      principal.userId,
      workspaceId,
    );
    if (membership === undefined) {
      throw new DomainError("PERMISSION_ERROR", "Permission denied");
    }
    requirePermission(membership.role, permission);
    if (
      membership.deletionScheduledAt != null &&
      permission !== "WORKSPACE_READ" &&
      permission !== "WORKSPACE_DELETE"
    ) {
      throw new DomainError(
        "PERMISSION_ERROR",
        "Workspace is frozen while deletion is scheduled",
      );
    }
    return membership;
  }

  private requestContext(context: AuthRequestContext): AuthRequestContext {
    return {
      requestId: context.requestId,
      ...(context.ipAddressHash === undefined
        ? {}
        : { ipAddressHash: context.ipAddressHash }),
      ...(context.userAgentHash === undefined
        ? {}
        : { userAgentHash: context.userAgentHash }),
    };
  }
}

export async function createAuthService(
  options: Omit<AuthServiceOptions, "dummyPasswordHash">,
): Promise<AuthService> {
  const dummyPasswordHash = await options.passwordHasher.hash(
    randomBytes(32).toString("base64url"),
  );
  return new AuthService({ ...options, dummyPasswordHash });
}

export function toUserId(value: string): UserId {
  return ids.user(value);
}
