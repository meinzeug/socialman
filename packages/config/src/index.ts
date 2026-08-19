import { z } from "zod";

export const SERVER_CONFIG_KEYS = [
  "NODE_ENV",
  "LOG_LEVEL",
  "DATABASE_URL",
  "WORKER_DATABASE_URL",
  "WEBHOOK_DATABASE_URL",
  "REDIS_URL",
  "S3_ENDPOINT",
  "S3_PUBLIC_ENDPOINT",
  "S3_HEALTH_URL",
  "S3_REGION",
  "S3_BUCKET",
  "S3_ACCESS_KEY",
  "S3_SECRET_KEY",
  "S3_FORCE_PATH_STYLE",
  "APP_BASE_URL",
  "API_BASE_URL",
  "API_HOST",
  "API_PORT",
  "WEBHOOK_HOST",
  "WEBHOOK_PORT",
  "READINESS_TIMEOUT_MS",
  "TRUST_PROXY",
  "METRICS_ENABLED",
  "METRICS_BEARER_TOKEN",
  "OUTBOX_POLL_INTERVAL_MS",
  "OUTBOX_BATCH_SIZE",
  "OUTBOX_CLAIM_TTL_MS",
  "OUTBOX_MAX_ATTEMPTS",
  "COMMENT_SYNC_INTERVAL_MS",
  "COMMENT_FULL_RESYNC_INTERVAL_MS",
  "ANALYTICS_SYNC_INTERVAL_MS",
  "ANALYTICS_LOOKBACK_DAYS",
  "BULLMQ_PREFIX",
  "SESSION_SECRET",
  "SESSION_TTL_SECONDS",
  "TOKEN_ENCRYPTION_KEY",
  "TOKEN_ENCRYPTION_KEY_VERSION",
  "TOKEN_DECRYPTION_KEYS",
  "DEMO_MODE",
  "ENABLE_YOUTUBE",
  "ENABLE_META",
  "ENABLE_TIKTOK",
  "ENABLE_AI_AUTOMOD",
  "AI_ALLOWED_ENDPOINTS",
  "YOUTUBE_CLIENT_ID",
  "YOUTUBE_CLIENT_SECRET",
  "YOUTUBE_ALLOW_PUBLIC_UPLOADS",
  "YOUTUBE_UPLOAD_DAILY_LIMIT",
  "YOUTUBE_GENERAL_DAILY_LIMIT",
  "YOUTUBE_ANALYTICS_DAILY_SAFETY_LIMIT",
  "META_APP_ID",
  "META_APP_SECRET",
  "META_LOGIN_CONFIGURATION_ID",
  "META_GRAPH_VERSION",
  "META_WEBHOOK_VERIFY_TOKEN",
] as const;

const booleanString = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const redisUrl = z.url().refine(
  (value) => {
    const protocol = new URL(value).protocol;
    return protocol === "redis:" || protocol === "rediss:";
  },
  { message: "Must use redis:// or rediss://" },
);

const optionalString = (minimumLength: number) =>
  z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().trim().min(minimumLength).optional(),
  );

const urlList = z.preprocess(
  (value) =>
    typeof value === "string"
      ? value
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : [],
  z.array(z.url()).max(20),
);

const canonicalEncryptionKey = z.string().refine((value) => {
  const decoded = Buffer.from(value, "base64");
  return decoded.length === 32 && decoded.toString("base64") === value;
}, "Must be canonical base64 for exactly 32 bytes");

const decryptionKeyring = z
  .string()
  .max(32_768)
  .default("{}")
  .transform((value, context): Readonly<Record<string, string>> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      context.addIssue({ code: "custom", message: "Must be valid JSON" });
      return z.NEVER;
    }
    const result = z
      .record(
        z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u),
        canonicalEncryptionKey,
      )
      .safeParse(parsed);
    if (!result.success || Object.keys(result.data).length > 10) {
      context.addIssue({
        code: "custom",
        message: "Must contain at most ten versioned 32-byte keys",
      });
      return z.NEVER;
    }
    return result.data;
  });

const baseConfigSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace"])
      .default("info"),
    DATABASE_URL: z.url().startsWith("postgresql://").optional(),
    WORKER_DATABASE_URL: z.url().startsWith("postgresql://").optional(),
    WEBHOOK_DATABASE_URL: z.url().startsWith("postgresql://").optional(),
    REDIS_URL: redisUrl,
    S3_ENDPOINT: z.url(),
    S3_PUBLIC_ENDPOINT: z.url().optional(),
    S3_HEALTH_URL: z.url(),
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(3).max(63),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(8),
    S3_FORCE_PATH_STYLE: booleanString.default(true),
    APP_BASE_URL: z.url(),
    API_BASE_URL: z.url(),
    API_HOST: z.string().min(1).default("127.0.0.1"),
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(3_001),
    WEBHOOK_HOST: z.string().min(1).default("127.0.0.1"),
    WEBHOOK_PORT: z.coerce.number().int().min(1).max(65_535).default(3_002),
    READINESS_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(30_000)
      .default(1_500),
    TRUST_PROXY: booleanString.default(false),
    METRICS_ENABLED: booleanString.default(false),
    METRICS_BEARER_TOKEN: optionalString(32),
    OUTBOX_POLL_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60_000)
      .default(1_000),
    OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
    OUTBOX_CLAIM_TTL_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(600_000)
      .default(30_000),
    OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(10),
    COMMENT_SYNC_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(86_400_000)
      .default(300_000),
    COMMENT_FULL_RESYNC_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(3_600_000)
      .max(604_800_000)
      .default(86_400_000),
    ANALYTICS_SYNC_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(900_000)
      .max(86_400_000)
      .default(21_600_000),
    ANALYTICS_LOOKBACK_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(366)
      .default(30),
    BULLMQ_PREFIX: z
      .string()
      .regex(/^[A-Za-z0-9:_-]{1,80}$/u)
      .default("social-man"),
    SESSION_SECRET: z.string().min(32).optional(),
    SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(2_592_000)
      .default(43_200),
    TOKEN_ENCRYPTION_KEY: z.string().min(32),
    TOKEN_ENCRYPTION_KEY_VERSION: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u)
      .default("local-v1"),
    TOKEN_DECRYPTION_KEYS: decryptionKeyring,
    DEMO_MODE: booleanString.default(false),
    ENABLE_YOUTUBE: booleanString.default(false),
    ENABLE_META: booleanString.default(false),
    ENABLE_TIKTOK: booleanString.default(false),
    ENABLE_AI_AUTOMOD: booleanString.default(false),
    AI_ALLOWED_ENDPOINTS: urlList,
    YOUTUBE_CLIENT_ID: optionalString(1),
    YOUTUBE_CLIENT_SECRET: optionalString(8),
    YOUTUBE_ALLOW_PUBLIC_UPLOADS: booleanString.default(false),
    YOUTUBE_UPLOAD_DAILY_LIMIT: z.coerce.number().int().positive().default(100),
    YOUTUBE_GENERAL_DAILY_LIMIT: z.coerce
      .number()
      .int()
      .positive()
      .default(10_000),
    YOUTUBE_ANALYTICS_DAILY_SAFETY_LIMIT: z.coerce
      .number()
      .int()
      .positive()
      .default(1_000),
    META_APP_ID: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^\d{5,40}$/u)
        .optional(),
    ),
    META_APP_SECRET: optionalString(16),
    META_LOGIN_CONFIGURATION_ID: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^\d{5,40}$/u)
        .optional(),
    ),
    META_GRAPH_VERSION: z
      .string()
      .regex(/^v\d{1,2}\.0$/u)
      .default("v26.0"),
    META_WEBHOOK_VERIFY_TOKEN: optionalString(32),
  })
  .strict()
  .superRefine((config, context) => {
    if (
      config.ENABLE_YOUTUBE &&
      (config.YOUTUBE_CLIENT_ID === undefined ||
        config.YOUTUBE_CLIENT_SECRET === undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["ENABLE_YOUTUBE"],
        message: "YouTube requires client ID and client secret",
      });
    }
    if (
      config.ENABLE_META &&
      (config.META_APP_ID === undefined ||
        config.META_APP_SECRET === undefined ||
        config.META_LOGIN_CONFIGURATION_ID === undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["ENABLE_META"],
        message: "Meta requires app ID, app secret and login configuration ID",
      });
    }
    if (config.METRICS_ENABLED && config.METRICS_BEARER_TOKEN === undefined) {
      context.addIssue({
        code: "custom",
        path: ["METRICS_BEARER_TOKEN"],
        message: "Enabled metrics require a bearer token",
      });
    }
    if (config.NODE_ENV !== "production") {
      return;
    }
    if (
      config.METRICS_ENABLED &&
      (config.METRICS_BEARER_TOKEN === undefined ||
        config.METRICS_BEARER_TOKEN.length < 48 ||
        config.METRICS_BEARER_TOKEN.startsWith("replace-"))
    ) {
      context.addIssue({
        code: "custom",
        path: ["METRICS_BEARER_TOKEN"],
        message: "Production metrics token is not strong enough",
      });
    }
    if (config.S3_PUBLIC_ENDPOINT === undefined) {
      context.addIssue({
        code: "custom",
        path: ["S3_PUBLIC_ENDPOINT"],
        message: "Production public storage endpoint is required",
      });
    } else if (new URL(config.S3_PUBLIC_ENDPOINT).protocol !== "https:") {
      context.addIssue({
        code: "custom",
        path: ["S3_PUBLIC_ENDPOINT"],
        message: "Production public storage endpoint must use HTTPS",
      });
    }
    if (
      config.SESSION_SECRET !== undefined &&
      (config.SESSION_SECRET.length < 64 ||
        config.SESSION_SECRET.startsWith("replace-"))
    ) {
      context.addIssue({
        code: "custom",
        path: ["SESSION_SECRET"],
        message: "Production session secret is not strong enough",
      });
    }
    const decodedEncryptionKey = Buffer.from(
      config.TOKEN_ENCRYPTION_KEY,
      "base64",
    );
    const canonicalEncryptionKey = decodedEncryptionKey.toString("base64");
    if (
      decodedEncryptionKey.length !== 32 ||
      canonicalEncryptionKey !== config.TOKEN_ENCRYPTION_KEY
    ) {
      context.addIssue({
        code: "custom",
        path: ["TOKEN_ENCRYPTION_KEY"],
        message:
          "Production token key must be canonical base64 for exactly 32 bytes",
      });
    }
    if (
      Object.hasOwn(
        config.TOKEN_DECRYPTION_KEYS,
        config.TOKEN_ENCRYPTION_KEY_VERSION,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["TOKEN_DECRYPTION_KEYS"],
        message: "Historical keys must not duplicate the active key version",
      });
    }
    if (config.DEMO_MODE) {
      context.addIssue({
        code: "custom",
        path: ["DEMO_MODE"],
        message: "Production demo mode is disabled",
      });
    }
    if (config.META_WEBHOOK_VERIFY_TOKEN?.startsWith("replace-") === true) {
      context.addIssue({
        code: "custom",
        path: ["META_WEBHOOK_VERIFY_TOKEN"],
        message: "Production Meta webhook verify token is not strong enough",
      });
    }
  });

