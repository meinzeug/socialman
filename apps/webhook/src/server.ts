import { Pool } from "pg";

import { loadWebhookServerConfig } from "@social-man/config";
import {
  LocalKeyEncryptionKeyProvider,
  TransientSecretVault,
} from "@social-man/oauth-core";
import type { WebhookOperations } from "@social-man/platform-core";
import { MetaPlatformAdapter } from "@social-man/platform-meta";

import { createWebhookApp } from "./app.js";
import { PostgresWebhookIngressRepository } from "./postgres-webhook-ingress-repository.js";

const config = loadWebhookServerConfig();
const database = new Pool({
  application_name: "social-man-webhook",
  connectionString: config.WEBHOOK_DATABASE_URL,
  connectionTimeoutMillis: config.READINESS_TIMEOUT_MS,
  idleTimeoutMillis: 10_000,
  max: 4,
  statement_timeout: config.READINESS_TIMEOUT_MS,
});
const keys = new LocalKeyEncryptionKeyProvider(
  config.TOKEN_ENCRYPTION_KEY,
  config.TOKEN_ENCRYPTION_KEY_VERSION,
  config.TOKEN_DECRYPTION_KEYS,
);
const repository = new PostgresWebhookIngressRepository(
  database,
  new TransientSecretVault(keys),
);
const unavailableCredentials = {
  getCredential: (): Promise<never> =>
    Promise.reject(
      new Error("Webhook ingress cannot access OAuth credentials"),
    ),
};
const operations = new Map<"facebook" | "instagram", WebhookOperations>();
for (const platform of ["facebook", "instagram"] as const) {
  const adapter = new MetaPlatformAdapter({
    platform,
    appSecret: config.META_APP_SECRET,
    graphVersion: config.META_GRAPH_VERSION,
    credentials: unavailableCredentials,
  });
  operations.set(platform, adapter.webhooks);
}
const app = await createWebhookApp({
  operations,
  repository,
  verifyToken: config.META_WEBHOOK_VERIFY_TOKEN,
  trustProxy: config.TRUST_PROXY,
  logger: {
    level: config.LOG_LEVEL,
    redact: [
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers.x-hub-signature-256",
    ],
  },
});

app.addHook("onClose", async () => {
  await database.end();
});

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  app.log.info({ signal }, "Graceful shutdown requested");
  await app.close();
};
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ host: config.WEBHOOK_HOST, port: config.WEBHOOK_PORT });
} catch (error) {
  app.log.fatal(
    { errorName: error instanceof Error ? error.name : "UnknownError" },
    "Webhook ingress startup failed",
  );
  await database.end();
  process.exitCode = 1;
}
