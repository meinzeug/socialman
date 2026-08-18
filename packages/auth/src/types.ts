import type { UserId, WorkspaceId } from "@social-man/shared";

export const MEMBER_ROLES = [
  "OWNER",
  "ADMIN",
  "EDITOR",
  "MODERATOR",
  "VIEWER",
] as const;

export type MemberRole = (typeof MEMBER_ROLES)[number];
export type UserStatus = "ACTIVE" | "DISABLED" | "PENDING";

export interface CredentialRecord {
  readonly id: UserId;
  readonly normalizedEmail: string;
  readonly displayName: string;
  readonly passwordHash: string | null;
  readonly status: UserStatus;
}

export interface SessionPrincipal {
  readonly sessionId: string;
  readonly userId: UserId;
  readonly normalizedEmail: string;
  readonly displayName: string;
  readonly expiresAt: Date;
}

export interface WorkspaceMembership {
  readonly workspaceId: WorkspaceId;
  readonly workspaceSlug: string;
  readonly workspaceName: string;
  readonly role: MemberRole;
  readonly deletionScheduledAt?: Date | null;
}

export interface AuthRequestContext {
  readonly requestId: string;
  readonly ipAddressHash?: string;
  readonly userAgentHash?: string;
}

export interface CreateSessionInput extends AuthRequestContext {
  readonly userId: UserId;
  readonly tokenHash: string;
  readonly expiresAt: Date;
}

export interface RevokeSessionInput extends AuthRequestContext {
  readonly tokenHash: string;
  readonly reason: "LOGOUT" | "ADMIN_REVOKED" | "PASSWORD_CHANGED";
}

export interface FailedLoginInput extends AuthRequestContext {
  readonly userId?: UserId;
  readonly reason: "INVALID_CREDENTIALS" | "USER_DISABLED";
}

export interface AuthRepository {
  findCredentialByNormalizedEmail(
    normalizedEmail: string,
  ): Promise<CredentialRecord | undefined>;
  createSession(input: CreateSessionInput): Promise<SessionPrincipal>;
  findActiveSession(
    tokenHash: string,
    now: Date,
  ): Promise<SessionPrincipal | undefined>;
  touchSession(sessionId: string, notSeenSince: Date): Promise<void>;
  revokeSession(input: RevokeSessionInput): Promise<void>;
  recordFailedLogin(input: FailedLoginInput): Promise<void>;
  listWorkspaceMemberships(
    userId: UserId,
  ): Promise<readonly WorkspaceMembership[]>;
  findWorkspaceMembership(
    userId: UserId,
    workspaceId: WorkspaceId,
  ): Promise<WorkspaceMembership | undefined>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(passwordHash: string, password: string): Promise<boolean>;
}
