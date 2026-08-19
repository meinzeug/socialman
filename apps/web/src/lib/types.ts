export interface WorkspaceMembership {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly role: "OWNER" | "ADMIN" | "EDITOR" | "MODERATOR" | "VIEWER";
}

export interface Session {
  readonly user: {
    readonly id: string;
    readonly displayName: string;
    readonly email: string;
  };
  readonly expiresAt: string;
  readonly workspaces: readonly WorkspaceMembership[];
}

export interface DashboardData {
  readonly connectedAccounts: number;
  readonly postsToday: number;
  readonly scheduledPosts: number;
  readonly failedPublishingTargets: number;
  readonly newComments: number;
  readonly unansweredComments: number;
  readonly moderationQueue: number;
  readonly accountProblems: number;
  readonly unreadNotifications: number;
  readonly recentJobs: readonly PublishingJob[];
}

export interface Brand {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly language: string;
  readonly tone: string;
  readonly doSay: readonly string[];
  readonly dontSay: readonly string[];
  readonly systemPrompt: string | null;
  readonly responseExamples: readonly string[];
}

export interface AccountCapability {
  readonly key: string;
  readonly status: "SUPPORTED" | "RESTRICTED" | "UNSUPPORTED" | "UNKNOWN";
  readonly available: boolean;
  readonly reason: string | null;
}

export interface SocialAccount {
  readonly id: string;
  readonly brandId: string;
  readonly platform: string;
  readonly platformDisplayName: string;
  readonly displayName: string;
  readonly username: string | null;
  readonly accountType: string;
  readonly status: string;
  readonly grantedScopes: readonly string[];
  readonly tokenStatus:
    "VALID" | "EXPIRING" | "EXPIRED" | "REVOKED" | "MISSING" | "NOT_APPLICABLE";
  readonly tokenStatusReason: string | null;
  readonly accessExpiresAt: string | null;
  readonly lastSyncedAt: string | null;
  readonly commentLastSyncedAt: string | null;
  readonly commentLastFullSyncedAt: string | null;
  readonly commentNextSyncAt: string | null;
  readonly commentSyncFailureCount: number;
  readonly commentSyncError: string | null;
  readonly analyticsLastSyncedAt: string | null;
  readonly analyticsNextSyncAt: string | null;
  readonly analyticsSyncFailureCount: number;
  readonly analyticsSyncError: string | null;
  readonly capabilities: readonly AccountCapability[];
}

export interface OAuthProviderSummary {
  readonly slug: string;
  readonly displayName: string;
  readonly scopes: readonly string[];
}

export type ContentKind = "TEXT" | "IMAGE" | "VIDEO" | "SHORT" | "STORY";

export interface ContentVariant {
  readonly id: string;
  readonly socialAccountId: string;
  readonly thumbnailMediaId: string | null;
  readonly accountDisplayName: string;
  readonly platform: string;
  readonly kind: ContentKind;
  readonly title: string | null;
  readonly text: string;
  readonly platformFields: Readonly<Record<string, unknown>>;
  readonly version: number;
}

export interface ContentItem {
  readonly id: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly sourceMediaId: string | null;
  readonly status: "DRAFT" | "READY" | "SCHEDULED" | "ARCHIVED";
  readonly title: string | null;
  readonly text: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly variants: readonly ContentVariant[];
}

export interface PublishingTarget {
  readonly id: string;
  readonly socialAccountId: string;
  readonly accountDisplayName: string;
  readonly platform: string;
  readonly status: string;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly lastErrorCategory: string | null;
  readonly lastErrorMessage: string | null;
  readonly publishedAt: string | null;
}

export interface PublishingJob {
  readonly id: string;
  readonly contentItemId: string;
  readonly status: string;
  readonly scheduledAt: string | null;
  readonly requestedZone: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly targets: readonly PublishingTarget[];
}

export interface CommentAnalysis {
  readonly classifications: readonly string[];
  readonly sentiment: string | null;
  readonly confidence: number | null;
  readonly toxicity: number | null;
  readonly spamProbability: number | null;
  readonly recommendedAction: string | null;
  readonly suggestedReply: string | null;
  readonly model: string;
  readonly completedAt: string | null;
}

