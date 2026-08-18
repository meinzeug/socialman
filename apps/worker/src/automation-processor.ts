import {
  evaluateModerationCondition,
  parseModerationCondition,
  type ModerationCondition,
  type ModerationRuleInput,
} from "@social-man/automation-core";

export type AutomationAction = "IGNORE" | "FLAG" | "HIDE" | "DELETE";
export type AutomationOutcome =
  | "NO_MATCH"
  | "BELOW_CONFIDENCE"
  | "UNSUPPORTED_REVIEW"
  | "PROPOSED"
  | "AUTOMATIC_INTERNAL"
  | "AUTOMATIC_PLATFORM"
  | "INVALID_RULE";

export interface AutomationCandidate {
  readonly workspaceId: string;
  readonly ruleId: string;
  readonly ruleName: string;
  readonly aiAnalysisId: string;
  readonly commentId: string;
  readonly socialAccountId: string;
  readonly action: AutomationAction;
  readonly conditionTree: unknown;
  readonly minimumConfidence: number | null;
  readonly automaticAllowed: boolean;
  readonly capabilityAvailable: boolean;
  readonly confidence: number | null;
  readonly provider: string;
  readonly model: string;
  readonly input: ModerationRuleInput;
}

export interface AutomationDecision {
  readonly matched: boolean;
  readonly outcome: AutomationOutcome;
  readonly conditionTree: ModerationCondition | null;
}

export interface AutomationRepository {
  listCandidates(limit: number): Promise<readonly AutomationCandidate[]>;
  recordDecision(
    candidate: AutomationCandidate,
    decision: AutomationDecision,
  ): Promise<boolean>;
}

export interface AutomationProcessorOptions {
  readonly repository: AutomationRepository;
  readonly batchSize: number;
  readonly automaticModerationEnabled: boolean;
}

export interface AutomationProcessResult {
  readonly evaluated: number;
  readonly matched: number;
  readonly actionsCreated: number;
  readonly invalid: number;
}

export class AutomationProcessor {
  public constructor(private readonly options: AutomationProcessorOptions) {}

  public async processDue(
    signal: AbortSignal,
  ): Promise<AutomationProcessResult> {
    if (signal.aborted) {
      return { evaluated: 0, matched: 0, actionsCreated: 0, invalid: 0 };
    }
    const candidates = await this.options.repository.listCandidates(
      this.options.batchSize,
    );
    let evaluated = 0;
    let matched = 0;
    let actionsCreated = 0;
    let invalid = 0;
    for (const candidate of candidates) {
      const decision = this.decide(candidate);
      const inserted = await this.options.repository.recordDecision(
        candidate,
        decision,
      );
      if (!inserted) continue;
      evaluated += 1;
      if (decision.matched) matched += 1;
      if (
        decision.outcome === "PROPOSED" ||
        decision.outcome === "AUTOMATIC_INTERNAL" ||
        decision.outcome === "AUTOMATIC_PLATFORM"
      ) {
        actionsCreated += 1;
      }
      if (decision.outcome === "INVALID_RULE") invalid += 1;
    }
    return { evaluated, matched, actionsCreated, invalid };
  }

  private decide(candidate: AutomationCandidate): AutomationDecision {
    let conditionTree: ModerationCondition;
    try {
      conditionTree = parseModerationCondition(candidate.conditionTree);
    } catch {
      return { matched: false, outcome: "INVALID_RULE", conditionTree: null };
    }
    if (!evaluateModerationCondition(conditionTree, candidate.input)) {
      return { matched: false, outcome: "NO_MATCH", conditionTree };
    }
    if (
      candidate.minimumConfidence !== null &&
      (candidate.confidence === null ||
        candidate.confidence < candidate.minimumConfidence)
    ) {
      return { matched: true, outcome: "BELOW_CONFIDENCE", conditionTree };
    }
    if (!candidate.capabilityAvailable) {
      return { matched: true, outcome: "UNSUPPORTED_REVIEW", conditionTree };
    }
    if (
      !this.options.automaticModerationEnabled ||
      !candidate.automaticAllowed
    ) {
      return { matched: true, outcome: "PROPOSED", conditionTree };
    }
    return {
      matched: true,
      outcome:
        candidate.action === "FLAG" || candidate.action === "IGNORE"
          ? "AUTOMATIC_INTERNAL"
          : "AUTOMATIC_PLATFORM",
      conditionTree,
    };
  }
}