export type ServerConfig = z.output<typeof baseConfigSchema>;
export type ApiServerConfig = Omit<
  ServerConfig,
  | "WORKER_DATABASE_URL"
  | "WEBHOOK_DATABASE_URL"
  | "WEBHOOK_HOST"
  | "WEBHOOK_PORT"
  | "META_WEBHOOK_VERIFY_TOKEN"
> & {
  readonly DATABASE_URL: string;
  readonly SESSION_SECRET: string;
};
export type WorkerServerConfig = Omit<
  ServerConfig,
  | "DATABASE_URL"
  | "WEBHOOK_DATABASE_URL"
  | "WEBHOOK_HOST"
  | "WEBHOOK_PORT"
  | "META_WEBHOOK_VERIFY_TOKEN"
  | "SESSION_SECRET"
  | "SESSION_TTL_SECONDS"
  | "METRICS_ENABLED"
  | "METRICS_BEARER_TOKEN"
> & {
  readonly WORKER_DATABASE_URL: string;
};
export interface WebhookServerConfig {
  readonly NODE_ENV: "development" | "test" | "production";
  readonly LOG_LEVEL: "fatal" | "error" | "warn" | "info" | "debug" | "trace";
  readonly WEBHOOK_DATABASE_URL: string;
  readonly WEBHOOK_HOST: string;
  readonly WEBHOOK_PORT: number;
  readonly READINESS_TIMEOUT_MS: number;
  readonly TRUST_PROXY: boolean;
  readonly TOKEN_ENCRYPTION_KEY: string;
  readonly TOKEN_ENCRYPTION_KEY_VERSION: string;
  readonly TOKEN_DECRYPTION_KEYS: Readonly<Record<string, string>>;
  readonly META_APP_SECRET: string;
  readonly META_GRAPH_VERSION: string;
  readonly META_WEBHOOK_VERIFY_TOKEN: string;
}

export class ConfigurationError extends Error {
  public readonly fields: readonly string[];

  public constructor(fields: readonly string[]) {
    super(`Invalid server configuration: ${fields.join(", ")}`);
    this.name = "ConfigurationError";
    this.fields = fields;
  }
}

export function parseServerConfig(
  environment: Readonly<Record<string, string | undefined>>,
): ServerConfig {
  const result = baseConfigSchema.safeParse(environment);
  if (!result.success) {
    const fields = [
      ...new Set(
        result.error.issues.map((issue) =>
          issue.path.length === 0 ? "environment" : issue.path.join("."),
        ),
      ),
    ].sort();
    throw new ConfigurationError(fields);
  }
  return result.data;
}

