import { hostname } from "node:os";
import { createHash, randomUUID } from "node:crypto";

import { Pool } from "pg";
import pino from "pino";

import { DeterministicAIProvider, type AIProvider } from "@social-man/ai-core";
import { loadWorkerServerConfig } from "@social-man/config";
import { S3ObjectStorage } from "@social-man/media";
import {
  CredentialVault,
  LocalKeyEncryptionKeyProvider,
  TransientSecretVault,
  type OAuthProvider,
} from "@social-man/oauth-core";
import type { PlatformAdapter } from "@social-man/platform-core";
import { MockPlatformAdapter } from "@social-man/platform-mock";
import {
  MetaOAuthProvider,
  MetaPlatformAdapter,
} from "@social-man/platform-meta";
import {
  YouTubeOAuthProvider,
  YouTubePlatformAdapter,
} from "@social-man/platform-youtube";
import { OutboxDispatcher } from "@social-man/queue";

import { abortableDelay } from "./abortable-delay.js";
import { AIAnalysisProcessor } from "./ai-analysis-processor.js";
import { AIProviderResolver } from "./ai-provider-resolver.js";
import { AnalyticsSyncProcessor } from "./analytics-sync-processor.js";
import { AutomationProcessor } from "./automation-processor.js";
import { CommentSyncProcessor } from "./comment-sync-processor.js";
import { createBullMqOutboxPublisher } from "./bullmq-outbox-publisher.js";
import { MediaProcessor } from "./media-processor.js";
import { ModerationProcessor } from "./moderation-processor.js";
import { OAuthRefreshProcessor } from "./oauth-refresh-processor.js";
import { PostgresAIAnalysisRepository } from "./postgres-ai-analysis-repository.js";
import { PostgresAnalyticsSyncRepository } from "./postgres-analytics-sync-repository.js";
import { PostgresAutomationRepository } from "./postgres-automation-repository.js";
import { PostgresCommentSyncRepository } from "./postgres-comment-sync-repository.js";
import { PostgresMediaProcessingRepository } from "./postgres-media-repository.js";
import { PostgresModerationRepository } from "./postgres-moderation-repository.js";
import { PostgresOAuthRefreshRepository } from "./postgres-oauth-refresh-repository.js";
import { PostgresOutboxRepository } from "./postgres-outbox-repository.js";
import { PostgresPlatformCredentialProvider } from "./postgres-platform-credential-provider.js";
import { PostgresPrivacyProcessingRepository } from "./postgres-privacy-repository.js";
import { PostgresPublishingRepository } from "./postgres-publishing-repository.js";
import { PrivacyCredentialRevoker } from "./privacy-credential-revoker.js";
import { PrivacyProcessor } from "./privacy-processor.js";
import { PublishingProcessor } from "./publishing-processor.js";
import { PostgresRateLimitManager } from "./rate-limit-manager.js";
import { WorkerHeartbeat } from "./worker-heartbeat.js";

