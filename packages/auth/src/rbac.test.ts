import { describe, expect, it } from "vitest";

import { hasPermission, requirePermission } from "./rbac.js";

describe("workspace RBAC", () => {
  it("keeps destructive workspace control owner-only", () => {
    expect(hasPermission("OWNER", "WORKSPACE_DELETE")).toBe(true);
    expect(hasPermission("ADMIN", "WORKSPACE_DELETE")).toBe(false);
    expect(() => requirePermission("ADMIN", "WORKSPACE_DELETE")).toThrow(
      "Permission denied",
    );
  });

  it("maps editor and moderator responsibilities without privilege overlap", () => {
    expect(hasPermission("EDITOR", "CONTENT_WRITE")).toBe(true);
    expect(hasPermission("EDITOR", "COMMENTS_MODERATE")).toBe(false);
    expect(hasPermission("MODERATOR", "COMMENTS_MODERATE")).toBe(true);
    expect(hasPermission("MODERATOR", "CONTENT_WRITE")).toBe(false);
    expect(hasPermission("VIEWER", "CONTENT_READ")).toBe(true);
    expect(hasPermission("VIEWER", "CONTENT_PUBLISH")).toBe(false);
  });
});
