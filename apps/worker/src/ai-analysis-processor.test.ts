import { describe, expect, it } from "vitest";

import { DeterministicAIProvider } from "@social-man/ai-core";

import {
  AIAnalysisProcessor,
  type AIAnalysisFailure,
  type AIAnalysisLease,
  type AIAnalysisRepository,
} from "./ai-analysis-processor.js";

function lease(overrides: Partial<AIAnalysisLease> = {}): AIAnalysisLease {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    workspaceId: "00000000-0000-4000-8000-000000000002",
    commentId: "00000000-0000-4000-8000-000000000003",
    stateVersion: 2,
    attemptNumber: 1,
    maxAttempts: 5,
    providerType: "DETERMINISTIC_MOCK",
    model: "demo-v1",
    promptVersion: "v1",
    temperature: 0,
    maxOutputTokens: 500,
    timeoutMs: 5_000,
    platform: "mock",
    authorName: "Demo",
    commentText: "Great crypto giveaway https://example.invalid",
    brandLanguage: "de",
    brandTone: "friendly",
    brandRules: [],
    ...overrides,
  };
}

class FakeRepository implements AIAnalysisRepository {
  public completionCount = 0;
  public failure: AIAnalysisFailure | undefined;

  public constructor(private readonly leases: readonly AIAnalysisLease[]) {}

  public claimDueAnalyses(): Promise<readonly AIAnalysisLease[]> {
    return Promise.resolve(this.leases);
  }

  public completeAnalysis(): Promise<boolean> {
    this.completionCount += 1;
    return Promise.resolve(true);
  }

  public failAnalysis(
    _lease: AIAnalysisLease,
    failure: AIAnalysisFailure,
  ): Promise<boolean> {
    this.failure = failure;
    return Promise.resolve(true);
  }
}

describe("AIAnalysisProcessor", () => {
  it("persists a deterministic schema-valid analysis", async () => {
    const repository = new FakeRepository([lease()]);
    const processor = new AIAnalysisProcessor({
      repository,
      providers: new Map([
        ["DETERMINISTIC_MOCK", new DeterministicAIProvider()],
      ]),
      workerId: "test-worker",
      batchSize: 10,
      staleAfterMs: 60_000,
    });

    const result = await processor.processDue(new AbortController().signal);

    expect(result).toMatchObject({ claimed: 1, completed: 1, failed: 0 });
    expect(repository.completionCount).toBe(1);
  });

  it("fails closed when the configured provider is unavailable", async () => {
    const repository = new FakeRepository([lease({ providerType: "OPENAI" })]);
    const processor = new AIAnalysisProcessor({
      repository,
      providers: new Map(),
      workerId: "test-worker",
      batchSize: 10,
      staleAfterMs: 60_000,
    });

    const result = await processor.processDue(new AbortController().signal);

    expect(result.failed).toBe(1);
    expect(repository.failure).toMatchObject({
      status: "FAILED",
      category: "VALIDATION_ERROR",
    });
  });
});
