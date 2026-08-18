import { randomUUID } from "node:crypto";

import type {
  AICallContext,
  AIProvider,
  StructuredGenerationRequest,
  StructuredGenerationResult,
} from "./provider.js";
import { validateProviderOutput } from "./provider.js";

interface UntrustedCommentEnvelope {
  readonly commentText: string;
  readonly responseContext?: {
    readonly language?: string;
    readonly tone?: string;
  };
}

const spamTerms = [
  "crypto",
  "giveaway",
  "whatsapp",
  "telegram",
  "bit.ly",
  "tinyurl",
] as const;
const toxicTerms = [
  "idiot",
  "dumm",
  "hass",
  "stirb",
  "volltrottel",
  "arschloch",
] as const;
const positiveTerms = ["danke", "großartig", "super", "toll", "liebe"] as const;

function extractEnvelope(
  messages: StructuredGenerationRequest<unknown>["messages"],
): UntrustedCommentEnvelope {
  const userMessage = [...messages]
    .reverse()
    .find((message) => message.role === "USER");
  if (userMessage === undefined) {
    return { commentText: "" };
  }
  const firstBrace = userMessage.content.indexOf("{");
  if (firstBrace < 0) {
    return { commentText: userMessage.content };
  }
  try {
    const parsed: unknown = JSON.parse(userMessage.content.slice(firstBrace));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "commentText" in parsed &&
      typeof parsed.commentText === "string"
    ) {
      return parsed as UntrustedCommentEnvelope;
    }
  } catch {
    // The deterministic provider treats malformed content as plain untrusted text.
  }
  return { commentText: userMessage.content };
}

function containsAny(text: string, terms: readonly string[]): boolean {
  return terms.some((term) => text.includes(term));
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export class DeterministicAIProvider implements AIProvider {
  public readonly metadata = {
    providerId: "DETERMINISTIC_MOCK",
    displayName: "Deterministic Demo AI",
    adapterVersion: "1.0.0",
    supportsNativeStructuredOutput: true,
  } as const;

  public generateStructured<Output>(
    context: AICallContext,
    request: StructuredGenerationRequest<Output>,
  ): Promise<StructuredGenerationResult<Output>> {
    if (context.signal.aborted || context.deadline.getTime() <= Date.now()) {
      throw new Error("AI request was cancelled or exceeded its deadline");
    }
    const startedAt = performance.now();
    const envelope = extractEnvelope(request.messages);
    const text = envelope.commentText.trim();
    const normalized = text.toLocaleLowerCase("de-DE");
    const spam =
      containsAny(normalized, spamTerms) || /https?:\/\//u.test(normalized);
    const toxic = containsAny(normalized, toxicTerms);
    const question = text.includes("?");
    const positive = containsAny(normalized, positiveTerms);
    const classifications = spam
      ? ["SPAM", "ADVERTISING"]
      : toxic
        ? ["INSULT", "NEGATIVE"]
        : question
          ? ["QUESTION"]
          : positive
            ? ["POSITIVE"]
            : ["NORMAL"];
    const needsReview = spam || toxic;
    const suggestedReply = question
      ? envelope.responseContext?.language === "en"
        ? "Thanks for your question. We will verify the details and get back to you shortly."
        : "Danke für deine Frage. Wir prüfen die Details und melden uns zeitnah."
      : positive
        ? "Vielen Dank für dein positives Feedback!"
        : null;
    const candidate: unknown = {
      classifications,
      sentiment: toxic ? "NEGATIVE" : positive ? "POSITIVE" : "NEUTRAL",
      toxicity: toxic ? 0.96 : 0.03,
      spamProbability: spam ? 0.99 : 0.02,
      confidence: spam || toxic ? 0.99 : 0.9,
      needsReview,
      recommendedAction: spam
        ? "HIDE"
        : toxic
          ? "REVIEW"
          : question
            ? "REPLY"
            : "IGNORE",
      reason: spam
        ? "Deterministic demo rule detected a promotional URL or spam term."
        : toxic
          ? "Deterministic demo rule detected insulting or threatening language."
          : question
            ? "The comment contains a question."
            : positive
              ? "The comment contains positive language."
              : "No deterministic risk indicator was detected.",
      suggestedReply,
    };
    const output = validateProviderOutput(request.outputSchema, candidate);
    const inputText = request.messages
      .map((message) => message.content)
      .join("\n");
    const outputText = JSON.stringify(output);
    const inputTokens = estimateTokens(inputText);
    const outputTokens = estimateTokens(outputText);
    return Promise.resolve({
      output,
      providerId: this.metadata.providerId,
      model: request.model,
      providerRequestId: `deterministic:${randomUUID()}`,
      finishReason: "stop",
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      },
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    });
  }
}
