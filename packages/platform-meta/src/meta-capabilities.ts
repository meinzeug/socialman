import {
  CAPABILITY_KEYS,
  evaluateCapability,
  type CapabilityDescriptor,
  unsupportedCapabilities,
  withCapabilities,
} from "@social-man/platform-core";

const VERIFIED_AT = "2026-08-18";
const FACEBOOK_SOURCE =
  "https://developers.facebook.com/docs/pages-api/getting-started";
const INSTAGRAM_SOURCE =
  "https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login";
const RATE_LIMIT_SOURCE =
  "https://developers.facebook.com/docs/graph-api/overview/rate-limiting";

function restricted(
  requiredScopes: readonly string[],
  sourceUrl: string,
  restrictions: readonly string[],
): CapabilityDescriptor {
  return {
    status: "RESTRICTED",
    requiredScopes,
    restrictions,
    source: { url: sourceUrl, verifiedAt: VERIFIED_AT },
  };
}

const pageReview = [
  "Advanced Access/App Review and sufficient Page tasks are required outside app roles.",
] as const;
const professionalReview = [
  "Only eligible Instagram professional accounts are supported; Advanced Access/App Review is required outside app roles.",
] as const;

export const FACEBOOK_OFFICIAL_CAPABILITIES = withCapabilities(
  unsupportedCapabilities(FACEBOOK_SOURCE, VERIFIED_AT),
  {
    ACCOUNT_READ: restricted(["pages_show_list"], FACEBOOK_SOURCE, pageReview),
    PUBLISH_TEXT: restricted(
      ["pages_manage_posts"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    PUBLISH_IMAGE: restricted(
      ["pages_manage_posts"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    PUBLISH_VIDEO: restricted(
      ["pages_manage_posts"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    PUBLISH_SHORT: restricted(
      ["pages_manage_posts"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    POSTS_READ: restricted(
      ["pages_read_engagement"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    COMMENTS_READ: restricted(
      ["pages_read_engagement"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    COMMENTS_REPLY: restricted(
      ["pages_manage_engagement"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    COMMENTS_DELETE: restricted(
      ["pages_manage_engagement"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    COMMENTS_HIDE: restricted(
      ["pages_manage_engagement"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    ANALYTICS_READ: restricted(["read_insights"], FACEBOOK_SOURCE, pageReview),
    WEBHOOKS: restricted(
      ["pages_manage_metadata"],
      FACEBOOK_SOURCE,
      pageReview,
    ),
    RATE_LIMIT_STATUS: restricted([], RATE_LIMIT_SOURCE, [
      "Dynamic usage headers can be absent and report percentage pressure rather than a fixed request quota.",
    ]),
  },
);

export const INSTAGRAM_OFFICIAL_CAPABILITIES = withCapabilities(
  unsupportedCapabilities(INSTAGRAM_SOURCE, VERIFIED_AT),
  {
    ACCOUNT_READ: restricted(
      ["instagram_basic"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    PUBLISH_IMAGE: restricted(
      ["instagram_content_publish"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    PUBLISH_VIDEO: restricted(
      ["instagram_content_publish"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    PUBLISH_SHORT: restricted(
      ["instagram_content_publish"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    PUBLISH_STORY: restricted(
      ["instagram_content_publish"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    POSTS_READ: restricted(
      ["instagram_basic"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    COMMENTS_READ: restricted(
      ["instagram_manage_comments"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    COMMENTS_REPLY: restricted(
      ["instagram_manage_comments"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    COMMENTS_DELETE: restricted(
      ["instagram_manage_comments"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    COMMENTS_HIDE: restricted(
      ["instagram_manage_comments"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    ANALYTICS_READ: restricted(
      ["instagram_manage_insights"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    WEBHOOKS: restricted(
      ["instagram_manage_comments"],
      INSTAGRAM_SOURCE,
      professionalReview,
    ),
    RATE_LIMIT_STATUS: restricted([], RATE_LIMIT_SOURCE, [
      "Dynamic usage headers can be absent and report percentage pressure rather than a fixed request quota.",
    ]),
  },
);

export const FACEBOOK_CAPABILITIES = withCapabilities(
  unsupportedCapabilities(FACEBOOK_SOURCE, VERIFIED_AT),
  {
    ACCOUNT_READ: FACEBOOK_OFFICIAL_CAPABILITIES.ACCOUNT_READ,
    PUBLISH_TEXT: FACEBOOK_OFFICIAL_CAPABILITIES.PUBLISH_TEXT,
    PUBLISH_IMAGE: FACEBOOK_OFFICIAL_CAPABILITIES.PUBLISH_IMAGE,
    PUBLISH_VIDEO: FACEBOOK_OFFICIAL_CAPABILITIES.PUBLISH_VIDEO,
    PUBLISH_SHORT: FACEBOOK_OFFICIAL_CAPABILITIES.PUBLISH_SHORT,
    COMMENTS_READ: FACEBOOK_OFFICIAL_CAPABILITIES.COMMENTS_READ,
    COMMENTS_REPLY: FACEBOOK_OFFICIAL_CAPABILITIES.COMMENTS_REPLY,
    COMMENTS_DELETE: FACEBOOK_OFFICIAL_CAPABILITIES.COMMENTS_DELETE,
    COMMENTS_HIDE: FACEBOOK_OFFICIAL_CAPABILITIES.COMMENTS_HIDE,
    WEBHOOKS: FACEBOOK_OFFICIAL_CAPABILITIES.WEBHOOKS,
    RATE_LIMIT_STATUS: FACEBOOK_OFFICIAL_CAPABILITIES.RATE_LIMIT_STATUS,
  },
);

export const INSTAGRAM_CAPABILITIES = withCapabilities(
  unsupportedCapabilities(INSTAGRAM_SOURCE, VERIFIED_AT),
  {
    ACCOUNT_READ: INSTAGRAM_OFFICIAL_CAPABILITIES.ACCOUNT_READ,
    PUBLISH_IMAGE: INSTAGRAM_OFFICIAL_CAPABILITIES.PUBLISH_IMAGE,
    PUBLISH_VIDEO: INSTAGRAM_OFFICIAL_CAPABILITIES.PUBLISH_VIDEO,
    PUBLISH_SHORT: INSTAGRAM_OFFICIAL_CAPABILITIES.PUBLISH_SHORT,
    PUBLISH_STORY: INSTAGRAM_OFFICIAL_CAPABILITIES.PUBLISH_STORY,
    COMMENTS_READ: INSTAGRAM_OFFICIAL_CAPABILITIES.COMMENTS_READ,
    COMMENTS_REPLY: INSTAGRAM_OFFICIAL_CAPABILITIES.COMMENTS_REPLY,
    COMMENTS_DELETE: INSTAGRAM_OFFICIAL_CAPABILITIES.COMMENTS_DELETE,
    COMMENTS_HIDE: INSTAGRAM_OFFICIAL_CAPABILITIES.COMMENTS_HIDE,
    ANALYTICS_READ: INSTAGRAM_OFFICIAL_CAPABILITIES.ANALYTICS_READ,
    WEBHOOKS: INSTAGRAM_OFFICIAL_CAPABILITIES.WEBHOOKS,
    RATE_LIMIT_STATUS: INSTAGRAM_OFFICIAL_CAPABILITIES.RATE_LIMIT_STATUS,
  },
);

export function metaCapabilitiesForScopes(
  platform: "facebook" | "instagram",
  grantedScopes: readonly string[],
  pageTasks: readonly string[] = [],
) {
  const capabilities =
    platform === "facebook" ? FACEBOOK_CAPABILITIES : INSTAGRAM_CAPABILITIES;
  const granted = new Set(grantedScopes);
  const tasks = new Set(pageTasks);
  return CAPABILITY_KEYS.map((key) => {
    const effective = evaluateCapability(capabilities[key], granted);
    const requiredTask = facebookTaskForCapability(platform, key);
    const taskAvailable =
      requiredTask === null ||
      requiredTask.some((task) => tasks.has(task)) ||
      tasks.has("MANAGE") ||
      tasks.has("PROFILE_PLUS_FULL_CONTROL") ||
      tasks.has("PROFILE_PLUS_MANAGE");
    return {
      key,
      status: effective.status,
      available: effective.available && taskAvailable,
      requiredScopes: effective.requiredScopes,
      missingScopes: effective.missingScopes,
      restrictions: effective.restrictions,
      reason:
        effective.available && !taskAvailable
          ? `The connected Page is missing a required ${requiredTask.join("/")} task.`
          : effective.reason,
      sourceUrl: effective.source.url,
      sourceVerifiedAt: effective.source.verifiedAt,
    };
  });
}

function facebookTaskForCapability(
  platform: "facebook" | "instagram",
  key: (typeof CAPABILITY_KEYS)[number],
): readonly string[] | null {
  if (platform !== "facebook") return null;
  if (
    key === "PUBLISH_TEXT" ||
    key === "PUBLISH_IMAGE" ||
    key === "PUBLISH_VIDEO" ||
    key === "PUBLISH_SHORT"
  ) {
    return ["CREATE_CONTENT", "PROFILE_PLUS_CREATE_CONTENT"];
  }
  if (
    key === "COMMENTS_REPLY" ||
    key === "COMMENTS_DELETE" ||
    key === "COMMENTS_HIDE"
  ) {
    return ["MODERATE", "PROFILE_PLUS_MODERATE"];
  }
  if (key === "ANALYTICS_READ") {
    return ["ANALYZE", "PROFILE_PLUS_ANALYZE"];
  }
  return null;
}
