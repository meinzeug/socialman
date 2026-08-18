import { describe, expect, it, vi } from "vitest";

import {
  AutomationProcessor,
  type AutomationCandidate,
} from "./automation-processor.js";

const candidate: AutomationCandidate = {
  workspaceId: "workspace-1",
  ruleId: "rule-1",
  ruleName: "High confidence spam",
  aiAnalysisId: "analysis-1",
  commentId: "comment-1",
  socialAccountId: "account-1",
  action: "HIDE",
  conditionTree: {
    type: "PREDICATE",
    field: "SPAM_PROBABILITY",
    operator: "GREATER_THAN",
    value: 0.98,
  },
  minimumConfidence: 0.95,
  automaticAllowed: true,
  capabilityAvailable: true,
  confidence: 0.99,
  provider: "DETERMINISTIC_MOCK",
  model: "demo-v1",
  input: {
    text: "spam",
    authorPlatformId: "author-1",
    toxicity: 0.1,
    spamProbability: 0.995,
    sentiment: "negative",
    classifications: ["SPAM"],
  },
};

function processor(
  input: AutomationCandidate,
  automaticModerationEnabled: boolean,
) {
  const repository = {
    listCandidates: vi.fn().mockResolvedValue([input]),
    recordDecision: vi.fn().mockResolvedValue(true),
  };
  return {
    repository,
    processor: new AutomationProcessor({
      repository,
      batchSize: 10,
      automaticModerationEnabled,
    }),
  };
}

describe("AutomationProcessor", () => {
  it("creates a human-review proposal while global automod is disabled", async () => {
    const setup = processor(candidate, false);
    const result = await setup.processor.processDue(
      new AbortController().signal,
    );

    expect(result).toEqual({
      evaluated: 1,
      matched: 1,
      actionsCreated: 1,
      invalid: 0,
    });
    expect(setup.repository.recordDecision).toHaveBeenCalledWith(
      candidate,
      expect.objectContaining({ outcome: "PROPOSED", matched: true }),
    );
  });

  it("approves platform execution only when both safety gates allow it", async () => {
    const setup = processor(candidate, true);
    await setup.processor.processDue(new AbortController().signal);

    expect(setup.repository.recordDecision).toHaveBeenCalledWith(
      candidate,
      expect.objectContaining({ outcome: "AUTOMATIC_PLATFORM" }),
    );
  });

  it("records unsupported actions without creating an impossible platform request", async () => {
    const setup = processor({ ...candidate, capabilityAvailable: false }, true);
    const result = await setup.processor.processDue(
      new AbortController().signal,
    );

    expect(result.actionsCreated).toBe(0);
    expect(setup.repository.recordDecision).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ outcome: "UNSUPPORTED_REVIEW" }),
    );
  });
});
