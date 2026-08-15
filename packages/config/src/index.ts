import { z } from "zod";

const booleanString = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const baseConfigSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace"])
      .default("info"),
    DATABASE_URL: z.url().startsWith("postgresql://"),
    REDIS_URL: z.url().startsWith("redis://"),
    S3_ENDPOINT: z.url(),
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(3).max(63),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(8),
    S3_FORCE_PATH_STYLE: booleanString.default(true),
    APP_BASE_URL: z.url(),
    API_BASE_URL: z.url(),
    SESSION_SECRET: z.string().min(32),
    TOKEN_ENCRYPTION_KEY: z.string().min(32),
    DEMO_MODE: booleanString.default(false),
    ENABLE_YOUTUBE: booleanString.default(false),
    ENABLE_META: booleanString.default(false),
    ENABLE_TIKTOK: booleanString.default(false),
    ENABLE_AI_AUTOMOD: booleanString.default(false),
  })
  .strict();

export type ServerConfig = z.output<typeof baseConfigSchema>;

export function parseServerConfig(
  environment: Readonly<Record<string, string | undefined>>,
): ServerConfig {
  return baseConfigSchema.parse(environment);
}
