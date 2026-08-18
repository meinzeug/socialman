import { createHash } from "node:crypto";

import {
  type AnalyticsMetric,
  type AnalyticsQuery,
  type BeginConnectionRequest,
  type CapabilityDescriptor,
  type CapabilityKey,
  type CommentModerationAction,
  type CommentMutationResult,
  type CompleteConnectionRequest,
  type ConnectedAccount,
  type ConnectionContext,
  type CursorPage,
  type ListCommentsRequest,
  type ListPostsRequest,
  type PlatformAdapter,
  type PlatformCallContext,
  PlatformError,
  type PlatformPost,
  type PublishRequest,
  type PublishResult,
  type RateLimitStatus,
  type ReplyToCommentRequest,
  type TokenRefreshResult,
  type UnifiedPlatformComment,
  unsupportedCapabilities,
  withCapabilities,
} from "@social-man/platform-core";

const VERIFIED_AT = "2026-08-15";
const SOURCE_URL = "https://example.invalid/social-man/mock-platform";

const supported = (
  restrictions: readonly string[] = [],
): CapabilityDescriptor => ({
  status: "SUPPORTED",
  requiredScopes: [],
  restrictions,
  source: { url: SOURCE_URL, verifiedAt: VERIFIED_AT },
});

const supportedKeys: readonly CapabilityKey[] = [
  "ACCOUNT_READ",
  "TOKEN_REFRESH",
  "PUBLISH_TEXT",
  "PUBLISH_IMAGE",
  "PUBLISH_VIDEO",
  "PUBLISH_SHORT",
  "PUBLISH_STORY",
  "POSTS_READ",
  "COMMENTS_READ",
  "COMMENTS_REPLY",
  "COMMENTS_DELETE",
  "COMMENTS_HIDE",
  "COMMENT_LIKES_READ",
  "COMMENT_LIKE_WRITE",
  "ANALYTICS_READ",
  "RATE_LIMIT_STATUS",
] as const;

const capabilityOverrides: Partial<
  Record<CapabilityKey, CapabilityDescriptor>
> = {};
for (const key of supportedKeys) {
  capabilityOverrides[key] = supported();
}

interface MutableMockComment {
  platformCommentId: string;
  platformPostId: string | null;
  platformThreadId: string | null;
  interactionType: "COMMENT" | "REPLY";
  authorPlatformId: string;
  authorName: string;
  text: string;
  publishedAt: string;
  updatedAt: string | null;
  parentPlatformCommentId: string | null;
  likeCount: number;
  hidden: boolean;
  deleted: boolean;
  likedByAccount: boolean;
}

export interface MockPlatformAdapterOptions {
  readonly now?: () => Date;
  readonly injectedPublishFailures?: number;
  /** Demo runtime only: mirrors seeded database comments into the in-memory mock on first mutation. */
  readonly allowUnknownCommentMutations?: boolean;
}

export class MockPlatformAdapter implements PlatformAdapter {
  public readonly metadata = {
    slug: "mock",
    displayName: "Mock Platform",
    adapterVersion: "0.1.0",
    apiVersion: "mock-v1",
    capabilityVerifiedAt: VERIFIED_AT,
    mock: true,
  } as const;

  public readonly capabilities = withCapabilities(
    unsupportedCapabilities(SOURCE_URL, VERIFIED_AT),
    capabilityOverrides,
  );

  private readonly now: () => Date;
  private readonly allowUnknownCommentMutations: boolean;
  private publishFailuresRemaining: number;
  private readonly postsById = new Map<string, PlatformPost>();
  private readonly postIdByIdempotencyKey = new Map<string, string>();
  private readonly commentsById = new Map<string, MutableMockComment>();
  private readonly commentMutationByIdempotencyKey = new Map<
    string,
    CommentMutationResult
  >();

  public constructor(options: MockPlatformAdapterOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.allowUnknownCommentMutations =
      options.allowUnknownCommentMutations ?? false;
    this.publishFailuresRemaining = options.injectedPublishFailures ?? 0;
    this.commentsById.set("mock-comment-1", {
      platformCommentId: "mock-comment-1",
      platformPostId: null,
      platformThreadId: "mock-thread-1",
      interactionType: "COMMENT",
      authorPlatformId: "mock-user-1",
      authorName: "Demo User",
      text: "Woher stammt die Statistik?",
      publishedAt: this.now().toISOString(),
      updatedAt: null,
      parentPlatformCommentId: null,
      likeCount: 2,
      hidden: false,
      deleted: false,
      likedByAccount: false,
    });
  }