const config = loadWorkerServerConfig();
const logger = pino({
  level: config.LOG_LEVEL,
  redact: {
    censor: "[REDACTED]",
    paths: [
      "*.accessToken",
      "*.refreshToken",
      "*.secret",
      "*.password",
      "*.databaseUrl",
      "*.redisUrl",
    ],
  },
});
const database = new Pool({
  application_name: "social-man-outbox-worker",
  connectionString: config.WORKER_DATABASE_URL,
  connectionTimeoutMillis: config.READINESS_TIMEOUT_MS,
  idleTimeoutMillis: 10_000,
  max: 4,
  statement_timeout: config.READINESS_TIMEOUT_MS,
});
const publisher = createBullMqOutboxPublisher(
  config.REDIS_URL,
  config.BULLMQ_PREFIX,
);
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
const workerId = `${hostname()}:${String(process.pid)}:${randomUUID()}`;
const heartbeat = new WorkerHeartbeat(database, {
  instanceId: workerId,
  service: "main",
  hostname: hostname(),
  processId: process.pid,
  version: process.env["npm_package_version"] ?? "0.1.0",
});
const dispatcher = new OutboxDispatcher({
  repository: new PostgresOutboxRepository(database),
  publisher,
  workerId,
  batchSize: config.OUTBOX_BATCH_SIZE,
  claimTtlMs: config.OUTBOX_CLAIM_TTL_MS,
  maxAttempts: config.OUTBOX_MAX_ATTEMPTS,
});
const adapters = new Map<string, PlatformAdapter>();
const aiProviders = new Map<string, AIProvider>();
const oauthProviders = new Map<string, OAuthProvider>();
if (config.DEMO_MODE) {
  adapters.set(
    "mock",
    new MockPlatformAdapter({ allowUnknownCommentMutations: true }),
  );
  aiProviders.set("DETERMINISTIC_MOCK", new DeterministicAIProvider());
}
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
const oauthKeys = new LocalKeyEncryptionKeyProvider(
  config.TOKEN_ENCRYPTION_KEY,
  config.TOKEN_ENCRYPTION_KEY_VERSION,
  config.TOKEN_DECRYPTION_KEYS,
);
const credentialVault = new CredentialVault(oauthKeys);
const rateLimitManager = new PostgresRateLimitManager(database);
if (
  config.ENABLE_YOUTUBE &&
  config.YOUTUBE_CLIENT_ID !== undefined &&
  config.YOUTUBE_CLIENT_SECRET !== undefined
) {
  adapters.set(
    "youtube",
    new YouTubePlatformAdapter({
      quotaProjectKey: createHash("sha256")
        .update(config.YOUTUBE_CLIENT_ID)
        .digest("hex")
        .slice(0, 32),
      credentials: new PostgresPlatformCredentialProvider(
        database,
        credentialVault,
      ),
      allowPublicUploads: config.YOUTUBE_ALLOW_PUBLIC_UPLOADS,
      dailyUploadLimit: config.YOUTUBE_UPLOAD_DAILY_LIMIT,
      dailyGeneralQuotaLimit: config.YOUTUBE_GENERAL_DAILY_LIMIT,
      dailyAnalyticsSafetyLimit: config.YOUTUBE_ANALYTICS_DAILY_SAFETY_LIMIT,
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
    adapters.set(
      platform,
      new MetaPlatformAdapter({
        platform,
        appSecret: config.META_APP_SECRET,
        graphVersion: config.META_GRAPH_VERSION,
        credentials: new PostgresPlatformCredentialProvider(
          database,
          credentialVault,
        ),
      }),
    );
  }
}
const oauthRefreshProcessor = new OAuthRefreshProcessor({
  repository: new PostgresOAuthRefreshRepository(database),
  providers: oauthProviders,
  credentialVault,
  workerId,
  batchSize: Math.min(config.OUTBOX_BATCH_SIZE, 20),
  staleAfterMs: Math.max(config.OUTBOX_CLAIM_TTL_MS, 60_000),
  refreshBeforeMs: 10 * 60_000,
  callTimeoutMs: 30_000,
});
const publishingProcessor = new PublishingProcessor({
  repository: new PostgresPublishingRepository(database),
  adapters,
  workerId,
  batchSize: config.OUTBOX_BATCH_SIZE,
  staleAfterMs: Math.max(config.OUTBOX_CLAIM_TTL_MS, 60_000),
  callTimeoutMs: 60_000,
  mediaUrlSigner: storage,
  operationStateVault: new TransientSecretVault(oauthKeys),
  rateLimitManager,
});
const commentSyncProcessor = new CommentSyncProcessor({
  repository: new PostgresCommentSyncRepository(database),
  adapters,
  rateLimitManager,
  workerId,
  batchSize: Math.min(config.OUTBOX_BATCH_SIZE, 10),
  pageSize: 50,
  staleAfterMs: Math.max(config.OUTBOX_CLAIM_TTL_MS, 60_000),
  callTimeoutMs: 30_000,
  syncIntervalMs: config.COMMENT_SYNC_INTERVAL_MS,
  fullResyncAfterMs: config.COMMENT_FULL_RESYNC_INTERVAL_MS,
});
const analyticsSyncProcessor = new AnalyticsSyncProcessor({
  repository: new PostgresAnalyticsSyncRepository(database),
  adapters,
  rateLimitManager,
  workerId,
  batchSize: Math.min(config.OUTBOX_BATCH_SIZE, 4),
  staleAfterMs: Math.max(config.OUTBOX_CLAIM_TTL_MS, 60_000),
  callTimeoutMs: 30_000,
  syncIntervalMs: config.ANALYTICS_SYNC_INTERVAL_MS,
  lookbackDays: config.ANALYTICS_LOOKBACK_DAYS,
  lookbackDaysByPlatform: {
    facebook: Math.min(config.ANALYTICS_LOOKBACK_DAYS, 90),
    instagram: Math.min(config.ANALYTICS_LOOKBACK_DAYS, 90),
  },
  metrics: [
    "views",
    "engagedViews",
    "likes",
    "comments",
    "shares",
    "estimatedMinutesWatched",
    "averageViewDuration",
    "averageViewPercentage",
    "subscribersGained",
    "subscribersLost",
  ],
  metricsByPlatform: {
    facebook: ["page_media_view", "page_post_engagements"],
    instagram: ["views", "reach", "profile_views"],
  },
  postAnalyticsByPlatform: {
    youtube: {
      metrics: [
        "views",
        "engagedViews",
        "likes",
        "comments",
        "shares",
        "estimatedMinutesWatched",
        "averageViewDuration",
        "averageViewPercentage",
      ],
      contentKinds: ["VIDEO", "SHORT"],
      lookbackDays: Math.min(config.ANALYTICS_LOOKBACK_DAYS, 366),
      maxPostsPerCycle: 25,
    },
    instagram: {
      metrics: ["shares", "comments"],
      contentKinds: ["SHORT"],
      lookbackDays: 90,
      maxPostsPerCycle: 25,
    },
  },
});
const aiProviderResolver = new AIProviderResolver(
  aiProviders,
  credentialVault,
  config.AI_ALLOWED_ENDPOINTS,
);
const aiAnalysisProcessor = new AIAnalysisProcessor({
  repository: new PostgresAIAnalysisRepository(database),
  providers: aiProviders,
  workerId,
  batchSize: config.OUTBOX_BATCH_SIZE,
  staleAfterMs: Math.max(config.OUTBOX_CLAIM_TTL_MS, 60_000),
  resolveProvider: async (lease) => await aiProviderResolver.resolve(lease),
});
const automationProcessor = new AutomationProcessor({
  repository: new PostgresAutomationRepository(database),
  batchSize: config.OUTBOX_BATCH_SIZE,
  automaticModerationEnabled: config.ENABLE_AI_AUTOMOD,
});
const moderationProcessor = new ModerationProcessor({
  repository: new PostgresModerationRepository(database),
  adapters,
  rateLimitManager,
  workerId,
  batchSize: config.OUTBOX_BATCH_SIZE,
  staleAfterMs: Math.max(config.OUTBOX_CLAIM_TTL_MS, 60_000),
  callTimeoutMs: 60_000,
});
const mediaProcessor = new MediaProcessor({
  repository: new PostgresMediaProcessingRepository(database),
  storage,
  workerId,
  batchSize: Math.min(config.OUTBOX_BATCH_SIZE, 4),
  staleAfterMs: Math.max(config.OUTBOX_CLAIM_TTL_MS, 5 * 60_000),
  processingTimeoutMs: 30 * 60_000,
  maxFileSizeBytes: 5 * 1024 * 1024 * 1024,
});
const privacyCredentialRevoker = new PrivacyCredentialRevoker(
  database,
  credentialVault,
  oauthProviders,
);
const privacyProcessor = new PrivacyProcessor({
  repository: new PostgresPrivacyProcessingRepository(database),
  storage,
  workerId,
  batchSize: Math.min(config.OUTBOX_BATCH_SIZE, 10),
  staleAfterMs: Math.max(config.OUTBOX_CLAIM_TTL_MS, 60 * 60_000),
  processingTimeoutMs: 60 * 60_000,
  disconnectAccount: async (input) =>
    await privacyCredentialRevoker.disconnectAccount(input),
});
const controller = new AbortController();

const requestShutdown = (signal: NodeJS.Signals): void => {
  logger.info({ signal, workerId }, "Graceful worker shutdown requested");
  controller.abort();
};
process.once("SIGINT", () => {
  requestShutdown("SIGINT");
});
process.once("SIGTERM", () => {
  requestShutdown("SIGTERM");
});

logger.info({ workerId }, "Outbox dispatcher started");
let consecutiveFailures = 0;
while (!controller.signal.aborted) {
  let nextPollDelayMs = config.OUTBOX_POLL_INTERVAL_MS;
  try {
    await heartbeat.touch();
    const [
      outbox,
      publishing,
      aiAnalysis,
      automation,
      moderation,
      media,
      oauthRefresh,
      commentSync,
      analyticsSync,
      privacy,
    ] = await Promise.all([
      dispatcher.dispatchOnce(controller.signal),
      publishingProcessor.processDue(controller.signal),
      aiAnalysisProcessor.processDue(controller.signal),
      automationProcessor.processDue(controller.signal),
      moderationProcessor.processDue(controller.signal),
      mediaProcessor.processDue(controller.signal),
      oauthRefreshProcessor.processDue(controller.signal),
      commentSyncProcessor.processDue(controller.signal),
      analyticsSyncProcessor.processDue(controller.signal),
      privacyProcessor.processDue(controller.signal),
    ]);
    consecutiveFailures = 0;
    if (outbox.claimed > 0) {
      logger.info({ ...outbox, workerId }, "Outbox batch dispatched");
    }
    if (publishing.claimed > 0) {
      logger.info({ ...publishing, workerId }, "Publishing targets processed");
    }
    if (aiAnalysis.claimed > 0) {
      logger.info({ ...aiAnalysis, workerId }, "AI analyses processed");
    }
    if (automation.evaluated > 0) {
      logger.info({ ...automation, workerId }, "Automation rules evaluated");
    }
    if (moderation.claimed > 0) {
      logger.info({ ...moderation, workerId }, "Moderation actions processed");
    }
    if (media.claimed > 0) {
      logger.info({ ...media, workerId }, "Media assets processed");
    }
    if (oauthRefresh.claimed > 0 || oauthRefresh.warningsCreated > 0) {
      logger.info({ ...oauthRefresh, workerId }, "OAuth credentials monitored");
    }
    if (commentSync.claimed > 0) {
      logger.info(
        { ...commentSync, workerId },
        "Comment synchronization pages processed",
      );
    }
    if (analyticsSync.claimed > 0) {
      logger.info(
        { ...analyticsSync, workerId },
        "Analytics synchronization completed",
      );
    }
    if (Object.values(privacy).some((value) => value > 0)) {
      logger.info({ ...privacy, workerId }, "Privacy lifecycle processed");
    }
  } catch (error) {
    consecutiveFailures += 1;
    nextPollDelayMs = Math.min(
      30_000,
      config.OUTBOX_POLL_INTERVAL_MS *
        2 ** Math.min(consecutiveFailures - 1, 8),
    );
    logger.error(
      {
        consecutiveFailures,
        errorName: error instanceof Error ? error.name : "UnknownError",
        nextPollDelayMs,
        workerId,
      },
      "Outbox dispatch cycle failed",
    );
  }
  await abortableDelay(nextPollDelayMs, controller.signal);
}

await Promise.allSettled([heartbeat.stop(), publisher.close()]);
await database.end();
logger.info({ workerId }, "Outbox dispatcher stopped");