export interface UnifiedComment {
  readonly id: string;
  readonly platformCommentId: string;
  readonly socialAccountId: string;
  readonly accountDisplayName: string;
  readonly platform: string;
  readonly platformPostId: string | null;
  readonly authorName: string;
  readonly authorPlatformId: string;
  readonly text: string;
  readonly publishedAt: string;
  readonly likeCount: number | null;
  readonly status: string;
  readonly answered: boolean;
  readonly manuallyFlagged: boolean;
  readonly needsReview: boolean;
  readonly capabilities: {
    readonly reply: boolean;
    readonly hide: boolean;
    readonly delete: boolean;
  };
  readonly analysis: CommentAnalysis | null;
}

export interface ModerationAction {
  readonly id: string;
  readonly commentId: string;
  readonly action: "IGNORE" | "REPLY" | "FLAG" | "HIDE" | "DELETE";
  readonly status: string;
  readonly reason: string;
  readonly createdAt: string;
}

export type BulkModerationAction =
  "IGNORE" | "FLAG" | "HIDE" | "DELETE" | "ANALYZE";

export interface BulkModerationPreview {
  readonly token: string;
  readonly expiresAt: string;
  readonly action: BulkModerationAction;
  readonly items: readonly {
    readonly commentId: string;
    readonly allowed: boolean;
    readonly reason: string | null;
  }[];
}

export interface BulkModerationResult {
  readonly commentId: string;
  readonly status: "QUEUED" | "COMPLETED" | "SKIPPED" | "FAILED";
  readonly resourceId: string | null;
  readonly error: string | null;
}

export interface AIAnalysisRequest {
  readonly id: string;
  readonly commentId: string;
  readonly status: string;
  readonly provider: string;
  readonly model: string;
  readonly createdAt: string;
}

