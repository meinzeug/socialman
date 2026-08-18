import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import {
  type AuthRepository,
  type CreateSessionInput,
  type CredentialRecord,
  type FailedLoginInput,
  type MemberRole,
  type RevokeSessionInput,
  type SessionPrincipal,
  type UserStatus,
  type WorkspaceMembership,
} from "@social-man/auth";
import {
  DomainError,
  ids,
  type UserId,
  type WorkspaceId,
} from "@social-man/shared";

interface CredentialRow extends QueryResultRow {
  readonly id: string;
  readonly normalizedEmail: string;
  readonly displayName: string;
  readonly passwordHash: string | null;
  readonly status: string;
}

interface SessionRow extends QueryResultRow {
  readonly sessionId: string;
  readonly userId: string;
  readonly normalizedEmail: string;
  readonly displayName: string;
  readonly expiresAt: Date;
}

interface MembershipRow extends QueryResultRow {
  readonly workspaceId: string;
  readonly workspaceSlug: string;
  readonly workspaceName: string;
  readonly role: string;
  readonly deletionScheduledAt: Date | null;
}

function parseUserStatus(value: string): UserStatus {
  switch (value) {
    case "ACTIVE":
    case "DISABLED":
    case "PENDING":
      return value;
    default:
      throw new Error("Database returned an unknown user status");
  }
}

function parseMemberRole(value: string): MemberRole {
  switch (value) {
    case "OWNER":
    case "ADMIN":
    case "EDITOR":
    case "MODERATOR":
    case "VIEWER":
      return value;
    default:
      throw new Error("Database returned an unknown member role");
  }
}

function mapCredential(row: CredentialRow): CredentialRecord {
  return {
    id: ids.user(row.id),
    normalizedEmail: row.normalizedEmail,
    displayName: row.displayName,
    passwordHash: row.passwordHash,
    status: parseUserStatus(row.status),
  };
}

function mapSession(row: SessionRow): SessionPrincipal {
  return {
    sessionId: row.sessionId,
    userId: ids.user(row.userId),
    normalizedEmail: row.normalizedEmail,
    displayName: row.displayName,
    expiresAt: row.expiresAt,
  };
}

function mapMembership(row: MembershipRow): WorkspaceMembership {
  return {
    workspaceId: ids.workspace(row.workspaceId),
    workspaceSlug: row.workspaceSlug,
    workspaceName: row.workspaceName,
    role: parseMemberRole(row.role),
    deletionScheduledAt: row.deletionScheduledAt,
  };
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction error. The pool discards broken clients.
  }
}

export class PostgresAuthRepository implements AuthRepository {
  public constructor(private readonly database: Pool) {}

