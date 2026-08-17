import { DomainError } from "@social-man/shared";

import type { MemberRole } from "./types.js";

export const PERMISSIONS = [
  "WORKSPACE_READ",
  "WORKSPACE_MANAGE",
  "WORKSPACE_DELETE",
  "MEMBERS_MANAGE",
  "ACCOUNTS_MANAGE",
  "CONTENT_READ",
  "CONTENT_WRITE",
  "CONTENT_PUBLISH",
  "MEDIA_WRITE",
  "COMMENTS_READ",
  "COMMENTS_MODERATE",
  "ANALYTICS_READ",
  "AI_MANAGE",
  "AUTOMATIONS_MANAGE",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const viewerPermissions = [
  "WORKSPACE_READ",
  "CONTENT_READ",
  "COMMENTS_READ",
  "ANALYTICS_READ",
] as const satisfies readonly Permission[];

const ROLE_PERMISSIONS = {
  VIEWER: viewerPermissions,
  MODERATOR: [...viewerPermissions, "COMMENTS_MODERATE"],
  EDITOR: [
    ...viewerPermissions,
    "CONTENT_WRITE",
    "CONTENT_PUBLISH",
    "MEDIA_WRITE",
  ],
  ADMIN: PERMISSIONS.filter((permission) => permission !== "WORKSPACE_DELETE"),
  OWNER: PERMISSIONS,
} as const satisfies Record<MemberRole, readonly Permission[]>;

export function hasPermission(
  role: MemberRole,
  permission: Permission,
): boolean {
  return (ROLE_PERMISSIONS[role] as readonly Permission[]).includes(permission);
}

export function requirePermission(
  role: MemberRole,
  permission: Permission,
): void {
  if (!hasPermission(role, permission)) {
    throw new DomainError("PERMISSION_ERROR", "Permission denied");
  }
}
