import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { ids, type UserId, type WorkspaceId } from "@social-man/shared";

import { AuthService, normalizeEmail } from "./auth-service.js";
import { SessionTokenCodec } from "./session-token.js";
import type {
  AuthRepository,
  CreateSessionInput,
  CredentialRecord,
  FailedLoginInput,
  PasswordHasher,
  RevokeSessionInput,
  SessionPrincipal,
  WorkspaceMembership,
} from "./types.js";

const userId = ids.user("9e762d1d-29fe-4efe-ad9a-ec787b897f97");
const workspaceId = ids.workspace("288cb752-4e4e-4aaf-9bcb-55a0ed15bf94");
const now = new Date("2026-08-17T12:00:00.000Z");

class TestPasswordHasher implements PasswordHasher {
  public readonly verifiedHashes: string[] = [];

  public hash(password: string): Promise<string> {
    return Promise.resolve(`hash:${password}`);
  }

  public verify(passwordHash: string, password: string): Promise<boolean> {
    this.verifiedHashes.push(passwordHash);
    return Promise.resolve(passwordHash === `hash:${password}`);
  }
}

class TestAuthRepository implements AuthRepository {
  public credential: CredentialRecord | undefined;
  public readonly sessions = new Map<string, SessionPrincipal>();
  public readonly failedLogins: FailedLoginInput[] = [];
  public readonly revoked: RevokeSessionInput[] = [];
  public readonly memberships: WorkspaceMembership[] = [];
  public createdSession: CreateSessionInput | undefined;
  public touchCount = 0;

  public findCredentialByNormalizedEmail(
    normalizedEmail: string,
  ): Promise<CredentialRecord | undefined> {
    return Promise.resolve(
      this.credential?.normalizedEmail === normalizedEmail
        ? this.credential
        : undefined,
    );
  }

  public createSession(input: CreateSessionInput): Promise<SessionPrincipal> {
    this.createdSession = input;
    const principal: SessionPrincipal = {
      sessionId: randomUUID(),
      userId: input.userId,
      normalizedEmail:
        this.credential?.normalizedEmail ?? "missing@example.test",
      displayName: this.credential?.displayName ?? "Missing",
      expiresAt: input.expiresAt,
    };
    this.sessions.set(input.tokenHash, principal);
    return Promise.resolve(principal);
  }

  public findActiveSession(
    tokenHash: string,
    lookupTime: Date,
  ): Promise<SessionPrincipal | undefined> {
    const principal = this.sessions.get(tokenHash);
    return Promise.resolve(
      principal !== undefined && principal.expiresAt > lookupTime
        ? principal
        : undefined,
    );
  }

  public touchSession(): Promise<void> {
    this.touchCount += 1;
    return Promise.resolve();
  }

  public revokeSession(input: RevokeSessionInput): Promise<void> {
    this.revoked.push(input);
    this.sessions.delete(input.tokenHash);
    return Promise.resolve();
  }

  public recordFailedLogin(input: FailedLoginInput): Promise<void> {
    this.failedLogins.push(input);
    return Promise.resolve();
  }

  public listWorkspaceMemberships(): Promise<readonly WorkspaceMembership[]> {
    return Promise.resolve(this.memberships);
  }

  public findWorkspaceMembership(
    _lookupUserId: UserId,
    lookupWorkspaceId: WorkspaceId,
  ): Promise<WorkspaceMembership | undefined> {
    return Promise.resolve(
      this.memberships.find(
        (membership) => membership.workspaceId === lookupWorkspaceId,
      ),
    );
  }
}

function activeCredential(
  overrides: Partial<CredentialRecord> = {},
): CredentialRecord {
  return {
    id: userId,
    normalizedEmail: "user@example.test",
    displayName: "Test User",
    passwordHash: "hash:correct-password",
    status: "ACTIVE",
    ...overrides,
  };
}

function createFixture() {
  const repository = new TestAuthRepository();
  const passwordHasher = new TestPasswordHasher();
  const tokenCodec = new SessionTokenCodec("s".repeat(64));
  const service = new AuthService({
    repository,
    passwordHasher,
    tokenCodec,
    dummyPasswordHash: "hash:dummy-password",
    sessionTtlMs: 3_600_000,
    now: () => now,
  });
  return { repository, passwordHasher, tokenCodec, service };
}

const requestContext = {
  requestId: "request-1",
  ipAddressHash: "1".repeat(64),
  userAgentHash: "2".repeat(64),
} as const;

