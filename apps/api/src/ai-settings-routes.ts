import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import type { AuthService, SessionPrincipal } from "@social-man/auth";
import { AI_PROVIDER_TYPES } from "@social-man/ai-core";
import { DomainError, type UserId, type WorkspaceId } from "@social-man/shared";

const workspaceParamsSchema = z.object({ workspaceId: z.uuid() }).strict();
const providerParamsSchema = workspaceParamsSchema
  .extend({ providerConfigId: z.uuid() })
  .strict();
const providerInputSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    providerType: z.enum(AI_PROVIDER_TYPES),
    endpoint: z.url().max(2_000).nullable(),
    model: z.string().trim().min(1).max(200),
    temperature: z.number().min(0).max(2),
    maxOutputTokens: z.int().min(16).max(32_768),
    timeoutMs: z.int().min(1_000).max(120_000),
    apiKey: z.string().min(1).max(4_096).optional(),
    enabled: z.boolean(),
    monthlyBudgetMicros: z
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
    budgetCurrency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
    inputPriceMicrosPerMillion: z
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
    outputPriceMicrosPerMillion: z
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
    pricingCurrency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
    pricingVersion: z.string().trim().min(1).max(100).nullable(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      (input.monthlyBudgetMicros === null) !==
      (input.budgetCurrency === null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["monthlyBudgetMicros"],
        message: "Budget amount and currency must be configured together",
      });
    }
    const pricing = [
      input.inputPriceMicrosPerMillion,
      input.outputPriceMicrosPerMillion,
      input.pricingCurrency,
      input.pricingVersion,
    ];
    if (
      !pricing.every((value) => value === null) &&
      pricing.some((value) => value === null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["inputPriceMicrosPerMillion"],
        message: "All pricing fields must be configured together",
      });
    }
    if (
      input.monthlyBudgetMicros !== null &&
      (input.pricingCurrency === null ||
        input.budgetCurrency !== input.pricingCurrency)
    ) {
      context.addIssue({
        code: "custom",
        path: ["monthlyBudgetMicros"],
        message: "A budget requires pricing in the same currency",
      });
    }
  });
const createProviderInputSchema = providerInputSchema.superRefine(
  (input, context) => {
    if (
      (input.providerType === "OPENAI" ||
        input.providerType === "OPENROUTER") &&
      input.apiKey === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["apiKey"],
        message: "This provider requires an API key",
      });
    }
  },
);

export interface AISettingsActor {
  readonly userId: UserId;
  readonly workspaceId: WorkspaceId;
}

export interface AIProviderConfigView {
  readonly id: string;
  readonly name: string;
  readonly providerType: (typeof AI_PROVIDER_TYPES)[number];
  readonly endpoint: string | null;
  readonly model: string;
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly hasCredential: boolean;
  readonly enabled: boolean;
  readonly monthlyBudgetMicros: string | null;
  readonly budgetCurrency: string | null;
  readonly inputPriceMicrosPerMillion: string | null;
  readonly outputPriceMicrosPerMillion: string | null;
  readonly pricingCurrency: string | null;
  readonly pricingVersion: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type AIProviderConfigInput = z.output<typeof providerInputSchema>;

export interface AISettingsRepository {
  list(actor: AISettingsActor): Promise<readonly AIProviderConfigView[]>;
  create(
    actor: AISettingsActor,
    input: AIProviderConfigInput,
    correlationId: string,
  ): Promise<AIProviderConfigView>;
  update(
    actor: AISettingsActor,
    providerConfigId: string,
    input: AIProviderConfigInput,
    correlationId: string,
  ): Promise<AIProviderConfigView>;
  remove(
    actor: AISettingsActor,
    providerConfigId: string,
    correlationId: string,
  ): Promise<void>;
}

export interface AISettingsRoutesOptions {
  readonly service: Pick<AuthService, "authenticate" | "authorizeWorkspace">;
  readonly repository: AISettingsRepository;
  readonly allowedOrigin: string;
  readonly cookieName: string;
}

function parseOrThrow<Output>(
  schema: z.ZodType<Output>,
  value: unknown,
): Output {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DomainError("VALIDATION_ERROR", "Invalid AI provider request");
  }
  return parsed.data;
}

function singleHeader(value: string | readonly string[] | undefined) {
  return typeof value === "string" ? value : value?.[0];
}

function requireOrigin(request: FastifyRequest, allowedOrigin: string): void {
  if (singleHeader(request.headers.origin) !== allowedOrigin) {
    throw new DomainError("PERMISSION_ERROR", "Request origin is not allowed");
  }
}

async function actor(
  request: FastifyRequest,
  options: AISettingsRoutesOptions,
  workspaceId: string,
  permission: "WORKSPACE_READ" | "AI_MANAGE",
): Promise<AISettingsActor> {
  const principal: SessionPrincipal = await options.service.authenticate(
    request.cookies[options.cookieName],
  );
  const membership = await options.service.authorizeWorkspace(
    principal,
    workspaceId,
    permission,
  );
  return { userId: principal.userId, workspaceId: membership.workspaceId };
}

export function registerAISettingsRoutes(
  api: FastifyInstance,
  options: AISettingsRoutesOptions,
): void {
  const base = "/api/v1/workspaces/:workspaceId/ai/providers";

  api.get(base, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const authorized = await actor(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.list(authorized) };
  });

  api.post(base, async (request, reply) => {
    requireOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const input = parseOrThrow(createProviderInputSchema, request.body);
    const authorized = await actor(
      request,
      options,
      params.workspaceId,
      "AI_MANAGE",
    );
    void reply.code(201).header("cache-control", "no-store");
    return {
      data: await options.repository.create(
        authorized,
        input,
        request.correlationId,
      ),
    };
  });

  api.put(`${base}/:providerConfigId`, async (request, reply) => {
    requireOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(providerParamsSchema, request.params);
    const input = parseOrThrow(providerInputSchema, request.body);
    const authorized = await actor(
      request,
      options,
      params.workspaceId,
      "AI_MANAGE",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.update(
        authorized,
        params.providerConfigId,
        input,
        request.correlationId,
      ),
    };
  });

  api.delete(`${base}/:providerConfigId`, async (request, reply) => {
    requireOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(providerParamsSchema, request.params);
    const authorized = await actor(
      request,
      options,
      params.workspaceId,
      "AI_MANAGE",
    );
    await options.repository.remove(
      authorized,
      params.providerConfigId,
      request.correlationId,
    );
    return reply.code(204).send();
  });
}
