import { Queue } from "bullmq";

import {
  type ClaimedOutboxEvent,
  type OutboxPublisher,
  QUEUE_NAMES,
  claimedOutboxEventSchema,
  outboxJobEnvelopeSchema,
} from "@social-man/queue";

interface QueuePort {
  add(
    name: string,
    data: { readonly outboxEventId: string },
    options: {
      readonly attempts: number;
      readonly jobId: string;
      readonly removeOnComplete: {
        readonly age: number;
        readonly count: number;
      };
      readonly removeOnFail: { readonly age: number; readonly count: number };
    },
  ): Promise<unknown>;
  close(): Promise<void>;
}

export class BullMqOutboxPublisher implements OutboxPublisher {
  public constructor(private readonly queue: QueuePort) {}

  public async publish(event: ClaimedOutboxEvent): Promise<void> {
    const parsedEvent = claimedOutboxEventSchema.parse(event);
    const envelope = outboxJobEnvelopeSchema.parse({
      outboxEventId: parsedEvent.id,
    });
    await this.queue.add(parsedEvent.name, envelope, {
      attempts: 1,
      jobId: parsedEvent.id,
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: { age: 604_800, count: 50_000 },
    });
  }

  public async close(): Promise<void> {
    await this.queue.close();
  }
}

export function createBullMqOutboxPublisher(
  redisUrlValue: string,
  prefix: string,
): BullMqOutboxPublisher {
  const redisUrl = new URL(redisUrlValue);
  if (redisUrl.protocol !== "redis:" && redisUrl.protocol !== "rediss:") {
    throw new Error("REDIS_URL must use redis:// or rediss://");
  }
  if (redisUrl.search.length > 0 || redisUrl.hash.length > 0) {
    throw new Error("REDIS_URL must not contain query parameters or fragments");
  }
  const databasePath = redisUrl.pathname.replace(/^\//u, "");
  const database = databasePath.length === 0 ? 0 : Number(databasePath);
  if (!Number.isInteger(database) || database < 0) {
    throw new Error("REDIS_URL contains an invalid database number");
  }
  const connection = {
    host: redisUrl.hostname,
    port: redisUrl.port.length === 0 ? 6_379 : Number(redisUrl.port),
    db: database,
    ...(redisUrl.username.length === 0
      ? {}
      : { username: decodeURIComponent(redisUrl.username) }),
    ...(redisUrl.password.length === 0
      ? {}
      : { password: decodeURIComponent(redisUrl.password) }),
    ...(redisUrl.protocol === "rediss:" ? { tls: {} } : {}),
  };
  const queue = new Queue(QUEUE_NAMES.DOMAIN_EVENTS, {
    connection,
    prefix,
  });
  queue.on("error", () => {
    // Publication failures are returned by queue.add and handled by the outbox state
    // machine. Suppressing BullMQ's raw connection error avoids unredacted stderr.
  });
  return new BullMqOutboxPublisher(queue);
}
