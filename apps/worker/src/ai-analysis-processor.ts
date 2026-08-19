import {
  commentAnalysisSchema,
  createCommentAnalysisMessages,
  type AIProvider,
  type AIProviderType,
  type CommentAnalysis,
  type StructuredGenerationResult,
} from "@social-man/ai-core";
import { decideRetry } from "@social-man/queue";
import { DomainError, type ErrorCategory } from "@social-man/shared";
import type { TokenEnvelope } from "@social-man/oauth-core";

export interface AIAnalysisLease {
  readonly id: string;
  readonly workspaceId: string;
  readonly commentId: string;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly providerConfigId: string;
  readonly providerType: AIProviderType;
  readonly providerEndpoint: string | null;
  readonly credentialEnvelope: TokenEnvelope | null;
  readonly model: string;
  readonly promptVersion: string;
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly monthlyBudgetMicros: string | null;
  readonly inputPriceMicrosPerMillion: string | null;
  readonly outputPriceMicrosPerMillion: string | null;
  readonly pricingCurrency: string | null;
  readonly pricingVersion: string | null;
  readonly platform: string;
  readonly authorName: string;
  readonly commentText: string;
  readonly brandLanguage: string;
  readonly brandTone: string;
  readonly brandRules: readonly string[];
  readonly brandSystemPrompt: string | null;
  readonly brandResponseExamples: readonly string[];
}

export interface AIAnalysisFailure {
  readonly status: "QUEUED" | "INVALID_OUTPUT" | "FAILED";
  readonly category: ErrorCategory;
  readonly safeMessage: string;
  readonly nextAttemptAt: Date | null;
}

export interface AIAnalysisRepository {
  claimDueAnalyses(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly AIAnalysisLease[]>;
  reserveBudget(
    lease: AIAnalysisLease,
    inputTokenUpperBound: number,
  ): Promise<void>;
  completeAnalysis(
    lease: AIAnalysisLease,
    result: StructuredGenerationResult<CommentAnalysis>,
  ): Promise<boolean>;
  failAnalysis(
    lease: AIAnalysisLease,
    failure: AIAnalysisFailure,
  ): Promise<boolean>;
}

export interface AIAnalysisCycleResult {
  readonly claimed: number;
  readonly completed: number;
  readonly retried: number;
  readonly invalid: number;
  readonly failed: number;
  readonly staleCompletions: number;
}

export interface AIAnalysisProcessorOptions {
  readonly repository: AIAnalysisRepository;
  readonly providers: ReadonlyMap<string, AIProvider>;
  readonly workerId: string;
  readonly batchSize: number;
  readonly staleAfterMs: number;
  readonly now?: () => Date;
  readonly random?: () => number;
  readonly resolveProvider?: (
    lease: AIAnalysisLease,
  ) => Promise<AIProvider | undefined>;
}

function providerFailure(error: unknown): {
  readonly category: ErrorCategory;
  readonly retryable: boolean;
  readonly invalidOutput: boolean;
  readonly retryAfter?: Date;
} {
  if (error instanceof DomainError) {
    return {
      category: error.category,
      retryable: error.retryable,
      invalidOutput: error.category === "VALIDATION_ERROR",
      ...(error.retryAfter === undefined
        ? {}
        : { retryAfter: error.retryAfter }),
    };
  }
  if (error instanceof Error && error.name === "ZodError") {
    return {
      category: "VALIDATION_ERROR",
      retryable: false,
      invalidOutput: true,
    };
  }
  return {
    category: "UNKNOWN_ERROR",
    retryable: false,
    invalidOutput: false,
  };
}

function abortRequested(signal: AbortSignal): boolean {
  return signal.aborted;
}

export class AIAnalysisProcessor {
  private readonly now: () => Date;
  private readonly random: () => number;

  public constructor(private readonly options: AIAnalysisProcessorOptions) {
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
  }

  public async processDue(signal: AbortSignal): Promise<AIAnalysisCycleResult> {
    if (signal.aborted) {
      return {
        claimed: 0,
        completed: 0,
        retried: 0,
        invalid: 0,
        failed: 0,
        staleCompletions: 0,
      };
    }
    const leases = await this.options.repository.claimDueAnalyses(
      this.options.workerId,
      this.options.batchSize,
      this.options.staleAfterMs,
    );
    const totals = {
      claimed: leases.length,
      completed: 0,
      retried: 0,
      invalid: 0,
      failed: 0,
      staleCompletions: 0,
    };
    for (const lease of leases) {
      if (abortRequested(signal)) {
        break;
      }
      const outcome = await this.processLease(lease, signal);
      if (!outcome.applied) {
        totals.staleCompletions += 1;
      } else {
        totals[outcome.outcome] += 1;
      }
    }
    return totals;
  }

