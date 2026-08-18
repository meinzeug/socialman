import type {
  AccountId,
  CommentId,
  PublishingTargetId,
  WorkspaceId,
} from "@social-man/shared";

export const PLATFORM_SLUGS = [
  "mock",
  "youtube",
  "instagram",
  "facebook",
  "tiktok",
  "threads",
  "x",
  "bluesky",
  "linkedin",
  "twitch",
] as const;

export type PlatformSlug = (typeof PLATFORM_SLUGS)[number];

export interface PlatformAdapterMetadata {
  readonly slug: PlatformSlug;
  readonly displayName: string;
  readonly adapterVersion: string;
  readonly apiVersion: string;
  readonly capabilityVerifiedAt: string;
  readonly mock: boolean;
}

export interface PlatformCallContext {
  readonly workspaceId: WorkspaceId;
  readonly accountId: AccountId;
  readonly requestId: string;
  readonly correlationId: string;
  readonly deadline: Date;
  readonly signal: AbortSignal;
  readonly idempotencyKey?: string;
  readonly providerOperationState?: Readonly<Record<string, unknown>>;
  checkpointProviderOperation?(
    state: Readonly<Record<string, unknown>>,
  ): Promise<void>;
}

export interface ConnectionContext {
  readonly workspaceId: WorkspaceId;
  readonly requestId: string;
  readonly correlationId: string;
  readonly deadline: Date;
  readonly signal: AbortSignal;
}

export interface BeginConnectionRequest {
  readonly state: string;
  readonly redirectUri: string;
  readonly requestedScopes: readonly string[];
}

export interface BeginConnectionResult {
  readonly authorizationUrl: string;
  readonly expiresAt: string;
}

export interface CompleteConnectionRequest {
  readonly code: string;
  readonly redirectUri: string;
  readonly expectedState: string;
  readonly returnedState: string;
}

export interface ConnectedAccount {
  readonly providerAccountId: string;
  readonly displayName: string;
  readonly username: string | null;
  readonly accountType: string;
  readonly grantedScopes: readonly string[];
  readonly accessExpiresAt: string | null;
  readonly refreshExpiresAt: string | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface TokenRefreshResult {
  readonly accessExpiresAt: string | null;
  readonly refreshExpiresAt: string | null;
  readonly grantedScopes: readonly string[];
  readonly rotatedRefreshToken: boolean;
}

export type ContentKind = "TEXT" | "IMAGE" | "VIDEO" | "SHORT" | "STORY";

export interface PublishMedia {
  readonly mediaAssetId: string;
  readonly downloadUrl: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationSeconds: number | null;
}

export interface PublishRequest {
  readonly targetId: PublishingTargetId;
  readonly kind: ContentKind;
  readonly title: string | null;
  readonly text: string;
  readonly media: readonly PublishMedia[];
  /** Optional, separately inspected cover image for platforms that support it. */
  readonly thumbnail: PublishMedia | null;
  readonly platformFields: Readonly<Record<string, unknown>>;
}

export interface SchedulePublishRequest extends PublishRequest {
  readonly scheduledAt: string;
}

export type PublishOutcomeStatus =
  "PROCESSING" | "PUBLISHED" | "OUTCOME_UNKNOWN";

export interface PublishResult {
  readonly status: PublishOutcomeStatus;
  readonly platformPostId: string | null;
  readonly platformUrl: string | null;
  readonly providerRequestId: string | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface ProviderQuotaRequirement {
  /** Stable, non-secret deployment/provider bucket identity. */
  readonly bucketKey: string;
  readonly quotaType: string;
  readonly scope: "DEPLOYMENT" | "ACCOUNT";
  readonly units: number;
  readonly limit: number;
  readonly windowStartedAt: string;
  readonly resetAt: string;
  readonly sourceUrl: string;
}

export interface PlatformPost {
  readonly platformPostId: string;
  readonly url: string | null;
  readonly publishedAt: string;
  readonly text: string;
  readonly raw: Readonly<Record<string, unknown>>;
}

export type InteractionType = "COMMENT" | "REPLY" | "LIVE_CHAT";

export interface UnifiedPlatformComment {
  readonly id?: CommentId;
  readonly platformCommentId: string;
  readonly platformPostId: string | null;
  readonly platformThreadId: string | null;
  readonly interactionType: InteractionType;
  readonly authorPlatformId: string;
  readonly authorName: string;
  readonly text: string;
  readonly publishedAt: string;
  readonly updatedAt: string | null;
  readonly parentPlatformCommentId: string | null;
  readonly likeCount: number | null;
  readonly providerState: string | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface CursorPage<Item> {
  readonly items: readonly Item[];
  readonly nextCursor: string | null;
}

export interface ListPostsRequest {
  readonly cursor?: string;
  readonly limit: number;
  readonly since?: string;
}

export interface ListCommentsRequest {
  readonly cursor?: string;
  readonly limit: number;
  readonly platformPostId?: string;
  readonly since?: string;
}

export interface ReplyToCommentRequest {
  readonly platformCommentId: string;
  readonly text: string;
}

export type CommentModerationAction = "DELETE" | "HIDE" | "UNHIDE";

export interface CommentMutationResult {
  readonly platformCommentId: string;
  readonly providerRequestId: string | null;
  readonly providerState: string;
  readonly reversible: boolean;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface AnalyticsQuery {
  readonly subjectType: "ACCOUNT" | "POST";
  readonly platformPostId?: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly metrics: readonly string[];
}

export interface AnalyticsMetric {
  readonly providerMetric: string;
  readonly normalizedName: string | null;
  readonly value: number;
  readonly unit: "COUNT" | "MINUTES" | "SECONDS" | "PERCENT";
  readonly definition: string;
  readonly definitionVersion: string;
  readonly aggregationSafe: boolean;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface RateLimitStatus {
  readonly bucketKey: string;
  readonly limit: number | null;
  readonly remaining: number | null;
  readonly resetAt: string | null;
  readonly observedAt: string;
  readonly source: "HEADER" | "BODY" | "CONFIG" | "UNKNOWN";
}

export interface PlatformNotification {
  readonly platformNotificationId: string;
  readonly type: string;
  readonly occurredAt: string;
  readonly text: string | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface ListNotificationsRequest {
  readonly cursor?: string;
  readonly limit: number;
  readonly since?: string;
}

export interface WebhookVerificationRequest {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly rawBody: Uint8Array;
  readonly receivedAt: string;
}

export interface VerifiedWebhookEvent {
  readonly verified: boolean;
  readonly providerAccountId: string;
  readonly providerEventId: string | null;
  readonly providerOccurredAt: string | null;
  readonly eventType: string | null;
  readonly deduplicationMaterial: string;
  readonly payload: Readonly<Record<string, unknown>> | null;
  readonly rejectionReason: string | null;
}