  public async getCapabilities(
    context: PlatformCallContext,
  ): Promise<typeof this.capabilities> {
    this.assertCallable(context);
    return this.capabilities;
  }

  public readonly connections = {
    begin: async (
      context: ConnectionContext,
      request: BeginConnectionRequest,
    ) => {
      this.assertCallable(context);
      const url = new URL("https://mock.social-man.invalid/authorize");
      url.searchParams.set("state", request.state);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("scope", request.requestedScopes.join(" "));

      return {
        authorizationUrl: url.toString(),
        expiresAt: new Date(this.now().getTime() + 300_000).toISOString(),
      };
    },
    complete: async (
      context: ConnectionContext,
      request: CompleteConnectionRequest,
    ): Promise<ConnectedAccount> => {
      this.assertCallable(context);
      if (request.expectedState !== request.returnedState) {
        throw new PlatformError("AUTH_ERROR", "OAuth state validation failed");
      }
      if (request.code.length === 0) {
        throw new PlatformError("AUTH_ERROR", "Authorization code is missing");
      }

      return this.connectedAccount();
    },
    getAccount: async (context: PlatformCallContext) => {
      this.assertCallable(context);
      return this.connectedAccount();
    },
    refreshToken: async (
      context: PlatformCallContext,
    ): Promise<TokenRefreshResult> => {
      this.assertCallable(context);
      return {
        accessExpiresAt: new Date(
          this.now().getTime() + 3_600_000,
        ).toISOString(),
        refreshExpiresAt: new Date(
          this.now().getTime() + 86_400_000,
        ).toISOString(),
        grantedScopes: ["mock.all"],
        rotatedRefreshToken: true,
      };
    },
    revoke: async (context: PlatformCallContext) => {
      this.assertCallable(context);
    },
  };

  public readonly publishing = {
    publish: async (
      context: PlatformCallContext,
      request: PublishRequest,
    ): Promise<PublishResult> => {
      this.assertCallable(context);
      const idempotencyKey = this.requireIdempotencyKey(context);
      const existingId = this.postIdByIdempotencyKey.get(idempotencyKey);
      if (existingId !== undefined) {
        return this.publishResult(this.requirePost(existingId));
      }

      if (this.publishFailuresRemaining > 0) {
        this.publishFailuresRemaining -= 1;
        throw new PlatformError(
          "NETWORK_ERROR",
          "Injected mock network failure",
          {
            retryable: true,
          },
        );
      }

      const platformPostId = `mock-post-${this.deterministicProviderId(idempotencyKey)}`;
      const post: PlatformPost = {
        platformPostId,
        url: `https://mock.social-man.invalid/posts/${platformPostId}`,
        publishedAt: this.now().toISOString(),
        text: request.text,
        raw: {
          mock: true,
          contentKind: request.kind,
          mediaCount: request.media.length,
          targetId: request.targetId,
        },
      };
      this.postsById.set(platformPostId, post);
      this.postIdByIdempotencyKey.set(idempotencyKey, platformPostId);
      return this.publishResult(post);
    },
    getPublishStatus: async (
      context: PlatformCallContext,
      platformPostId: string,
    ): Promise<PublishResult> => {
      this.assertCallable(context);
      return this.publishResult(this.requirePost(platformPostId));
    },
  };

  public readonly posts = {
    list: async (
      context: PlatformCallContext,
      request: ListPostsRequest,
    ): Promise<CursorPage<PlatformPost>> => {
      this.assertCallable(context);
      return this.page(
        [...this.postsById.values()],
        request.limit,
        request.cursor,
      );
    },
  };

