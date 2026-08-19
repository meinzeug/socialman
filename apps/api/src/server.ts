import { loadApiServerConfig } from "@social-man/config";
import { S3ObjectStorage } from "@social-man/media";
import {
  CredentialVault,
  LocalKeyEncryptionKeyProvider,
  OAuthService,
  TransientSecretVault,
  type OAuthProvider,
} from "@social-man/oauth-core";
import { YouTubeOAuthProvider } from "@social-man/platform-youtube";
import { MetaOAuthProvider } from "@social-man/platform-meta";
import {
  Argon2idPasswordHasher,
  SessionTokenCodec,
  createAuthService,
} from "@social-man/auth";

import { createApi } from "./app.js";
import { createInfrastructureProbes } from "./infrastructure-probes.js";
import { PostgresAuthRepository } from "./postgres-auth-repository.js";
import { PostgresAISettingsRepository } from "./postgres-ai-settings-repository.js";
import { PostgresMediaRepository } from "./postgres-media-repository.js";
import { PostgresOperationsRepository } from "./postgres-operations-repository.js";
import { PostgresOAuthRepository } from "./postgres-oauth-repository.js";
import { PostgresPrivacyRepository } from "./postgres-privacy-repository.js";
import { PostgresWorkspaceRepository } from "./postgres-workspace-repository.js";
import { PostgresWorkspaceEventRepository } from "./postgres-workspace-event-repository.js";

const config = loadApiServerConfig();
const infrastructure = createInfrastructureProbes(config);
const tokenCodec = new SessionTokenCodec(config.SESSION_SECRET);
const passwordHasher = new Argon2idPasswordHasher();
const authService = await createAuthService({
  repository: new PostgresAuthRepository(infrastructure.database),
  passwordHasher,
  tokenCodec,
  sessionTtlMs: config.SESSION_TTL_SECONDS * 1_000,
});
const oauthKeys = new LocalKeyEncryptionKeyProvider(
  config.TOKEN_ENCRYPTION_KEY,
  config.TOKEN_ENCRYPTION_KEY_VERSION,
  config.TOKEN_DECRYPTION_KEYS,
);
const oauthProviders = new Map<string, OAuthProvider>();
if (
  config.ENABLE_YOUTUBE &&
  config.YOUTUBE_CLIENT_ID !== undefined &&
  config.YOUTUBE_CLIENT_SECRET !== undefined
) {
  oauthProviders.set(
    "youtube",
    new YouTubeOAuthProvider({
      clientId: config.YOUTUBE_CLIENT_ID,
      clientSecret: config.YOUTUBE_CLIENT_SECRET,
    }),
  );
}
if (
  config.ENABLE_META &&
  config.META_APP_ID !== undefined &&
  config.META_APP_SECRET !== undefined &&
  config.META_LOGIN_CONFIGURATION_ID !== undefined
) {
  for (const platform of ["facebook", "instagram"] as const) {
    oauthProviders.set(
      platform,
      new MetaOAuthProvider({
        platform,
        appId: config.META_APP_ID,
        appSecret: config.META_APP_SECRET,
        loginConfigurationId: config.META_LOGIN_CONFIGURATION_ID,
        graphVersion: config.META_GRAPH_VERSION,
      }),
    );
  }
}
const oauthService = new OAuthService({
  repository: new PostgresOAuthRepository(infrastructure.database),
  verifierVault: new TransientSecretVault(oauthKeys),
  credentialVault: new CredentialVault(oauthKeys),
  providers: oauthProviders,
});
const cookieName =
  config.NODE_ENV === "production"
    ? "__Host-socialman_session"
    : "socialman_session";
const storage = new S3ObjectStorage({
  endpoint: config.S3_ENDPOINT,
  ...(config.S3_PUBLIC_ENDPOINT === undefined
    ? {}
    : { publicEndpoint: config.S3_PUBLIC_ENDPOINT }),
  region: config.S3_REGION,
  bucket: config.S3_BUCKET,
  accessKeyId: config.S3_ACCESS_KEY,
  secretAccessKey: config.S3_SECRET_KEY,
  forcePathStyle: config.S3_FORCE_PATH_STYLE,
});
const api = await createApi({
  config: {
    appBaseUrl: config.APP_BASE_URL,
    logLevel: config.LOG_LEVEL,
    readinessTimeoutMs: config.READINESS_TIMEOUT_MS,
    trustProxy: config.TRUST_PROXY,
    metricsEnabled: config.METRICS_ENABLED,
    ...(config.METRICS_BEARER_TOKEN === undefined
      ? {}
      : { metricsBearerToken: config.METRICS_BEARER_TOKEN }),
  },
  auth: {
    service: authService,
    tokenCodec,
    cookieName,
    cookieSecure: config.NODE_ENV === "production",
    sessionTtlSeconds: config.SESSION_TTL_SECONDS,
  },
  aiSettings: {
    service: authService,
    repository: new PostgresAISettingsRepository(
      infrastructure.database,
      new CredentialVault(oauthKeys),
      config.AI_ALLOWED_ENDPOINTS,
      config.DEMO_MODE,
    ),
    cookieName,
  },
  workspace: {
    service: authService,
    repository: new PostgresWorkspaceRepository(infrastructure.database),
    cookieName,
  },
  workspaceEvents: {
    service: authService,
    repository: new PostgresWorkspaceEventRepository(infrastructure.database),
    cookieName,
  },
  media: {
    service: authService,
    repository: new PostgresMediaRepository(infrastructure.database),
    storage,
    cookieName,
  },
  oauth: {
    service: oauthService,
    authService,
    appBaseUrl: config.APP_BASE_URL,
    apiBaseUrl: config.API_BASE_URL,
    cookieName,
  },
  privacy: {
    service: authService,
    repository: new PostgresPrivacyRepository(infrastructure.database),
    storage,
    cookieName,
  },
  operations: {
    service: authService,
    repository: new PostgresOperationsRepository(infrastructure.database),
    cookieName,
  },
  readinessProbes: infrastructure.probes,
});

api.addHook("onClose", async () => {
  await infrastructure.close();
});

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  api.log.info({ signal }, "Graceful shutdown requested");
  await api.close();
};

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});

try {
  await api.listen({ host: config.API_HOST, port: config.API_PORT });
} catch (error) {
  api.log.fatal(
    { errorName: error instanceof Error ? error.name : "UnknownError" },
    "API startup failed",
  );
  await infrastructure.close();
  process.exitCode = 1;
}