describe("AuthService", () => {
  it("normalizes email, issues an opaque session and stores only its HMAC", async () => {
    const { repository, service, tokenCodec } = createFixture();
    repository.credential = activeCredential();

    const result = await service.login({
      email: "  USER@example.test  ",
      password: "correct-password",
      ...requestContext,
    });

    expect(result.principal.userId).toBe(userId);
    expect(repository.createdSession?.tokenHash).toBe(
      tokenCodec.hashToken(result.token),
    );
    expect(repository.createdSession?.tokenHash).not.toBe(result.token);
    expect(repository.createdSession?.expiresAt.toISOString()).toBe(
      "2026-08-17T13:00:00.000Z",
    );
  });

  it("uses the dummy hash and one generic error for unknown and invalid users", async () => {
    const { repository, passwordHasher, service } = createFixture();

    await expect(
      service.login({
        email: "unknown@example.test",
        password: "wrong",
        ...requestContext,
      }),
    ).rejects.toThrow("Invalid email or password");
    expect(passwordHasher.verifiedHashes).toEqual(["hash:dummy-password"]);
    expect(repository.failedLogins[0]?.reason).toBe("INVALID_CREDENTIALS");

    repository.credential = activeCredential({ status: "DISABLED" });
    await expect(
      service.login({
        email: "user@example.test",
        password: "correct-password",
        ...requestContext,
      }),
    ).rejects.toThrow("Invalid email or password");
    expect(repository.failedLogins[1]?.reason).toBe("USER_DISABLED");
  });

  it("resolves, touches and revokes only structurally valid session tokens", async () => {
    const { repository, service } = createFixture();
    repository.credential = activeCredential();
    const login = await service.login({
      email: "user@example.test",
      password: "correct-password",
      ...requestContext,
    });

    await expect(service.authenticate(login.token)).resolves.toMatchObject({
      userId,
    });
    expect(repository.touchCount).toBe(1);
    await service.logout(login.token, requestContext);
    expect(repository.revoked).toHaveLength(1);
    await expect(service.authenticate(login.token)).rejects.toThrow(
      "Authentication required",
    );
    await expect(service.authenticate("malformed")).rejects.toThrow(
      "Authentication required",
    );
  });

  it("authorizes a workspace only through active server-side membership and role", async () => {
    const { repository, service } = createFixture();
    repository.credential = activeCredential();
    repository.memberships.push({
      workspaceId,
      workspaceSlug: "demo",
      workspaceName: "Demo",
      role: "VIEWER",
    });
    const login = await service.login({
      email: "user@example.test",
      password: "correct-password",
      ...requestContext,
    });

    await expect(
      service.authorizeWorkspace(login.principal, workspaceId, "CONTENT_READ"),
    ).resolves.toMatchObject({ workspaceId });
    await expect(
      service.authorizeWorkspace(login.principal, workspaceId, "CONTENT_WRITE"),
    ).rejects.toThrow("Permission denied");
    await expect(
      service.authorizeWorkspace(login.principal, randomUUID(), "CONTENT_READ"),
    ).rejects.toThrow("Permission denied");
  });

  it("freezes mutations but permits reads and cancellation after deletion is scheduled", async () => {
    const { repository, service } = createFixture();
    repository.credential = activeCredential();
    repository.memberships.push({
      workspaceId,
      workspaceSlug: "demo",
      workspaceName: "Demo",
      role: "OWNER",
      deletionScheduledAt: new Date("2026-08-25T00:00:00.000Z"),
    });
    const login = await service.login({
      email: "user@example.test",
      password: "correct-password",
      ...requestContext,
    });

    await expect(
      service.authorizeWorkspace(
        login.principal,
        workspaceId,
        "WORKSPACE_READ",
      ),
    ).resolves.toMatchObject({ workspaceId });
    await expect(
      service.authorizeWorkspace(
        login.principal,
        workspaceId,
        "WORKSPACE_DELETE",
      ),
    ).resolves.toMatchObject({ workspaceId });
    await expect(
      service.authorizeWorkspace(login.principal, workspaceId, "CONTENT_WRITE"),
    ).rejects.toThrow("Workspace is frozen");
  });
});

describe("normalizeEmail", () => {
  it("normalizes compatibility forms before lookup", () => {
    expect(normalizeEmail("  USER＠EXAMPLE.TEST ")).toBe("user@example.test");
  });
});
