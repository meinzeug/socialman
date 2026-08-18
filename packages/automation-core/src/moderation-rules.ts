import { z } from "zod";

export const ruleFieldSchema = z.enum([
  "TEXT",
  "HAS_URL",
  "TOXICITY",
  "SPAM_PROBABILITY",
  "SENTIMENT",
  "CLASSIFICATION",
  "AUTHOR_PLATFORM_ID",
]);
export type RuleField = z.output<typeof ruleFieldSchema>;

export const ruleOperatorSchema = z.enum([
  "CONTAINS",
  "NOT_CONTAINS",
  "EQUALS",
  "INCLUDES",
  "GREATER_THAN",
  "GREATER_THAN_OR_EQUAL",
  "LESS_THAN",
  "LESS_THAN_OR_EQUAL",
]);
export type RuleOperator = z.output<typeof ruleOperatorSchema>;

const predicateSchema = z
  .object({
    type: z.literal("PREDICATE"),
    field: ruleFieldSchema,
    operator: ruleOperatorSchema,
    value: z.union([z.string().max(500), z.number(), z.boolean()]),
  })
  .strict();

export type ModerationCondition =
  | z.output<typeof predicateSchema>
  | {
      readonly type: "ALL" | "ANY";
      readonly conditions: readonly ModerationCondition[];
    }
  | { readonly type: "NOT"; readonly condition: ModerationCondition };

export const moderationConditionSchema: z.ZodType<ModerationCondition> = z.lazy(
  () =>
    z.union([
      predicateSchema,
      z
        .object({
          type: z.enum(["ALL", "ANY"]),
          conditions: z.array(moderationConditionSchema).min(1).max(10),
        })
        .strict(),
      z
        .object({
          type: z.literal("NOT"),
          condition: moderationConditionSchema,
        })
        .strict(),
    ]),
);

export interface ModerationRuleInput {
  readonly text: string;
  readonly authorPlatformId: string;
  readonly toxicity: number | null;
  readonly spamProbability: number | null;
  readonly sentiment: string | null;
  readonly classifications: readonly string[];
}

function validateComplexity(condition: ModerationCondition): void {
  let nodes = 0;
  const visit = (node: ModerationCondition, depth: number): void => {
    nodes += 1;
    if (nodes > 25 || depth > 5) {
      throw new Error("Moderation condition exceeds complexity limit");
    }
    if (node.type === "ALL" || node.type === "ANY") {
      for (const child of node.conditions) visit(child, depth + 1);
    } else if (node.type === "NOT") {
      visit(node.condition, depth + 1);
    }
  };
  visit(condition, 1);
}

export function parseModerationCondition(value: unknown): ModerationCondition {
  const condition = moderationConditionSchema.parse(value);
  validateComplexity(condition);
  return condition;
}

function isUrlPresent(text: string): boolean {
  return /(?:https?:\/\/|www\.)[^\s]+/iu.test(text);
}

function predicateValue(
  field: RuleField,
  input: ModerationRuleInput,
): string | number | boolean | readonly string[] | null {
  switch (field) {
    case "TEXT":
      return input.text;
    case "HAS_URL":
      return isUrlPresent(input.text);
    case "TOXICITY":
      return input.toxicity;
    case "SPAM_PROBABILITY":
      return input.spamProbability;
    case "SENTIMENT":
      return input.sentiment;
    case "CLASSIFICATION":
      return input.classifications;
    case "AUTHOR_PLATFORM_ID":
      return input.authorPlatformId;
  }
}

function compare(
  actual: ReturnType<typeof predicateValue>,
  operator: RuleOperator,
  expected: string | number | boolean,
): boolean {
  if (actual === null) return false;
  switch (operator) {
    case "CONTAINS":
      return (
        typeof actual === "string" &&
        typeof expected === "string" &&
        actual.toLocaleLowerCase().includes(expected.toLocaleLowerCase())
      );
    case "NOT_CONTAINS":
      return (
        typeof actual === "string" &&
        typeof expected === "string" &&
        !actual.toLocaleLowerCase().includes(expected.toLocaleLowerCase())
      );
    case "EQUALS":
      return typeof actual === "string" && typeof expected === "string"
        ? actual.toLocaleLowerCase() === expected.toLocaleLowerCase()
        : actual === expected;
    case "INCLUDES": {
      const values = Array.isArray(actual)
        ? actual.filter((value): value is string => typeof value === "string")
        : [];
      return (
        typeof expected === "string" &&
        values.some(
          (value) => value.toLocaleLowerCase() === expected.toLocaleLowerCase(),
        )
      );
    }
    case "GREATER_THAN":
    case "GREATER_THAN_OR_EQUAL":
    case "LESS_THAN":
    case "LESS_THAN_OR_EQUAL": {
      if (typeof actual !== "number" || typeof expected !== "number") {
        return false;
      }
      if (operator === "GREATER_THAN") return actual > expected;
      if (operator === "GREATER_THAN_OR_EQUAL") return actual >= expected;
      if (operator === "LESS_THAN") return actual < expected;
      return actual <= expected;
    }
  }
}

export function evaluateModerationCondition(
  condition: ModerationCondition,
  input: ModerationRuleInput,
): boolean {
  switch (condition.type) {
    case "ALL":
      return condition.conditions.every((child) =>
        evaluateModerationCondition(child, input),
      );
    case "ANY":
      return condition.conditions.some((child) =>
        evaluateModerationCondition(child, input),
      );
    case "NOT":
      return !evaluateModerationCondition(condition.condition, input);
    case "PREDICATE":
      return compare(
        predicateValue(condition.field, input),
        condition.operator,
        condition.value,
      );
  }
}