export interface MediaAsset {
  readonly id: string;
  readonly kind: "IMAGE" | "VIDEO";
  readonly state:
    | "UPLOADING"
    | "QUARANTINED"
    | "INSPECTING"
    | "READY"
    | "REJECTED"
    | "DELETED";
  readonly originalName: string;
  readonly declaredMimeType: string | null;
  readonly detectedMimeType: string | null;
  readonly sizeBytes: number | null;
  readonly sha256: string | null;
  readonly probeData: Readonly<Record<string, unknown>> | null;
  readonly rejectionReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MediaUploadSession {
  readonly asset: MediaAsset;
  readonly upload: {
    readonly url: string;
    readonly method: "PUT";
    readonly headers: Readonly<Record<string, string>>;
    readonly expiresAt: string;
  };
}

export interface RetentionPolicy {
  readonly rawPayloadDays: number;
  readonly commentRetentionDays: number;
  readonly analyticsRetentionDays: number;
  readonly aiPayloadDays: number;
  readonly notificationDays: number;
  readonly auditDays: number;
  readonly outboxDays: number;
  readonly exportAvailabilityDays: number;
  readonly backupMaximumDays: number;
  readonly lastAppliedAt: string | null;
  readonly updatedAt: string;
}

export interface PrivacyExport {
  readonly id: string;
  readonly status: "QUEUED" | "PROCESSING" | "READY" | "FAILED" | "EXPIRED";
  readonly sha256: string | null;
  readonly sizeBytes: number | null;
  readonly downloadAvailable: boolean;
  readonly expiresAt: string | null;
  readonly completedAt: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

export interface WorkspaceDeletion {
  readonly id: string;
  readonly status: "PENDING" | "PROCESSING" | "FAILED";
  readonly scheduledFor: string;
  readonly createdAt: string;
  readonly lastError: string | null;
}

export interface PrivacyOverview {
  readonly workspaceSlug: string;
  readonly policy: RetentionPolicy;
  readonly exports: readonly PrivacyExport[];
  readonly deletion: WorkspaceDeletion | null;
}

export interface CalendarEntry {
  readonly id: string;
  readonly contentItemId: string;
  readonly contentTitle: string | null;
  readonly brandName: string;
  readonly status: string;
  readonly scheduledAt: string;
  readonly requestedZone: string | null;
  readonly targets: readonly {
    readonly id: string;
    readonly platform: string;
    readonly accountDisplayName: string;
    readonly status: string;
  }[];
}

export interface AnalyticsMetric {
  readonly platform: string;
  readonly providerMetric: string;
  readonly normalizedName: string | null;
  readonly unit: string;
  readonly definition: string;
  readonly aggregationSafe: boolean;
  readonly total: string | null;
  readonly points: readonly {
    readonly subjectKey: string;
    readonly value: string;
    readonly windowStart: string | null;
    readonly windowEnd: string | null;
    readonly observedAt: string;
  }[];
}

export interface AIUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costMicros: string;
  readonly currency: string | null;
  readonly analysesCompleted: number;
  readonly groups: readonly {
    readonly provider: string;
    readonly model: string;
    readonly taskType: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costMicros: string;
  }[];
}

export type AIProviderType =
  "DETERMINISTIC_MOCK" | "OPENAI" | "OPENROUTER" | "OPENAI_COMPATIBLE";

export interface AIProviderConfig {
  readonly id: string;
  readonly name: string;
  readonly providerType: AIProviderType;
  readonly endpoint: string | null;
  readonly model: string;
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly hasCredential: boolean;
  readonly enabled: boolean;
  readonly monthlyBudgetMicros: string | null;
  readonly budgetCurrency: string | null;
  readonly inputPriceMicrosPerMillion: string | null;
  readonly outputPriceMicrosPerMillion: string | null;
  readonly pricingCurrency: string | null;
  readonly pricingVersion: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkspaceNotification {
  readonly id: string;
  readonly severity: "INFO" | "WARNING" | "ERROR" | "CRITICAL";
  readonly status: "UNREAD" | "READ" | "DISMISSED";
  readonly type: string;
  readonly title: string;
  readonly message: string;
  readonly actionUrl: string | null;
  readonly createdAt: string;
  readonly readAt: string | null;
}

export interface AuditEntry {
  readonly id: string;
  readonly actorType: string;
  readonly actorName: string | null;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly reason: string | null;
  readonly correlationId: string;
  readonly occurredAt: string;
}

export interface SearchResult {
  readonly id: string;
  readonly type: "ACCOUNT" | "COMMENT" | "CONTENT" | "POST" | "USER";
  readonly title: string;
  readonly subtitle: string | null;
  readonly href: string;
  readonly occurredAt: string | null;
}

export interface SystemStatus {
  readonly outbox: Readonly<Record<string, number>>;
  readonly publishingQueued: number;
  readonly publishingFailed: number;
  readonly mediaProcessing: number;
  readonly mediaFailed: number;
  readonly expiringRateLimits: number;
  readonly lastEventAt: string | null;
}

export interface RateLimitBucket {
  readonly id: string;
  readonly platform: string;
  readonly accountDisplayName: string | null;
  readonly quotaType: string;
  readonly limit: string | null;
  readonly remaining: string | null;
  readonly resetAt: string | null;
  readonly observedAt: string;
  readonly source: string;
}

export type AutomationRuleField =
  | "TEXT"
  | "HAS_URL"
  | "TOXICITY"
  | "SPAM_PROBABILITY"
  | "SENTIMENT"
  | "CLASSIFICATION"
  | "AUTHOR_PLATFORM_ID";

export type AutomationRuleOperator =
  | "CONTAINS"
  | "NOT_CONTAINS"
  | "EQUALS"
  | "INCLUDES"
  | "GREATER_THAN"
  | "GREATER_THAN_OR_EQUAL"
  | "LESS_THAN"
  | "LESS_THAN_OR_EQUAL";

export interface AutomationCondition {
  readonly type: "PREDICATE" | "ALL" | "ANY" | "NOT";
  readonly field?: AutomationRuleField;
  readonly operator?: AutomationRuleOperator;
  readonly value?: string | number | boolean;
  readonly conditions?: readonly AutomationCondition[];
  readonly condition?: AutomationCondition;
}

export interface AutomationRule {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly brandId: string | null;
  readonly brandName: string | null;
  readonly socialAccountId: string | null;
  readonly accountDisplayName: string | null;
  readonly enabled: boolean;
  readonly priority: number;
  readonly conditionTree: AutomationCondition;
  readonly action: "IGNORE" | "FLAG" | "HIDE" | "DELETE";
  readonly minimumConfidence: number | null;
  readonly automaticAllowed: boolean;
  readonly matchedCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}