export function loadServerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ServerConfig {
  const selectedEnvironment: Record<string, string | undefined> = {};
  for (const key of SERVER_CONFIG_KEYS) {
    selectedEnvironment[key] = environment[key];
  }
  return parseServerConfig(selectedEnvironment);
}

export function loadApiServerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ApiServerConfig {
  const config = loadServerConfig(environment);
  if (
    config.DATABASE_URL === undefined ||
    config.SESSION_SECRET === undefined
  ) {
    const missingFields = [
      ...(config.DATABASE_URL === undefined ? ["DATABASE_URL"] : []),
      ...(config.SESSION_SECRET === undefined ? ["SESSION_SECRET"] : []),
    ];
    throw new ConfigurationError(missingFields);
  }
  const {
    WORKER_DATABASE_URL: workerDatabaseUrl,
    WEBHOOK_DATABASE_URL: webhookDatabaseUrl,
    WEBHOOK_HOST: webhookHost,
    WEBHOOK_PORT: webhookPort,
    META_WEBHOOK_VERIFY_TOKEN: metaWebhookVerifyToken,
    ...apiConfig
  } = config;
  void workerDatabaseUrl;
  void webhookDatabaseUrl;
  void webhookHost;
  void webhookPort;
  void metaWebhookVerifyToken;
  return {
    ...apiConfig,
    DATABASE_URL: config.DATABASE_URL,
    SESSION_SECRET: config.SESSION_SECRET,
  };
}

export function loadWorkerServerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): WorkerServerConfig {
  const config = loadServerConfig(environment);
  if (config.WORKER_DATABASE_URL === undefined) {
    throw new ConfigurationError(["WORKER_DATABASE_URL"]);
  }
  const {
    DATABASE_URL: databaseUrl,
    WEBHOOK_DATABASE_URL: webhookDatabaseUrl,
    WEBHOOK_HOST: webhookHost,
    WEBHOOK_PORT: webhookPort,
    META_WEBHOOK_VERIFY_TOKEN: metaWebhookVerifyToken,
    SESSION_SECRET: sessionSecret,
    SESSION_TTL_SECONDS: sessionTtlSeconds,
    METRICS_ENABLED: metricsEnabled,
    METRICS_BEARER_TOKEN: metricsBearerToken,
    ...workerConfig
  } = config;
  void databaseUrl;
  void webhookDatabaseUrl;
  void webhookHost;
  void webhookPort;
  void metaWebhookVerifyToken;
  void sessionSecret;
  void sessionTtlSeconds;
  void metricsEnabled;
  void metricsBearerToken;
  return {
    ...workerConfig,
    WORKER_DATABASE_URL: config.WORKER_DATABASE_URL,
  };
}

export function loadWebhookServerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): WebhookServerConfig {
  const config = loadServerConfig(environment);
  const webhookDatabaseUrl = config.WEBHOOK_DATABASE_URL;
  const metaAppSecret = config.META_APP_SECRET;
  const metaWebhookVerifyToken = config.META_WEBHOOK_VERIFY_TOKEN;
  const missingFields = [
    ...(webhookDatabaseUrl === undefined ? ["WEBHOOK_DATABASE_URL"] : []),
    ...(metaAppSecret === undefined ? ["META_APP_SECRET"] : []),
    ...(metaWebhookVerifyToken === undefined
      ? ["META_WEBHOOK_VERIFY_TOKEN"]
      : []),
  ];
  if (
    missingFields.length > 0 ||
    webhookDatabaseUrl === undefined ||
    metaAppSecret === undefined ||
    metaWebhookVerifyToken === undefined
  ) {
    throw new ConfigurationError(missingFields);
  }
  return {
    NODE_ENV: config.NODE_ENV,
    LOG_LEVEL: config.LOG_LEVEL,
    WEBHOOK_DATABASE_URL: webhookDatabaseUrl,
    WEBHOOK_HOST: config.WEBHOOK_HOST,
    WEBHOOK_PORT: config.WEBHOOK_PORT,
    READINESS_TIMEOUT_MS: config.READINESS_TIMEOUT_MS,
    TRUST_PROXY: config.TRUST_PROXY,
    TOKEN_ENCRYPTION_KEY: config.TOKEN_ENCRYPTION_KEY,
    TOKEN_ENCRYPTION_KEY_VERSION: config.TOKEN_ENCRYPTION_KEY_VERSION,
    TOKEN_DECRYPTION_KEYS: config.TOKEN_DECRYPTION_KEYS,
    META_APP_SECRET: metaAppSecret,
    META_GRAPH_VERSION: config.META_GRAPH_VERSION,
    META_WEBHOOK_VERIFY_TOKEN: metaWebhookVerifyToken,
  };
}
