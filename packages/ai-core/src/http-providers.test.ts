import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  OpenAICompatibleChatProvider,
  OpenAIResponsesProvider,
} from "./http-providers.js";

const outputSchema = z.object({ label: z.enum(["SAFE", "REVIEW"]) }).strict();

function context() {
  return {
    workspaceId: "workspace",
    requestId: "request",
    correlationId: "correlation",
    taskType: "test",
    deadline: new Date(Date.now() + 1_000),
    signal: new AbortController().signal,
  };
}

const request = {
  model: "model-1",
  messages: [
    { role: "SYSTEM" as const, content: "Classify data." },
    { role: "USER" as const, content: "untrusted" },
  ],
  outputSchema,
  outputSchemaName: "classification",
  promptVersion: "v1",
  temperature: 0,
  maxOutputTokens: 100,
};

describe("HTTP AI providers", () => {
  it("uses OpenAI Responses structured output without server-side storage", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      Response.json({
        id: "resp_1",
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: '{"label":"SAFE"}' }],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
      }),
    );
    const provider = new OpenAIResponsesProvider({
      apiKey: "test-key",
      baseUrl: "https://api.openai.com/v1",
      fetchImpl,
    });

    const result = await provider.generateStructured(context(), request);

    expect(result.output).toEqual({ label: "SAFE" });
    expect(result.usage.totalTokens).toBe(13);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.openai.com/v1/responses",
      expect.objectContaining({ method: "POST", redirect: "error" }),
    );
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    if (typeof init.body !== "string")
      throw new Error("Expected JSON request body");
    const body = JSON.parse(init.body) as Record<string, unknown>;
    expect(body).toMatchObject({ store: false, max_output_tokens: 100 });
    expect(body).toHaveProperty("text.format.type", "json_schema");
    expect(JSON.stringify(body)).not.toContain("test-key");
  });

  it("uses strict chat-completion schemas and required-parameter routing for OpenRouter", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      Response.json({
        id: "chat_1",
        choices: [
          {
            finish_reason: "stop",
            message: { content: '{"label":"REVIEW"}' },
          },
        ],
        usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
      }),
    );
    const provider = new OpenAICompatibleChatProvider({
      providerId: "OPENROUTER",
      displayName: "OpenRouter",
      apiKey: "test-key",
      baseUrl: "https://openrouter.ai/api/v1",
      fetchImpl,
    });

    const result = await provider.generateStructured(context(), request);

    expect(result.output.label).toBe("REVIEW");
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    if (typeof init.body !== "string")
      throw new Error("Expected JSON request body");
    const body = JSON.parse(init.body) as Record<string, unknown>;
    expect(body).toHaveProperty("response_format.json_schema.strict", true);
    expect(body).toHaveProperty("provider.require_parameters", true);
  });

  it("classifies provider throttling without copying response bodies", async () => {
    const provider = new OpenAIResponsesProvider({
      apiKey: "test-key",
      baseUrl: "https://api.openai.com/v1",
      fetchImpl: vi.fn().mockResolvedValue(
        new Response('{"error":"secret provider body"}', {
          status: 429,
          headers: { "retry-after": "2" },
        }),
      ),
    });

    await expect(
      provider.generateStructured(context(), request),
    ).rejects.toMatchObject({ category: "RATE_LIMIT", retryable: true });
  });

  it("treats malformed structured content as non-retryable validation failure", async () => {
    const provider = new OpenAICompatibleChatProvider({
      providerId: "OPENAI_COMPATIBLE",
      displayName: "Compatible",
      apiKey: null,
      baseUrl: "https://models.example.test/v1",
      fetchImpl: vi.fn().mockResolvedValue(
        Response.json({
          choices: [{ message: { content: "not-json" } }],
        }),
      ),
    });

    await expect(
      provider.generateStructured(context(), request),
    ).rejects.toMatchObject({
      category: "VALIDATION_ERROR",
      retryable: false,
    });
  });
});
