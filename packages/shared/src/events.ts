import { z } from "zod";

export const DOMAIN_EVENT_NAMES = [
  "account.connected",
  "account.token_refreshed",
  "content.created",
  "content.updated",
  "publish.requested",
  "publish.retry_requested",
  "publish.cancelled",
  "publish.started",
  "publish.completed",
  "publish.failed",
  "comment.received",
  "comment.updated",
  "comment.ai_analysis_requested",
  "comment.ai_analyzed",
  "comment.flagged",
  "media.uploaded",
  "media.ready",
  "moderation.requested",
  "moderation.completed",
  "analytics.updated",
  "automation.rule_changed",
  "webhook.received",
] as const;

export type DomainEventName = (typeof DOMAIN_EVENT_NAMES)[number];

export interface DomainEvent<
  Name extends DomainEventName = DomainEventName,
  Payload extends Readonly<Record<string, unknown>> = Readonly<
    Record<string, unknown>
  >,
> {
  readonly id: string;
  readonly name: Name;
  readonly schemaVersion: number;
  readonly occurredAt: string;
  readonly workspaceId: string;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly payload: Payload;
}

export const domainEventEnvelopeSchema = z
  .object({
    id: z.uuid(),
    name: z.enum(DOMAIN_EVENT_NAMES),
    schemaVersion: z.int().positive(),
    occurredAt: z.iso.datetime({ offset: true }),
    workspaceId: z.uuid(),
    correlationId: z.string().min(1).max(200),
    causationId: z.string().min(1).max(200).optional(),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();