  public readonly comments = {
    list: async (
      context: PlatformCallContext,
      request: ListCommentsRequest,
    ): Promise<CursorPage<UnifiedPlatformComment>> => {
      this.assertCallable(context);
      const comments = [...this.commentsById.values()]
        .filter(
          (comment) =>
            request.platformPostId === undefined ||
            comment.platformPostId === request.platformPostId,
        )
        .map((comment) => this.toUnifiedComment(comment));
      return this.page(comments, request.limit, request.cursor);
    },
    reply: async (
      context: PlatformCallContext,
      request: ReplyToCommentRequest,
    ): Promise<CommentMutationResult> => {
      this.assertCallable(context);
      const idempotencyKey = this.requireIdempotencyKey(context);
      const previousResult =
        this.commentMutationByIdempotencyKey.get(idempotencyKey);
      if (previousResult !== undefined) {
        return previousResult;
      }
      const parent = this.requireMutableComment(request.platformCommentId);
      const platformCommentId = `mock-comment-${this.deterministicProviderId(idempotencyKey)}`;
      this.commentsById.set(platformCommentId, {
        platformCommentId,
        platformPostId: parent.platformPostId,
        platformThreadId: parent.platformThreadId,
        interactionType: "REPLY",
        authorPlatformId: "mock-connected-account",
        authorName: "Social MAN Demo",
        text: request.text,
        publishedAt: this.now().toISOString(),
        updatedAt: null,
        parentPlatformCommentId: parent.platformCommentId,
        likeCount: 0,
        hidden: false,
        deleted: false,
        likedByAccount: false,
      });
      const result = this.commentMutation(platformCommentId, "PUBLISHED", true);
      this.commentMutationByIdempotencyKey.set(idempotencyKey, result);
      return result;
    },
    moderate: async (
      context: PlatformCallContext,
      platformCommentId: string,
      action: CommentModerationAction,
    ): Promise<CommentMutationResult> => {
      this.assertCallable(context);
      const idempotencyKey = this.requireIdempotencyKey(context);
      const previousResult =
        this.commentMutationByIdempotencyKey.get(idempotencyKey);
      if (previousResult !== undefined) {
        return previousResult;
      }
      const comment = this.requireMutableComment(platformCommentId);
      if (action === "DELETE") {
        comment.deleted = true;
        const result = this.commentMutation(
          platformCommentId,
          "DELETED",
          false,
        );
        this.commentMutationByIdempotencyKey.set(idempotencyKey, result);
        return result;
      }
      comment.hidden = action === "HIDE";
      const result = this.commentMutation(
        platformCommentId,
        comment.hidden ? "HIDDEN" : "VISIBLE",
        true,
      );
      this.commentMutationByIdempotencyKey.set(idempotencyKey, result);
      return result;
    },
    setLike: async (
      context: PlatformCallContext,
      platformCommentId: string,
      liked: boolean,
    ): Promise<CommentMutationResult> => {
      this.assertCallable(context);
      const idempotencyKey = this.requireIdempotencyKey(context);
      const previousResult =
        this.commentMutationByIdempotencyKey.get(idempotencyKey);
      if (previousResult !== undefined) {
        return previousResult;
      }
      const comment = this.requireMutableComment(platformCommentId);
      if (comment.likedByAccount !== liked) {
        comment.likeCount += liked ? 1 : -1;
        comment.likedByAccount = liked;
      }
      const result = this.commentMutation(
        platformCommentId,
        liked ? "LIKED" : "NOT_LIKED",
        true,
      );
      this.commentMutationByIdempotencyKey.set(idempotencyKey, result);
      return result;
    },
  };

  public readonly analytics = {
    query: async (
      context: PlatformCallContext,
      query: AnalyticsQuery,
    ): Promise<readonly AnalyticsMetric[]> => {
      this.assertCallable(context);
      return query.metrics.map((providerMetric) => ({
        providerMetric,
        normalizedName: null,
        value: this.postsById.size * 100,
        unit: "COUNT" as const,
        definition: `Deterministic mock ${providerMetric}; not a real platform metric.`,
        definitionVersion: "mock-v1",
        aggregationSafe: true,
        windowStart: query.startAt,
        windowEnd: query.endAt,
        raw: { mock: true },
      }));
    },
  };

  public readonly rateLimits = {
    getStatus: async (
      context: PlatformCallContext,
    ): Promise<readonly RateLimitStatus[]> => {
      this.assertCallable(context);
      return [
        {
          bucketKey: "mock:all",
          limit: 10_000,
          remaining: 10_000,
          resetAt: new Date(this.now().getTime() + 60_000).toISOString(),
          observedAt: this.now().toISOString(),
          source: "CONFIG",
        },
      ];
    },
  };

  private assertCallable(
    context: PlatformCallContext | ConnectionContext,
  ): void {
    if (context.signal.aborted) {
      throw new PlatformError("NETWORK_ERROR", "Platform call was cancelled", {
        retryable: true,
      });
    }
    if (context.deadline.getTime() <= this.now().getTime()) {
      throw new PlatformError(
        "NETWORK_ERROR",
        "Platform call deadline exceeded",
        {
          retryable: true,
        },
      );
    }
  }

