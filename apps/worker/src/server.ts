import { hostname } from "node:os";
import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import pino from "pino";

import { loadWorkerServerConfig } from "@social-man/config";
import type { PlatformAdapter } from "@social-man/platform-core";
import { MockPlatformAdapter } from "@social-man/platform-mock";
import { OutboxDispatcher } from "@social-man/queue";

import { abortableDelay } from "./abortable-delay.js";
import { createBullMqOutboxPublisher } from "./bullmq-outbox-publisher.js";
import { PostgresOutboxRepository } from "./postgres-outbox-repository.js";
import { PostgresPublishingRepository } from "./postgres-publishing-repository.js";
import { PublishingProcessor } from "./publishing-processor.js";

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
const workerId = `${hostname()}:${String(process.pid)}:${randomUUID()}`;
const dispatcher = new OutboxDispatcher({
  repository: new PostgresOutboxRepository(database),
  publisher,
  workerId,
  batchSize: config.OUTBOX_BATCH_SIZE,
  claimTtlMs: config.OUTBOX_CLAIM_TTL_MS,
  maxAttempts: config.OUTBOX_MAX_ATTEMPTS,
});
const adapters = new Map<string, PlatformAdapter>();
if (config.DEMO_MODE) {
  adapters.set("mock", new MockPlatformAdapter());
}
const publishingProcessor = new PublishingProcessor({
  repository: new PostgresPublishingRepository(database),
  adapters,
  workerId,
  batchSize: config.OUTBOX_BATCH_SIZE,
  staleAfterMs: Math.max(config.OUTBOX_CLAIM_TTL_MS, 60_000),
  callTimeoutMs: 60_000,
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
    const [outbox, publishing] = await Promise.all([
      dispatcher.dispatchOnce(controller.signal),
      publishingProcessor.processDue(controller.signal),
    ]);
    consecutiveFailures = 0;
    if (outbox.claimed > 0) {
      logger.info({ ...outbox, workerId }, "Outbox batch dispatched");
    }
    if (publishing.claimed > 0) {
      logger.info({ ...publishing, workerId }, "Publishing targets processed");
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

await Promise.allSettled([publisher.close(), database.end()]);
logger.info({ workerId }, "Outbox dispatcher stopped");
