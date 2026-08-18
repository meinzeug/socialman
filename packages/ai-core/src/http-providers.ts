import { performance } from "node:perf_hooks";

import { z } from "zod";

import { DomainError } from "@social-man/shared";

import {
  validateProviderOutput,
  type AICallContext,
  type AIMessage,
  type AIProvider,
  type AIProviderMetadata,
  type StructuredGenerationRequest,
  type StructuredGenerationResult,
} from "./provider.js";

const MAX_RESPONSE_BYTES = 1024 * 1024;

type FetchImplementation = typeof fetch;

interface ProviderOptions {
  readonly apiKey: string | null;
  readonly baseUrl: string;
  readonly fetchImpl?: FetchImplementation;
}

const responseEnvelopeSchema = z
  .object({
    id: z.string().max(300).optional(),
    status: z.string().max(80).optional(),
    incomplete_details: z
      .object({ reason: z.string().max(200).optional() })
      .loose()
      .nullable()
      .optional(),
    output: z
      .array(
        z
          .object({
            type: z.string(),
            content: z
              .array(
                z
                  .object({
                    type: z.string(),
                    text: z.string().optional(),
                    refusal: z.string().optional(),
                  })
                  .loose(),
              )
              .optional(),
          })
          .loose(),
      )
      .max(100),
    usage: z
      .object({
        input_tokens: z.number().int().nonnegative().optional(),
        output_tokens: z.number().int().nonnegative().optional(),
        total_tokens: z.number().int().nonnegative().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

const chatEnvelopeSchema = z
  .object({
    id: z.string().max(300).optional(),
    choices: z
      .array(
        z
          .object({
            finish_reason: z.string().max(100).nullable().optional(),
            message: z.object({ content: z.string().nullable() }).loose(),
          })
          .loose(),
      )
      .min(1)
      .max(100),
    usage: z
      .object({
        prompt_tokens: z.number().int().nonnegative().optional(),
        completion_tokens: z.number().int().nonnegative().optional(),
        total_tokens: z.number().int().nonnegative().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

function retryAt(response: Response): Date | undefined {
  const value = response.headers.get("retry-after");
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return new Date(Date.now() + seconds * 1_000);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function failedResponse(response: Response): DomainError {
  if (response.status === 401 || response.status === 403) {
    return new DomainError("AUTH_ERROR", "AI provider authentication failed");
  }
  if (response.status === 429) {
    const resetAt = retryAt(response);
    return new DomainError("RATE_LIMIT", "AI provider rate limit reached", {
      retryable: true,
      ...(resetAt === undefined ? {} : { retryAfter: resetAt }),
    });
  }
  if (response.status >= 500) {
    return new DomainError("PLATFORM_ERROR", "AI provider is unavailable", {
      retryable: true,
    });
  }
  return new DomainError(
    "VALIDATION_ERROR",
    "AI provider rejected the structured request",
  );
}

async function boundedJson(response: Response): Promise<unknown> {
  const advertised = Number(response.headers.get("content-length"));
  if (Number.isFinite(advertised) && advertised > MAX_RESPONSE_BYTES) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "AI provider response exceeded the size limit",
    );
  }
  if (response.body === null) {
    throw new DomainError("PLATFORM_ERROR", "AI provider returned no body", {
      retryable: true,
    });
  }
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    received += chunk.value.byteLength;
    if (received > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new DomainError(
        "VALIDATION_ERROR",
        "AI provider response exceeded the size limit",
      );
    }
    chunks.push(chunk.value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "AI provider returned invalid JSON",
      { cause: error },
    );
  }
}

function headers(apiKey: string | null): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(apiKey === null ? {} : { authorization: `Bearer ${apiKey}` }),
  };
}

function inputMessages(messages: readonly AIMessage[]) {
  return messages.map((message) => ({
    role: message.role.toLocaleLowerCase("en-US"),
    content: message.content,
  }));
}

function jsonSchema<Output>(request: StructuredGenerationRequest<Output>) {
  return z.toJSONSchema(request.outputSchema, {
    target: "draft-7",
    unrepresentable: "throw",
  });
}

function networkFailure(error: unknown): never {
  if (error instanceof DomainError || error instanceof z.ZodError) throw error;
  throw new DomainError("NETWORK_ERROR", "AI provider request failed", {
    cause: error,
    retryable: true,
  });
}

function parseStructuredJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "AI provider returned invalid structured JSON",
      { cause: error },
    );
  }
}

export class OpenAIResponsesProvider implements AIProvider {
  public readonly metadata: AIProviderMetadata = {
    providerId: "OPENAI",
    displayName: "OpenAI",
    adapterVersion: "responses-v1",
    supportsNativeStructuredOutput: true,
  };
  private readonly fetchImpl: FetchImplementation;

  public constructor(private readonly options: ProviderOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public async generateStructured<Output>(
    context: AICallContext,
    request: StructuredGenerationRequest<Output>,
  ): Promise<StructuredGenerationResult<Output>> {
    const startedAt = performance.now();
    try {
      const response = await this.fetchImpl(
        `${this.options.baseUrl}/responses`,
        {
          method: "POST",
          redirect: "error",
          headers: headers(this.options.apiKey),
          body: JSON.stringify({
            model: request.model,
            input: inputMessages(request.messages),
            max_output_tokens: request.maxOutputTokens,
            temperature: request.temperature,
            store: false,
            text: {
              format: {
                type: "json_schema",
                name: request.outputSchemaName,
                strict: true,
                schema: jsonSchema(request),
              },
            },
          }),
          signal: context.signal,
        },
      );
      if (!response.ok) throw failedResponse(response);
      const body = responseEnvelopeSchema.parse(await boundedJson(response));
      const content = body.output
        .flatMap((item) => item.content ?? [])
        .find((item) => item.type === "output_text");
      if (content?.text === undefined) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "AI provider returned no structured output",
        );
      }
      const output = validateProviderOutput(
        request.outputSchema,
        parseStructuredJson(content.text),
      );
      return {
        output,
        providerId: this.metadata.providerId,
        model: request.model,
        providerRequestId: body.id ?? null,
        finishReason: body.incomplete_details?.reason ?? body.status ?? null,
        usage: {
          inputTokens: body.usage?.input_tokens ?? null,
          outputTokens: body.usage?.output_tokens ?? null,
          totalTokens: body.usage?.total_tokens ?? null,
        },
        durationMs: Math.round(performance.now() - startedAt),
      };
    } catch (error) {
      return networkFailure(error);
    }
  }
}

