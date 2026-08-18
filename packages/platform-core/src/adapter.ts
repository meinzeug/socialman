import type { CapabilitySet } from "./capabilities.js";
import type {
  AnalyticsMetric,
  AnalyticsQuery,
  BeginConnectionRequest,
  BeginConnectionResult,
  CommentModerationAction,
  CommentMutationResult,
  CompleteConnectionRequest,
  ConnectedAccount,
  ConnectionContext,
  CursorPage,
  ListCommentsRequest,
  ListNotificationsRequest,
  ListPostsRequest,
  PlatformAdapterMetadata,
  PlatformCallContext,
  PlatformPost,
  PlatformNotification,
  ProviderQuotaRequirement,
  PublishRequest,
  PublishResult,
  RateLimitStatus,
  ReplyToCommentRequest,
  SchedulePublishRequest,
  TokenRefreshResult,
  UnifiedPlatformComment,
  VerifiedWebhookEvent,
  WebhookVerificationRequest,
} from "./types.js";

export interface AccountConnectionOperations {
  begin(
    context: ConnectionContext,
    request: BeginConnectionRequest,
  ): Promise<BeginConnectionResult>;
  complete(
    context: ConnectionContext,
    request: CompleteConnectionRequest,
  ): Promise<ConnectedAccount>;
  getAccount(context: PlatformCallContext): Promise<ConnectedAccount>;
  refreshToken(context: PlatformCallContext): Promise<TokenRefreshResult>;
  revoke(context: PlatformCallContext): Promise<void>;
}

export interface PublishingOperations {
  /** Signed pull URLs must remain valid long enough for the provider to ingest media. */
  readonly mediaUrlTtlSeconds?: number;
  getQuotaRequirements?(
    context: PlatformCallContext,
    request: PublishRequest,
  ): readonly ProviderQuotaRequirement[];
  publish(
    context: PlatformCallContext,
    request: PublishRequest,
  ): Promise<PublishResult>;
  getPublishStatus(
    context: PlatformCallContext,
    platformPostId: string,
  ): Promise<PublishResult>;
  schedule?(
    context: PlatformCallContext,
    request: SchedulePublishRequest,
  ): Promise<PublishResult>;
  cancelScheduled?(
    context: PlatformCallContext,
    platformPostId: string,
  ): Promise<void>;
}

export interface PostOperations {
  list(
    context: PlatformCallContext,
    request: ListPostsRequest,
  ): Promise<CursorPage<PlatformPost>>;
}

export interface CommentOperations {
  getListQuotaRequirements?(
    context: PlatformCallContext,
    request: ListCommentsRequest,
  ): readonly ProviderQuotaRequirement[];
  list?(
    context: PlatformCallContext,
    request: ListCommentsRequest,
  ): Promise<CursorPage<UnifiedPlatformComment>>;
  getReplyQuotaRequirements?(
    context: PlatformCallContext,
    request: ReplyToCommentRequest,
  ): readonly ProviderQuotaRequirement[];
  reply?(
    context: PlatformCallContext,
    request: ReplyToCommentRequest,
  ): Promise<CommentMutationResult>;
  getModerationQuotaRequirements?(
    context: PlatformCallContext,
    platformCommentId: string,
    action: CommentModerationAction,
  ): readonly ProviderQuotaRequirement[];
  moderate?(
    context: PlatformCallContext,
    platformCommentId: string,
    action: CommentModerationAction,
  ): Promise<CommentMutationResult>;
  setLike?(
    context: PlatformCallContext,
    platformCommentId: string,
    liked: boolean,
  ): Promise<CommentMutationResult>;
}

export interface AnalyticsOperations {
  getQuotaRequirements?(
    context: PlatformCallContext,
    query: AnalyticsQuery,
  ): readonly ProviderQuotaRequirement[];
  query(
    context: PlatformCallContext,
    query: AnalyticsQuery,
  ): Promise<readonly AnalyticsMetric[]>;
}

export interface RateLimitOperations {
  getStatus(context: PlatformCallContext): Promise<readonly RateLimitStatus[]>;
}

export interface NotificationOperations {
  list(
    context: PlatformCallContext,
    request: ListNotificationsRequest,
  ): Promise<CursorPage<PlatformNotification>>;
}

export interface WebhookOperations {
  verifyAndParse(
    request: WebhookVerificationRequest,
  ): Promise<readonly VerifiedWebhookEvent[]>;
}

export interface PlatformAdapter {
  readonly metadata: PlatformAdapterMetadata;
  readonly capabilities: CapabilitySet;
  /** OAuth is normally supplied by the separate OAuthProvider boundary. */
  readonly connections?: AccountConnectionOperations;
  getCapabilities(context: PlatformCallContext): Promise<CapabilitySet>;
  readonly publishing?: PublishingOperations;
  readonly posts?: PostOperations;
  readonly comments?: CommentOperations;
  readonly analytics?: AnalyticsOperations;
  readonly notifications?: NotificationOperations;
  readonly webhooks?: WebhookOperations;
  readonly rateLimits?: RateLimitOperations;
}
