import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const repositoryUrl = new URL("./postgres-auth-repository.ts", import.meta.url);

describe("PostgresAuthRepository security invariants", () => {
  it("sets transaction-local user/workspace context with parameters", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain(
      "SELECT set_config('app.current_user_id', $1, true)",
    );
    expect(source).toContain(
      "SELECT set_config('app.current_workspace_id', $1, true)",
    );
    expect(source).toContain("BEGIN READ ONLY");
    expect(source).not.toMatch(/set_config\([^)]*\$\{/u);
  });

  it("stores session lifecycle events transactionally and never selects token hashes", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain('"LOGIN_SUCCEEDED"');
    expect(source).toContain('"LOGIN_FAILED"');
    expect(source).toContain('"SESSION_REVOKED"');
    expect(source).not.toContain('SELECT "tokenHash"');
    expect(source).not.toContain('AS "tokenHash"');
  });
});
