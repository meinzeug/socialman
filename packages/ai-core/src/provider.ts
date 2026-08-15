import type { z } from "zod";

export type AIMessageRole = "SYSTEM" | "USER" | "ASSISTANT";

export interface AIMessage {
  readonly role: AIMessageRole;
  readonly content: string;
}

export interface AIProviderMetadata {
  readonly providerId: string;
  readonly displayName: string;
  readonly adapterVersion: string;
  readonly supportsNativeStructuredOutput: boolean;
}

export interface AICallContext {
  readonly workspaceId: string;
  readonly requestId: string;
  readonly correlationId: string;
  readonly taskType: string;
  readonly deadline: Date;
  readonly signal: AbortSignal;
}

export interface StructuredGenerationRequest<Output> {
  readonly model: string;
  readonly messages: readonly AIMessage[];
  readonly outputSchema: z.ZodType<Output>;
  readonly outputSchemaName: string;
  readonly promptVersion: string;
  readonly temperature: number;
  readonly maxOutputTokens: number;
}

export interface AIUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly totalTokens: number | null;
}

export interface StructuredGenerationResult<Output> {
  readonly output: Output;
  readonly providerId: string;
  readonly model: string;
  readonly providerRequestId: string | null;
  readonly finishReason: string | null;
  readonly usage: AIUsage;
  readonly durationMs: number;
}

export interface AIProvider {
  readonly metadata: AIProviderMetadata;
  generateStructured<Output>(
    context: AICallContext,
    request: StructuredGenerationRequest<Output>,
  ): Promise<StructuredGenerationResult<Output>>;
}

export function validateProviderOutput<Output>(
  schema: z.ZodType<Output>,
  untrustedOutput: unknown,
): Output {
  return schema.parse(untrustedOutput);
}