  private async processLease(
    lease: AIAnalysisLease,
    parentSignal: AbortSignal,
  ): Promise<{
    readonly applied: boolean;
    readonly outcome: "completed" | "retried" | "invalid" | "failed";
  }> {
    let provider: AIProvider | undefined;
    try {
      provider =
        this.options.resolveProvider === undefined
          ? this.options.providers.get(lease.providerType)
          : await this.options.resolveProvider(lease);
    } catch (error) {
      const failure = providerFailure(error);
      const applied = await this.options.repository.failAnalysis(lease, {
        status: "FAILED",
        category: failure.category,
        safeMessage: "Configured AI provider could not be initialized",
        nextAttemptAt: null,
      });
      return { applied, outcome: "failed" };
    }
    if (provider === undefined) {
      const applied = await this.options.repository.failAnalysis(lease, {
        status: "FAILED",
        category: "VALIDATION_ERROR",
        safeMessage: "Configured AI provider is unavailable in this worker",
        nextAttemptAt: null,
      });
      return { applied, outcome: "failed" };
    }
    const timeoutMs = Math.max(250, Math.min(lease.timeoutMs, 120_000));
    const messages = createCommentAnalysisMessages({
      commentId: lease.commentId,
      platform: lease.platform,
      authorName: lease.authorName,
      untrustedCommentText: lease.commentText,
      brandLanguage: lease.brandLanguage,
      brandTone: lease.brandTone,
      brandRules: lease.brandRules,
      brandSystemPrompt: lease.brandSystemPrompt,
      brandResponseExamples: lease.brandResponseExamples,
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const abortFromParent = (): void => controller.abort();
    parentSignal.addEventListener("abort", abortFromParent, { once: true });
    try {
      const inputTokenUpperBound =
        messages.reduce(
          (total, message) =>
            total + Buffer.byteLength(message.content, "utf8"),
          0,
        ) + 256;
      await this.options.repository.reserveBudget(lease, inputTokenUpperBound);
      const result = await provider.generateStructured(
        {
          workspaceId: lease.workspaceId,
          requestId: `ai-analysis:${lease.id}:${String(lease.attemptNumber)}`,
          correlationId: lease.id,
          taskType: "COMMENT_ANALYSIS",
          deadline: new Date(this.now().getTime() + timeoutMs),
          signal: controller.signal,
        },
        {
          model: lease.model,
          messages,
          outputSchema: commentAnalysisSchema,
          outputSchemaName: "comment_analysis",
          promptVersion: lease.promptVersion,
          temperature: lease.temperature,
          maxOutputTokens: lease.maxOutputTokens,
        },
      );
      const applied = await this.options.repository.completeAnalysis(
        lease,
        result,
      );
      return { applied, outcome: "completed" };
    } catch (error) {
      const failure = providerFailure(error);
      if (failure.invalidOutput) {
        const applied = await this.options.repository.failAnalysis(lease, {
          status: "INVALID_OUTPUT",
          category: failure.category,
          safeMessage:
            "AI provider returned output that failed schema validation",
          nextAttemptAt: null,
        });
        return { applied, outcome: "invalid" };
      }
      const decision = decideRetry({
        category: failure.category,
        retryable: failure.retryable,
        attempt: lease.attemptNumber,
        maxAttempts: lease.maxAttempts,
        now: this.now(),
        ...(failure.retryAfter === undefined
          ? {}
          : { retryAfter: failure.retryAfter }),
        baseDelayMs: 1_000,
        maxDelayMs: 60_000,
        random: this.random,
      });
      const retry = decision.action === "RETRY_AT";
      const applied = await this.options.repository.failAnalysis(lease, {
        status: retry ? "QUEUED" : "FAILED",
        category: failure.category,
        safeMessage: retry
          ? "AI provider request will be retried"
          : "AI provider request failed",
        nextAttemptAt: retry ? decision.retryAt : null,
      });
      return { applied, outcome: retry ? "retried" : "failed" };
    } finally {
      clearTimeout(timeout);
      parentSignal.removeEventListener("abort", abortFromParent);
    }
  }
}
