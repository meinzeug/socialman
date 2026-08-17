import { z } from "zod";

import { DOMAIN_EVENT_NAMES } from "@social-man/shared";

export const QUEUE_NAMES = {
  DOMAIN_EVENTS: "domain-events",
  MEDIA: "media",
  PUBLISHING: "publishing",
  SYNC: "sync",
  AI: "ai",
  ANALYTICS: "analytics",
  NOTIFICATIONS: "notifications",
} as const;

export const outboxJobEnvelopeSchema = z
  .object({
    outboxEventId: z.uuid(),
  })
  .strict();

export type OutboxJobEnvelope = z.output<typeof outboxJobEnvelopeSchema>;

export const claimedOutboxEventSchema = z
  .object({
    id: z.uuid(),
    name: z.enum(DOMAIN_EVENT_NAMES),
    attemptCount: z.int().positive(),
  })
  .strict();
