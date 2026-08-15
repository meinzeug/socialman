import { describe, expect, it } from "vitest";

import { parseServerConfig } from "./index.js";

const validEnvironment = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://user:password@localhost:5432/socialman",
  REDIS_URL: "redis://localhost:6379",
  S3_ENDPOINT: "http://localhost:9000",
  S3_REGION: "us-east-1",
  S3_BUCKET: "social-man-test",
  S3_ACCESS_KEY: "socialman",
  S3_SECRET_KEY: "a-test-secret",
  APP_BASE_URL: "http://localhost:3000",
  API_BASE_URL: "http://localhost:3001",
  SESSION_SECRET: "12345678901234567890123456789012",
  TOKEN_ENCRYPTION_KEY: "12345678901234567890123456789012",
} as const;

describe("parseServerConfig", () => {
  it("parses explicit booleans and secure server-only values", () => {
    const config = parseServerConfig({
      ...validEnvironment,
      DEMO_MODE: "true",
      ENABLE_AI_AUTOMOD: "false",
    });

    expect(config.DEMO_MODE).toBe(true);
    expect(config.ENABLE_AI_AUTOMOD).toBe(false);
  });

  it("does not permit unknown values that can hide misspelled secrets", () => {
    expect(() =>
      parseServerConfig({ ...validEnvironment, DATABSE_URL: "typo" }),
    ).toThrow();
  });

  it("rejects short production-sensitive secrets", () => {
    expect(() =>
      parseServerConfig({ ...validEnvironment, SESSION_SECRET: "short" }),
    ).toThrow();
  });
});
