import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: ["**/dist/**", "**/node_modules/**"],
    // Integration suites use isolated tenant IDs, but PostgreSQL cascades and shared
    // role setup still take relation locks. Run files sequentially whenever the real
    // database gate is enabled so CI cannot create timeout cascades under load.
    fileParallelism: process.env["SOCIAL_MAN_TEST_DATABASE_URL"] === undefined,
    include: ["apps/*/src/**/*.test.ts", "packages/*/src/**/*.test.ts"],
  },
});