  public async findCredentialByNormalizedEmail(
    normalizedEmail: string,
  ): Promise<CredentialRecord | undefined> {
    const result = await this.database.query<CredentialRow>(
      `
        SELECT
          "id"::text AS "id",
          "normalizedEmail",
          "displayName",
          "passwordHash",
          "status"::text AS "status"
        FROM "users"
        WHERE "normalizedEmail" = $1
        LIMIT 1
      `,
      [normalizedEmail],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : mapCredential(row);
  }

  public async createSession(
    input: CreateSessionInput,
  ): Promise<SessionPrincipal> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const userResult = await client.query<CredentialRow>(
        `
          SELECT
            "id"::text AS "id",
            "normalizedEmail",
            "displayName",
            "passwordHash",
            "status"::text AS "status"
          FROM "users"
          WHERE "id" = $1::uuid
            AND "status" = 'ACTIVE'
          FOR SHARE
        `,
        [input.userId],
      );
      const user = userResult.rows[0];
      if (user === undefined) {
        throw new DomainError("AUTH_ERROR", "Invalid email or password");
      }

      const sessionId = randomUUID();
      await client.query(
        `
          INSERT INTO "user_sessions" (
            "id", "userId", "tokenHash", "expiresAt", "createdRequestId"
          )
          VALUES ($1::uuid, $2::uuid, $3, $4, $5)
        `,
        [
          sessionId,
          input.userId,
          input.tokenHash,
          input.expiresAt,
          input.requestId,
        ],
      );
      await this.insertAuthEvent(client, {
        eventType: "LOGIN_SUCCEEDED",
        success: true,
        requestId: input.requestId,
        userId: input.userId,
        sessionId,
        ...(input.ipAddressHash === undefined
          ? {}
          : { ipAddressHash: input.ipAddressHash }),
        ...(input.userAgentHash === undefined
          ? {}
          : { userAgentHash: input.userAgentHash }),
      });
      await client.query("COMMIT");
      return {
        sessionId,
        userId: ids.user(user.id),
        normalizedEmail: user.normalizedEmail,
        displayName: user.displayName,
        expiresAt: input.expiresAt,
      };
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async findActiveSession(
    tokenHash: string,
    now: Date,
  ): Promise<SessionPrincipal | undefined> {
    const result = await this.database.query<SessionRow>(
      `
        SELECT
          session."id"::text AS "sessionId",
          session."userId"::text AS "userId",
          session."expiresAt",
          app_user."normalizedEmail",
          app_user."displayName"
        FROM "user_sessions" AS session
        INNER JOIN "users" AS app_user ON app_user."id" = session."userId"
        WHERE session."tokenHash" = $1
          AND session."revokedAt" IS NULL
          AND session."expiresAt" > $2
          AND app_user."status" = 'ACTIVE'
        LIMIT 1
      `,
      [tokenHash, now],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : mapSession(row);
  }

  public async touchSession(
    sessionId: string,
    notSeenSince: Date,
  ): Promise<void> {
    await this.database.query(
      `
        UPDATE "user_sessions"
        SET "lastSeenAt" = NOW()
        WHERE "id" = $1::uuid
          AND "revokedAt" IS NULL
          AND "lastSeenAt" < $2
      `,
      [sessionId, notSeenSince],
    );
  }

  public async revokeSession(input: RevokeSessionInput): Promise<void> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<
        {
          readonly sessionId: string;
          readonly userId: string;
        } & QueryResultRow
      >(
        `
          UPDATE "user_sessions"
          SET
            "revokedAt" = NOW(),
            "revocationReason" = $2
          WHERE "tokenHash" = $1
            AND "revokedAt" IS NULL
          RETURNING "id"::text AS "sessionId", "userId"::text AS "userId"
        `,
        [input.tokenHash, input.reason],
      );
      const revoked = result.rows[0];
      if (revoked !== undefined) {
        await this.insertAuthEvent(client, {
          eventType: input.reason === "LOGOUT" ? "LOGOUT" : "SESSION_REVOKED",
          success: true,
          reasonCode: input.reason,
          requestId: input.requestId,
          userId: ids.user(revoked.userId),
          sessionId: revoked.sessionId,
          ...(input.ipAddressHash === undefined
            ? {}
            : { ipAddressHash: input.ipAddressHash }),
          ...(input.userAgentHash === undefined
            ? {}
            : { userAgentHash: input.userAgentHash }),
        });
      }
      await client.query("COMMIT");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async recordFailedLogin(input: FailedLoginInput): Promise<void> {
    await this.insertAuthEvent(this.database, {
      eventType: "LOGIN_FAILED",
      success: false,
      reasonCode: input.reason,
      requestId: input.requestId,
      ...(input.userId === undefined ? {} : { userId: input.userId }),
      ...(input.ipAddressHash === undefined
        ? {}
        : { ipAddressHash: input.ipAddressHash }),
      ...(input.userAgentHash === undefined
        ? {}
        : { userAgentHash: input.userAgentHash }),
    });
  }

  public async listWorkspaceMemberships(
    userId: UserId,
  ): Promise<readonly WorkspaceMembership[]> {
    return this.withUserContext(userId, undefined, async (client) => {
      const result = await client.query<MembershipRow>(
        `
          SELECT
            membership."workspaceId"::text AS "workspaceId",
            workspace."slug" AS "workspaceSlug",
            workspace."name" AS "workspaceName", workspace."deletionScheduledAt",
            membership."role"::text AS "role"
          FROM "workspace_members" AS membership
          INNER JOIN "workspaces" AS workspace
            ON workspace."id" = membership."workspaceId"
          WHERE membership."userId" = $1::uuid
            AND membership."status" = 'ACTIVE'
          ORDER BY workspace."name" ASC, workspace."id" ASC
        `,
        [userId],
      );
      return result.rows.map(mapMembership);
    });
  }

  public async findWorkspaceMembership(
    userId: UserId,
    workspaceId: WorkspaceId,
  ): Promise<WorkspaceMembership | undefined> {
    return this.withUserContext(userId, workspaceId, async (client) => {
      const result = await client.query<MembershipRow>(
        `
          SELECT
            membership."workspaceId"::text AS "workspaceId",
            workspace."slug" AS "workspaceSlug",
            workspace."name" AS "workspaceName", workspace."deletionScheduledAt",
            membership."role"::text AS "role"
          FROM "workspace_members" AS membership
          INNER JOIN "workspaces" AS workspace
            ON workspace."id" = membership."workspaceId"
          WHERE membership."userId" = $1::uuid
            AND membership."workspaceId" = $2::uuid
            AND membership."status" = 'ACTIVE'
          LIMIT 1
        `,
        [userId, workspaceId],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : mapMembership(row);
    });
  }

  private async withUserContext<Result>(
    userId: UserId,
    workspaceId: WorkspaceId | undefined,
    operation: (client: PoolClient) => Promise<Result>,
  ): Promise<Result> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [
        userId,
      ]);
      if (workspaceId !== undefined) {
        await client.query(
          "SELECT set_config('app.current_workspace_id', $1, true)",
          [workspaceId],
        );
      }
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  private async insertAuthEvent(
    queryable: Pick<Pool | PoolClient, "query">,
    event: {
      readonly eventType:
        "LOGIN_SUCCEEDED" | "LOGIN_FAILED" | "LOGOUT" | "SESSION_REVOKED";
      readonly success: boolean;
      readonly requestId: string;
      readonly reasonCode?: string;
      readonly userId?: UserId;
      readonly sessionId?: string;
      readonly ipAddressHash?: string;
      readonly userAgentHash?: string;
    },
  ): Promise<void> {
    await queryable.query(
      `
        INSERT INTO "auth_events" (
          "id", "userId", "sessionId", "eventType", "success", "reasonCode",
          "requestId", "ipAddressHash", "userAgentHash"
        )
        VALUES ($1::uuid, $2::uuid, $3::uuid, $4::"AuthEventType", $5, $6, $7, $8, $9)
      `,
      [
        randomUUID(),
        event.userId ?? null,
        event.sessionId ?? null,
        event.eventType,
        event.success,
        event.reasonCode ?? null,
        event.requestId,
        event.ipAddressHash ?? null,
        event.userAgentHash ?? null,
      ],
    );
  }
}