  private connectedAccount(): ConnectedAccount {
    return {
      providerAccountId: "mock-account-1",
      displayName: "Social MAN Demo",
      username: "socialman-demo",
      accountType: "MOCK",
      grantedScopes: ["mock.all"],
      accessExpiresAt: new Date(this.now().getTime() + 3_600_000).toISOString(),
      refreshExpiresAt: new Date(
        this.now().getTime() + 86_400_000,
      ).toISOString(),
      raw: { mock: true },
    };
  }

  private requireIdempotencyKey(context: PlatformCallContext): string {
    if (
      context.idempotencyKey === undefined ||
      context.idempotencyKey.length === 0
    ) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "External mutations require an idempotency key",
      );
    }
    return context.idempotencyKey;
  }

  private deterministicProviderId(idempotencyKey: string): string {
    return createHash("sha256")
      .update(idempotencyKey)
      .digest("hex")
      .slice(0, 24);
  }

  private requirePost(platformPostId: string): PlatformPost {
    const post = this.postsById.get(platformPostId);
    if (post === undefined) {
      throw new PlatformError("PLATFORM_ERROR", "Mock post was not found", {
        providerCode: "MOCK_NOT_FOUND",
      });
    }
    return post;
  }

  private requireComment(platformCommentId: string): MutableMockComment {
    const comment = this.commentsById.get(platformCommentId);
    if (comment === undefined) {
      throw new PlatformError("PLATFORM_ERROR", "Mock comment was not found", {
        providerCode: "MOCK_NOT_FOUND",
      });
    }
    return comment;
  }

  private requireMutableComment(platformCommentId: string): MutableMockComment {
    const existing = this.commentsById.get(platformCommentId);
    if (existing !== undefined) {
      return existing;
    }
    if (!this.allowUnknownCommentMutations) {
      return this.requireComment(platformCommentId);
    }
    const mirrored: MutableMockComment = {
      platformCommentId,
      platformPostId: null,
      platformThreadId: `mock-thread-${platformCommentId}`,
      interactionType: "COMMENT",
      authorPlatformId: `mock-author-${platformCommentId}`,
      authorName: "Seeded Demo User",
      text: "Seeded database comment mirrored by the demo adapter.",
      publishedAt: this.now().toISOString(),
      updatedAt: null,
      parentPlatformCommentId: null,
      likeCount: 0,
      hidden: false,
      deleted: false,
      likedByAccount: false,
    };
    this.commentsById.set(platformCommentId, mirrored);
    return mirrored;
  }

  private publishResult(post: PlatformPost): PublishResult {
    return {
      status: "PUBLISHED",
      platformPostId: post.platformPostId,
      platformUrl: post.url,
      providerRequestId: `mock-request-${post.platformPostId}`,
      raw: post.raw,
    };
  }

  private commentMutation(
    platformCommentId: string,
    providerState: string,
    reversible: boolean,
  ): CommentMutationResult {
    return {
      platformCommentId,
      providerRequestId: `mock-request-${platformCommentId}`,
      providerState,
      reversible,
      raw: { mock: true },
    };
  }

  private toUnifiedComment(
    comment: MutableMockComment,
  ): UnifiedPlatformComment {
    return {
      platformCommentId: comment.platformCommentId,
      platformPostId: comment.platformPostId,
      platformThreadId: comment.platformThreadId,
      interactionType: comment.interactionType,
      authorPlatformId: comment.authorPlatformId,
      authorName: comment.authorName,
      text: comment.deleted ? "" : comment.text,
      publishedAt: comment.publishedAt,
      updatedAt: comment.updatedAt,
      parentPlatformCommentId: comment.parentPlatformCommentId,
      likeCount: comment.likeCount,
      providerState: comment.deleted
        ? "DELETED"
        : comment.hidden
          ? "HIDDEN"
          : "VISIBLE",
      raw: { mock: true, likedByAccount: comment.likedByAccount },
    };
  }

  private page<Item>(
    items: readonly Item[],
    requestedLimit: number,
    cursor: string | undefined,
  ): CursorPage<Item> {
    const limit = Math.max(1, Math.min(requestedLimit, 100));
    const parsedCursor = cursor === undefined ? 0 : Number.parseInt(cursor, 10);
    const offset = Number.isFinite(parsedCursor)
      ? Math.max(0, parsedCursor)
      : 0;
    const pageItems = items.slice(offset, offset + limit);
    const nextOffset = offset + pageItems.length;
    return {
      items: pageItems,
      nextCursor: nextOffset < items.length ? String(nextOffset) : null,
    };
  }
}
