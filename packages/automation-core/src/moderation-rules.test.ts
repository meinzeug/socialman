import { describe, expect, it } from "vitest";

import {
  evaluateModerationCondition,
  parseModerationCondition,
} from "./moderation-rules.js";

const input = {
  text: "Besuche https://spam.invalid und werde reich",
  authorPlatformId: "author-1",
  toxicity: 0.12,
  spamProbability: 0.99,
  sentiment: "negative",
  classifications: ["SPAM", "WERBUNG"],
} as const;

describe("moderation rule engine", () => {
  it("combines deterministic URL, score, and classification predicates", () => {
    const condition = parseModerationCondition({
      type: "ALL",
      conditions: [
        {
          type: "PREDICATE",
          field: "HAS_URL",
          operator: "EQUALS",
          value: true,
        },
        {
          type: "PREDICATE",
          field: "SPAM_PROBABILITY",
          operator: "GREATER_THAN",
          value: 0.98,
        },
        {
          type: "PREDICATE",
          field: "CLASSIFICATION",
          operator: "INCLUDES",
          value: "spam",
        },
      ],
    });

    expect(evaluateModerationCondition(condition, input)).toBe(true);
  });

  it("uses case-insensitive text comparisons without executing regular expressions", () => {
    const condition = parseModerationCondition({
      type: "PREDICATE",
      field: "TEXT",
      operator: "CONTAINS",
      value: "WERDE REICH",
    });

    expect(evaluateModerationCondition(condition, input)).toBe(true);
  });

  it("rejects oversized recursive condition trees", () => {
    let condition: unknown = {
      type: "PREDICATE",
      field: "HAS_URL",
      operator: "EQUALS",
      value: true,
    };
    for (let index = 0; index < 7; index += 1) {
      condition = { type: "NOT", condition };
    }
    expect(() => parseModerationCondition(condition)).toThrow(
      "complexity limit",
    );
  });
});
