import { CAPABILITY_KEYS, type CapabilityKey } from "./capabilities.js";
import type { PlatformAdapter } from "./adapter.js";

const operationGroupByCapability: Readonly<
  Partial<Record<CapabilityKey, keyof PlatformAdapter>>
> = {
  ACCOUNT_READ: "connections",
  TOKEN_REFRESH: "connections",
  PUBLISH_TEXT: "publishing",
  PUBLISH_IMAGE: "publishing",
  PUBLISH_VIDEO: "publishing",
  PUBLISH_SHORT: "publishing",
  PUBLISH_STORY: "publishing",
  POSTS_READ: "posts",
  COMMENTS_READ: "comments",
  COMMENTS_REPLY: "comments",
  COMMENTS_DELETE: "comments",
  COMMENTS_HIDE: "comments",
  COMMENT_LIKE_WRITE: "comments",
  ANALYTICS_READ: "analytics",
  NOTIFICATIONS_READ: "notifications",
  WEBHOOKS: "webhooks",
  RATE_LIMIT_STATUS: "rateLimits",
};

export interface ContractViolation {
  readonly capability: CapabilityKey | null;
  readonly message: string;
}

export function inspectAdapterContract(
  adapter: PlatformAdapter,
): readonly ContractViolation[] {
  const violations: ContractViolation[] = [];

  if (adapter.metadata.displayName.trim().length === 0) {
    violations.push({
      capability: null,
      message: "displayName must not be empty",
    });
  }

  for (const capability of CAPABILITY_KEYS) {
    const descriptor = (
      adapter.capabilities as Partial<
        Record<CapabilityKey, (typeof adapter.capabilities)[CapabilityKey]>
      >
    )[capability];
    if (descriptor === undefined) {
      violations.push({
        capability,
        message: "capability descriptor is missing",
      });
      continue;
    }

    const operationGroup = operationGroupByCapability[capability];
    const potentiallyAvailable =
      descriptor.status === "SUPPORTED" || descriptor.status === "RESTRICTED";
    if (
      potentiallyAvailable &&
      operationGroup !== undefined &&
      adapter[operationGroup] === undefined
    ) {
      violations.push({
        capability,
        message: `reported ${descriptor.status} without ${operationGroup} operations`,
      });
    }
  }

  return violations;
}