export class OpenAICompatibleChatProvider implements AIProvider {
  public readonly metadata: AIProviderMetadata;
  private readonly fetchImpl: FetchImplementation;

  public constructor(
    private readonly options: ProviderOptions & {
      readonly providerId: "OPENROUTER" | "OPENAI_COMPATIBLE";
      readonly displayName: string;
    },
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.metadata = {
      providerId: options.providerId,
      displayName: options.displayName,
      adapterVersion: "chat-completions-v1",
      supportsNativeStructuredOutput: true,
    };
  }

  public async generateStructured<Output>(
    context: AICallContext,
    request: StructuredGenerationRequest<Output>,
  ): Promise<StructuredGenerationResult<Output>> {
    const startedAt = performance.now();
    try {
      const response = await this.fetchImpl(
        `${this.options.baseUrl}/chat/completions`,
        {
          method: "POST",
          redirect: "error",
          headers: headers(this.options.apiKey),
          body: JSON.stringify({
            model: request.model,
            messages: inputMessages(request.messages),
            max_tokens: request.maxOutputTokens,
            temperature: request.temperature,
            stream: false,
            response_format: {
              type: "json_schema",
              json_schema: {
                name: request.outputSchemaName,
                strict: true,
                schema: jsonSchema(request),
              },
            },
            ...(this.options.providerId === "OPENROUTER"
              ? { provider: { require_parameters: true } }
              : {}),
          }),
          signal: context.signal,
        },
      );
      if (!response.ok) throw failedResponse(response);
      const body = chatEnvelopeSchema.parse(await boundedJson(response));
      const first = body.choices[0];
      if (
        first?.message.content === null ||
        first?.message.content === undefined
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "AI provider returned no structured output",
        );
      }
      const output = validateProviderOutput(
        request.outputSchema,
        parseStructuredJson(first.message.content),
      );
      return {
        output,
        providerId: this.metadata.providerId,
        model: request.model,
        providerRequestId: body.id ?? null,
        finishReason: first.finish_reason ?? null,
        usage: {
          inputTokens: body.usage?.prompt_tokens ?? null,
          outputTokens: body.usage?.completion_tokens ?? null,
          totalTokens: body.usage?.total_tokens ?? null,
        },
        durationMs: Math.round(performance.now() - startedAt),
      };
    } catch (error) {
      return networkFailure(error);
    }
  }
}
