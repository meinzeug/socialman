import { z } from "zod";

export const CAPABILITY_KEYS = [
  "ACCOUNT_READ",
  "TOKEN_REFRESH",
  "PUBLISH_TEXT",
  "PUBLISH_IMAGE",
  "PUBLISH_VIDEO",
  "PUBLISH_SHORT",
  "PUBLISH_STORY",
  "PLATFORM_SCHEDULING",
  "POSTS_READ",
  "COMMENTS_READ",
  "COMMENTS_REPLY",
  "COMMENTS_DELETE",
  "COMMENTS_HIDE",
  "COMMENT_LIKES_READ",
  "COMMENT_LIKE_WRITE",
  "USER_BLOCK",
  "ANALYTICS_READ",
  "NOTIFICATIONS_READ",
  "WEBHOOKS",
  "RATE_LIMIT_STATUS",
] as const;

export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

export const CAPABILITY_STATUSES = [
  "SUPPORTED",
  "RESTRICTED",
  "UNSUPPORTED",
  "UNKNOWN",
] as const;

export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number];

export const capabilityDescriptorSchema = z
  .object({
    status: z.enum(CAPABILITY_STATUSES),
    requiredScopes: z.array(z.string().min(1)).readonly(),
    restrictions: z.array(z.string().min(1)).readonly(),
    source: z
      .object({
        url: z.url(),
        verifiedAt: z.iso.date(),
      })
      .strict(),
  })
  .strict();

export type CapabilityDescriptor = z.output<typeof capabilityDescriptorSchema>;

export type CapabilitySet = Readonly<
  Record<CapabilityKey, CapabilityDescriptor>
>;

export interface EffectiveCapability extends CapabilityDescriptor {
  readonly available: boolean;
  readonly missingScopes: readonly string[];
  readonly reason: string | null;
}

export function unsupportedCapabilities(
  sourceUrl: string,
  verifiedAt: string,
): CapabilitySet {
  const capabilities: Partial<Record<CapabilityKey, CapabilityDescriptor>> = {};

  for (const key of CAPABILITY_KEYS) {
    capabilities[key] = {
      status: "UNSUPPORTED",
      requiredScopes: [],
      restrictions: ["The adapter does not support this operation."],
      source: { url: sourceUrl, verifiedAt },
    };
  }

  return capabilities as CapabilitySet;
}

export function withCapabilities(
  baseline: CapabilitySet,
  overrides: Readonly<Partial<Record<CapabilityKey, CapabilityDescriptor>>>,
): CapabilitySet {
  return Object.freeze({ ...baseline, ...overrides });
}

export function evaluateCapability(
  descriptor: CapabilityDescriptor,
  grantedScopes: ReadonlySet<string>,
): EffectiveCapability {
  const missingScopes = descriptor.requiredScopes.filter(
    (scope) => !grantedScopes.has(scope),
  );
  const statusAllowsUse =
    descriptor.status === "SUPPORTED" || descriptor.status === "RESTRICTED";
  const available = statusAllowsUse && missingScopes.length === 0;

  let reason: string | null = null;
  if (descriptor.status === "UNSUPPORTED") {
    reason =
      descriptor.restrictions[0] ?? "Unsupported by the platform adapter.";
  } else if (descriptor.status === "UNKNOWN") {
    reason = "Capability could not be verified.";
  } else if (missingScopes.length > 0) {
    reason = `Missing OAuth scopes: ${missingScopes.join(", ")}`;
  } else if (descriptor.status === "RESTRICTED") {
    reason = descriptor.restrictions[0] ?? "Additional restrictions apply.";
  }

  return { ...descriptor, available, missingScopes, reason };
}
