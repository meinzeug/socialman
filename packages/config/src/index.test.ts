import { describe, expect, it } from "vitest";

import {
  loadApiServerConfig,
  loadWebhookServerConfig,
  loadWorkerServerConfig,
  parseServerConfig,
} from "./index.js";

const validEnvironment = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://user:password@localhost:5432/socialman",
  WORKER_DATABASE_URL: "postgresql://user:password@localhost:5432/socialman",
  WEBHOOK_DATABASE_URL: "postgresql://user:password@localhost:5432/socialman",
  REDIS_URL: "redis://localhost:6379",
  S3_ENDPOINT: "http://localhost:9000",
  S3_PUBLIC_ENDPOINT: "http://localhost:9000",
  S3_HEALTH_URL: "http://localhost:9000/minio/health/ready",
  S3_REGION: "us-east-1",
  S3_BUCKET: "social-man-test",
  S3_ACCESS_KEY: "socialman",
  S3_SECRET_KEY: "a-test-secret",
  APP_BASE_URL: "http://localhost:3000",
  API_BASE_URL: "http://localhost:3001",
  SESSION_SECRET: "12345678901234567890123456789012",
  TOKEN_ENCRYPTION_KEY: "12345678901234567890123456789012",
  META_APP_SECRET: "meta-secret-at-least-sixteen",
  META_WEBHOOK_VERIFY_TOKEN: "meta-webhook-token-at-least-32-characters",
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
    expect(config.METRICS_ENABLED).toBe(false);
  });

  it("requires a separate strong token when metrics are enabled", () => {
    expect(() =>
      parseServerConfig({ ...validEnvironment, METRICS_ENABLED: "true" }),
    ).toThrow("METRICS_BEARER_TOKEN");
    expect(
      parseServerConfig({
        ...validEnvironment,
        METRICS_ENABLED: "true",
        METRICS_BEARER_TOKEN: "m".repeat(32),
      }).METRICS_ENABLED,
    ).toBe(true);
  });

  it("does not permit unknown values in explicitly parsed configuration", () => {
    expect(() =>
      parseServerConfig({ ...validEnvironment, DATABSE_URL: "typo" }),
    ).toThrow();
  });

  it("rejects short production-sensitive secrets", () => {
    expect(() =>
      parseServerConfig({ ...validEnvironment, SESSION_SECRET: "short" }),
    ).toThrow();
  });

  it("requires YouTube OAuth credentials only when its feature is enabled", () => {
    expect(() =>
      parseServerConfig({ ...validEnvironment, ENABLE_YOUTUBE: "true" }),
    ).toThrow("ENABLE_YOUTUBE");
    expect(
      parseServerConfig({
        ...validEnvironment,
        ENABLE_YOUTUBE: "true",
        YOUTUBE_CLIENT_ID: "youtube-client",
        YOUTUBE_CLIENT_SECRET: "youtube-client-secret",
      }).ENABLE_YOUTUBE,
    ).toBe(true);
    expect(
      parseServerConfig({
        ...validEnvironment,
        YOUTUBE_CLIENT_ID: "",
        YOUTUBE_CLIENT_SECRET: "",
      }).YOUTUBE_CLIENT_ID,
    ).toBeUndefined();
  });

  it("requires a complete, version-pinned Meta Login configuration", () => {
    expect(() =>
      parseServerConfig({ ...validEnvironment, ENABLE_META: "true" }),
    ).toThrow("ENABLE_META");
    const config = parseServerConfig({
      ...validEnvironment,
      ENABLE_META: "true",
      META_APP_ID: "123456789012345",
      META_APP_SECRET: "meta-secret-at-least-sixteen",
      META_LOGIN_CONFIGURATION_ID: "987654321098765",
      META_GRAPH_VERSION: "v26.0",
    });
    expect(config.ENABLE_META).toBe(true);
    expect(config.META_GRAPH_VERSION).toBe("v26.0");
    expect(() =>
      parseServerConfig({
        ...validEnvironment,
        META_GRAPH_VERSION: "latest",
      }),
    ).toThrow("META_GRAPH_VERSION");
  });

  it("allows encrypted Redis URLs and rejects unrelated protocols", () => {
    expect(
      parseServerConfig({
        ...validEnvironment,
        REDIS_URL: "rediss://redis.test:6380",
      }).REDIS_URL,
    ).toBe("rediss://redis.test:6380");
    expect(() =>
      parseServerConfig({
        ...validEnvironment,
        REDIS_URL: "https://redis.test",
      }),
    ).toThrow();
  });

  it("parses a bounded custom AI endpoint allowlist", () => {
    expect(
      parseServerConfig({
        ...validEnvironment,
        AI_ALLOWED_ENDPOINTS:
          "https://models-a.example/v1, https://models-b.example/v1",
      }).AI_ALLOWED_ENDPOINTS,
    ).toEqual(["https://models-a.example/v1", "https://models-b.example/v1"]);
  });

  it("reports invalid field names without including secret values", () => {
    try {
      parseServerConfig({
        ...validEnvironment,
        SESSION_SECRET: "this-secret-must-never-appear-in-errors",
        TOKEN_ENCRYPTION_KEY: "short",
      });
      throw new Error("Expected configuration parsing to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toContain("TOKEN_ENCRYPTION_KEY");
      expect(String(error)).not.toContain("this-secret-must-never-appear");
    }
  });

  it("parses a bounded historical encryption-key ring", () => {
    const oldKey = Buffer.alloc(32, 6).toString("base64");
    const config = parseServerConfig({
      ...validEnvironment,
      TOKEN_ENCRYPTION_KEY_VERSION: "prod-v2",
      TOKEN_DECRYPTION_KEYS: JSON.stringify({ "prod-v1": oldKey }),
    });

    expect(config.TOKEN_ENCRYPTION_KEY_VERSION).toBe("prod-v2");
    expect(config.TOKEN_DECRYPTION_KEYS).toEqual({ "prod-v1": oldKey });
    expect(() =>
      parseServerConfig({
        ...validEnvironment,
        TOKEN_DECRYPTION_KEYS: '{"prod-v1":"not-a-key"}',
      }),
    ).toThrow("TOKEN_DECRYPTION_KEYS");
  });

  it("requires process-specific credentials only in the process that uses them", () => {
    const withoutWorkerDatabase = { ...validEnvironment } as Record<
      string,
      string
    >;
    delete withoutWorkerDatabase["WORKER_DATABASE_URL"];
    const apiConfig = loadApiServerConfig(withoutWorkerDatabase);
    expect(apiConfig.SESSION_SECRET).toBeDefined();
    expect("WORKER_DATABASE_URL" in apiConfig).toBe(false);
    expect("WEBHOOK_DATABASE_URL" in apiConfig).toBe(false);
    expect("META_WEBHOOK_VERIFY_TOKEN" in apiConfig).toBe(false);
    expect(() => loadWorkerServerConfig(withoutWorkerDatabase)).toThrow(
      "WORKER_DATABASE_URL",
    );

    const withoutSession = { ...validEnvironment } as Record<string, string>;
    delete withoutSession["SESSION_SECRET"];
    const workerConfig = loadWorkerServerConfig(withoutSession);
    expect(workerConfig.WORKER_DATABASE_URL).toBeDefined();
    expect("SESSION_SECRET" in workerConfig).toBe(false);
    expect("SESSION_TTL_SECONDS" in workerConfig).toBe(false);
    expect("DATABASE_URL" in workerConfig).toBe(false);
    expect("WEBHOOK_DATABASE_URL" in workerConfig).toBe(false);
    expect("META_WEBHOOK_VERIFY_TOKEN" in workerConfig).toBe(false);
    expect("METRICS_BEARER_TOKEN" in workerConfig).toBe(false);
    expect(() => loadApiServerConfig(withoutSession)).toThrow("SESSION_SECRET");

    const webhookConfig = loadWebhookServerConfig(validEnvironment);
    expect(webhookConfig.WEBHOOK_DATABASE_URL).toContain("postgresql://");
    expect("SESSION_SECRET" in webhookConfig).toBe(false);
    expect("REDIS_URL" in webhookConfig).toBe(false);
    const withoutWebhookDatabase = { ...validEnvironment } as Record<
      string,
      string
    >;
    delete withoutWebhookDatabase["WEBHOOK_DATABASE_URL"];
    expect(() => loadWebhookServerConfig(withoutWebhookDatabase)).toThrow(
      "WEBHOOK_DATABASE_URL",
    );
  });

  it("rejects development placeholders and malformed encryption keys in production", () => {
    expect(() =>
      parseServerConfig({ ...validEnvironment, NODE_ENV: "production" }),
    ).toThrow();
    const production = parseServerConfig({
      ...validEnvironment,
      NODE_ENV: "production",
      S3_PUBLIC_ENDPOINT: "https://media.example.test",
      SESSION_SECRET: "s".repeat(64),
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      TOKEN_ENCRYPTION_KEY_VERSION: "prod-v2",
      TOKEN_DECRYPTION_KEYS: JSON.stringify({
        "prod-v1": Buffer.alloc(32, 6).toString("base64"),
      }),
    });
    expect(production.NODE_ENV).toBe("production");
    expect(production.TOKEN_ENCRYPTION_KEY_VERSION).toBe("prod-v2");
    expect(() =>
      parseServerConfig({
        ...validEnvironment,
        NODE_ENV: "production",
        S3_PUBLIC_ENDPOINT: "https://media.example.test",
        SESSION_SECRET: "s".repeat(64),
        TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
        TOKEN_ENCRYPTION_KEY_VERSION: "prod-v2",
        TOKEN_DECRYPTION_KEYS: JSON.stringify({
          "prod-v2": Buffer.alloc(32, 6).toString("base64"),
        }),
      }),
    ).toThrow("TOKEN_DECRYPTION_KEYS");
    expect(() =>
      parseServerConfig({
        ...validEnvironment,
        NODE_ENV: "production",
        S3_PUBLIC_ENDPOINT: "http://media.example.test",
        SESSION_SECRET: "s".repeat(64),
        TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      }),
    ).toThrow("S3_PUBLIC_ENDPOINT");
  });
});
