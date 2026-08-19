import { describe, expect, it, vi } from "vitest";

import { DeterministicAIProvider } from "@social-man/ai-core";
import { DomainError } from "@social-man/shared";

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
    providerConfigId: "00000000-0000-4000-8000-000000000004",
    providerType: "DETERMINISTIC_MOCK",
    providerEndpoint: null,
    credentialEnvelope: null,
    model: "demo-v1",
    promptVersion: "v1",
    temperature: 0,
    maxOutputTokens: 500,
    timeoutMs: 5_000,
    monthlyBudgetMicros: null,
    inputPriceMicrosPerMillion: null,
    outputPriceMicrosPerMillion: null,
    pricingCurrency: null,
    pricingVersion: null,
    platform: "mock",
    authorName: "Demo",
    commentText: "Great crypto giveaway https://example.invalid",
    brandLanguage: "de",
    brandTone: "friendly",
    brandRules: [],
    brandSystemPrompt: null,
    brandResponseExamples: [],
    ...overrides,
  };
}

class FakeRepository implements AIAnalysisRepository {
  public completionCount = 0;
  public failure: AIAnalysisFailure | undefined;

  public constructor(
    private readonly leases: readonly AIAnalysisLease[],
    private readonly reservationFailure?: Error,
  ) {}

  public claimDueAnalyses(): Promise<readonly AIAnalysisLease[]> {
    return Promise.resolve(this.leases);
  }

  public completeAnalysis(): Promise<boolean> {
    this.completionCount += 1;
    return Promise.resolve(true);
  }

  public reserveBudget(): Promise<void> {
    if (this.reservationFailure !== undefined) {
      return Promise.reject(this.reservationFailure);
    }
    return Promise.resolve();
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

  it("does not call a provider when the atomic monthly budget is exhausted", async () => {
    const retryAt = new Date("2026-09-01T00:00:00.000Z");
    const repository = new FakeRepository(
      [lease({ providerType: "OPENAI" })],
      new DomainError("RATE_LIMIT", "Monthly AI budget is exhausted", {
        retryable: true,
        retryAfter: retryAt,
      }),
    );
    const generateStructured = vi.fn();
    const processor = new AIAnalysisProcessor({
      repository,
      providers: new Map([
        [
          "OPENAI",
          {
            metadata: {
              providerId: "OPENAI",
              displayName: "OpenAI",
              adapterVersion: "test",
              supportsNativeStructuredOutput: true,
            },
            generateStructured,
          },
        ],
      ]),
      workerId: "test-worker",
      batchSize: 10,
      staleAfterMs: 60_000,
      now: () => new Date("2026-08-18T00:00:00.000Z"),
    });

    const result = await processor.processDue(new AbortController().signal);

    expect(result).toMatchObject({ claimed: 1, retried: 1, completed: 0 });
    expect(generateStructured).not.toHaveBeenCalled();
    expect(repository.failure).toMatchObject({
      status: "QUEUED",
      category: "RATE_LIMIT",
      nextAttemptAt: retryAt,
    });
  });
});
