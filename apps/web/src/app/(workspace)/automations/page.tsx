"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type {
  AutomationRule,
  AutomationRuleField,
  AutomationRuleOperator,
  Brand,
  SocialAccount,
} from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

interface DraftCondition {
  readonly id: number;
  readonly field: AutomationRuleField;
  readonly operator: AutomationRuleOperator;
  readonly value: string;
}

const fields: readonly {
  readonly value: AutomationRuleField;
  readonly label: string;
}[] = [
  { value: "SPAM_PROBABILITY", label: "Spam-Wahrscheinlichkeit" },
  { value: "TOXICITY", label: "Toxizität" },
  { value: "CLASSIFICATION", label: "Klassifikation" },
  { value: "TEXT", label: "Kommentartext" },
  { value: "HAS_URL", label: "Enthält URL" },
  { value: "SENTIMENT", label: "Sentiment" },
  { value: "AUTHOR_PLATFORM_ID", label: "Autor-ID" },
];

function defaultCondition(id: number): DraftCondition {
  return {
    id,
    field: "SPAM_PROBABILITY",
    operator: "GREATER_THAN",
    value: "0.95",
  };
}

function operators(
  field: AutomationRuleField,
): readonly AutomationRuleOperator[] {
  if (field === "TOXICITY" || field === "SPAM_PROBABILITY")
    return [
      "GREATER_THAN",
      "GREATER_THAN_OR_EQUAL",
      "LESS_THAN",
      "LESS_THAN_OR_EQUAL",
    ];
  if (field === "CLASSIFICATION") return ["INCLUDES"];
  if (
    field === "HAS_URL" ||
    field === "SENTIMENT" ||
    field === "AUTHOR_PLATFORM_ID"
  )
    return ["EQUALS"];
  return ["CONTAINS", "NOT_CONTAINS", "EQUALS"];
}

function conditionValue(condition: DraftCondition): string | number | boolean {
  if (condition.field === "TOXICITY" || condition.field === "SPAM_PROBABILITY")
    return Number(condition.value);
  if (condition.field === "HAS_URL") return condition.value === "true";
  return condition.value;
}

function describe(rule: AutomationRule): string {
  const scope = rule.accountDisplayName ?? rule.brandName ?? "Alle Accounts";
  return `${scope} · Priorität ${String(rule.priority)} · ${String(rule.matchedCount)} Treffer`;
}

export default function AutomationsPage() {
  const { workspaceId } = useAuth();
  const [rules, setRules] = useState<readonly AutomationRule[] | null>(null);
  const [brands, setBrands] = useState<readonly Brand[]>([]);
  const [accounts, setAccounts] = useState<readonly SocialAccount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [working, setWorking] = useState(false);
  const [name, setName] = useState("");
  const [brandId, setBrandId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [join, setJoin] = useState<"ALL" | "ANY">("ALL");
  const [conditions, setConditions] = useState<readonly DraftCondition[]>([
    defaultCondition(1),
  ]);
  const [action, setAction] = useState<AutomationRule["action"]>("FLAG");
  const [minimumConfidence, setMinimumConfidence] = useState("0.90");
  const [automaticAllowed, setAutomaticAllowed] = useState(false);

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    try {
      const [nextRules, nextBrands, nextAccounts] = await Promise.all([
        apiRequest<readonly AutomationRule[]>(
          workspacePath(workspaceId, "automation/rules"),
        ),
        apiRequest<readonly Brand[]>(workspacePath(workspaceId, "brands")),
        apiRequest<readonly SocialAccount[]>(
          workspacePath(workspaceId, "accounts"),
        ),
      ]);
      setRules(nextRules);
      setBrands(nextBrands);
      setAccounts(nextAccounts);
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Automationen konnten nicht geladen werden.",
      );
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
    return subscribeWorkspaceRefresh(() => void load());
  }, [load]);

  const scopedAccounts = useMemo(
    () =>
      brandId === ""
        ? accounts
        : accounts.filter((account) => account.brandId === brandId),
    [accounts, brandId],
  );

  function updateCondition(id: number, patch: Partial<DraftCondition>): void {
    setConditions((current) =>
      current.map((condition) => {
        if (condition.id !== id) return condition;
        const next = { ...condition, ...patch };
        if (patch.field !== undefined) {
          const nextOperator = operators(patch.field)[0] ?? "EQUALS";
          return {
            ...next,
            operator: nextOperator,
            value:
              patch.field === "HAS_URL"
                ? "true"
                : patch.field === "TOXICITY" ||
                    patch.field === "SPAM_PROBABILITY"
                  ? "0.95"
                  : "",
          };
        }
        return next;
      }),
    );
  }

  async function createRule(): Promise<void> {
    if (workspaceId === null || name.trim().length === 0) return;
    setWorking(true);
    try {
      const predicates = conditions.map((condition) => ({
        type: "PREDICATE" as const,
        field: condition.field,
        operator: condition.operator,
        value: conditionValue(condition),
      }));
      await apiRequest<AutomationRule>(
        workspacePath(workspaceId, "automation/rules"),
        {
          method: "POST",
          body: JSON.stringify({
            name: name.trim(),
            brandId: brandId || null,
            socialAccountId: accountId || null,
            priority: 100,
            conditionTree:
              predicates.length === 1
                ? predicates[0]
                : { type: join, conditions: predicates },
            action,
            minimumConfidence: Number(minimumConfidence),
            automaticAllowed,
          }),
        },
      );
      setName("");
      setConditions([defaultCondition(Date.now())]);
      setAutomaticAllowed(false);
      setCreating(false);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Regel konnte nicht erstellt werden.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function toggle(rule: AutomationRule): Promise<void> {
    if (workspaceId === null) return;
    setWorking(true);
    try {
      await apiRequest<AutomationRule>(
        workspacePath(workspaceId, `automation/rules/${rule.id}`),
        {
          method: "PATCH",
          body: JSON.stringify({
            enabled: !rule.enabled,
            expectedUpdatedAt: rule.updatedAt,
          }),
        },
      );
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Regel konnte nicht geändert werden.",
      );
    } finally {
      setWorking(false);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="WHEN → IF → THEN"
        title="Automations"
        description="Deterministische Regeln ergänzen KI-Scores; jede Auswertung und Aktion bleibt auditierbar."
        action={
          <button
            type="button"
            className="primary-button"
            onClick={() => setCreating((value) => !value)}
          >
            ＋ Regel erstellen
          </button>
        }
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {creating ? (
        <section className="panel automation-builder">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">RULE BUILDER</p>
              <h2>Neue Moderationsregel</h2>
            </div>
            <StatusBadge
              value={automaticAllowed ? "AUTOMATIC" : "HUMAN_REVIEW"}
            />
          </div>
          <div className="automation-form-grid">
            <label>
              <span>Name</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="z. B. High confidence spam"
              />
            </label>
            <label>
              <span>Brand Scope</span>
              <select
                value={brandId}
                onChange={(event) => {
                  setBrandId(event.target.value);
                  setAccountId("");
                }}
              >
                <option value="">Alle Brands</option>
                {brands.map((brand) => (
                  <option value={brand.id} key={brand.id}>
                    {brand.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Account Scope</span>
              <select
                value={accountId}
                onChange={(event) => setAccountId(event.target.value)}
              >
                <option value="">Alle Accounts</option>
                {scopedAccounts.map((account) => (
                  <option value={account.id} key={account.id}>
                    {account.displayName}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="condition-stack">
            {conditions.map((condition, index) => (
              <div className="condition-row" key={condition.id}>
                <span>{index === 0 ? "IF" : join}</span>
                <select
                  value={condition.field}
                  onChange={(event) =>
                    updateCondition(condition.id, {
                      field: event.target.value as AutomationRuleField,
                    })
                  }
                >
                  {fields.map((field) => (
                    <option value={field.value} key={field.value}>
                      {field.label}
                    </option>
                  ))}
                </select>
                <select
                  value={condition.operator}
                  onChange={(event) =>
                    updateCondition(condition.id, {
                      operator: event.target.value as AutomationRuleOperator,
                    })
                  }
                >
                  {operators(condition.field).map((operator) => (
                    <option value={operator} key={operator}>
                      {operator.replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
                {condition.field === "HAS_URL" ? (
                  <select
                    value={condition.value}
                    onChange={(event) =>
                      updateCondition(condition.id, {
                        value: event.target.value,
                      })
                    }
                  >
                    <option value="true">Ja</option>
                    <option value="false">Nein</option>
                  </select>
                ) : (
                  <input
                    value={condition.value}
                    type={
                      condition.field === "TOXICITY" ||
                      condition.field === "SPAM_PROBABILITY"
                        ? "number"
                        : "text"
                    }
                    min="0"
                    max="1"
                    step="0.01"
                    onChange={(event) =>
                      updateCondition(condition.id, {
                        value: event.target.value,
                      })
                    }
                  />
                )}
                {conditions.length > 1 ? (
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() =>
                      setConditions((current) =>
                        current.filter((item) => item.id !== condition.id),
                      )
                    }
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
            <div className="condition-actions">
              <select
                value={join}
                onChange={(event) =>
                  setJoin(event.target.value as "ALL" | "ANY")
                }
              >
                <option value="ALL">Alle Bedingungen</option>
                <option value="ANY">Eine Bedingung</option>
              </select>
              <button
                type="button"
                className="secondary-button compact"
                disabled={conditions.length >= 5}
                onClick={() =>
                  setConditions((current) => [
                    ...current,
                    defaultCondition(Date.now()),
                  ])
                }
              >
                ＋ Bedingung
              </button>
            </div>
          </div>
          <div className="automation-then">
            <strong>THEN</strong>
            <label>
              <span>Aktion</span>
              <select
                value={action}
                onChange={(event) =>
                  setAction(event.target.value as AutomationRule["action"])
                }
              >
                <option value="FLAG">Markieren</option>
                <option value="IGNORE">Ignorieren</option>
                <option value="HIDE">Verbergen</option>
                <option value="DELETE">Löschen</option>
              </select>
            </label>
            <label>
              <span>Min. KI-Confidence</span>
              <input
                type="number"
                min="0"
                max="1"
                step="0.01"
                value={minimumConfidence}
                onChange={(event) => setMinimumConfidence(event.target.value)}
              />
            </label>
          </div>
          <label className="automod-consent">
            <input
              type="checkbox"
              checked={automaticAllowed}
              onChange={(event) => setAutomaticAllowed(event.target.checked)}
            />
            <span>
              <strong>Automatische Ausführung für diese Regel erlauben</strong>
              <small>
                Nur wirksam, wenn zusätzlich das globale
                ENABLE_AI_AUTOMOD-Feature-Flag aktiv ist. Sonst entsteht immer
                ein menschlicher Prüffall.
              </small>
            </span>
          </label>
          <footer>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setCreating(false)}
            >
              Abbrechen
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={
                working ||
                name.trim().length === 0 ||
                conditions.some(
                  (condition) => condition.value.trim().length === 0,
                )
              }
              onClick={() => void createRule()}
            >
              Regel speichern
            </button>
          </footer>
        </section>
      ) : null}
      {rules === null ? (
        <LoadingPanel />
      ) : (
        <section className="automation-list">
          {rules.length === 0 ? (
            <article className="panel empty-operations">
              <h2>Noch keine Regeln</h2>
              <p>
                Erstelle eine Regel; ohne explizite Freigabe wird keine
                automatische Plattformaktion ausgeführt.
              </p>
            </article>
          ) : (
            rules.map((rule) => (
              <article className="panel automation-rule-card" key={rule.id}>
                <span
                  className={`rule-state ${rule.enabled ? "active" : ""}`}
                />
                <div>
                  <header>
                    <strong>{rule.name}</strong>
                    <small>v{rule.version}</small>
                    {rule.automaticAllowed ? (
                      <em>Auto erlaubt</em>
                    ) : (
                      <em>Human review</em>
                    )}
                  </header>
                  <p>{describe(rule)}</p>
                  <small>
                    {rule.action} · Confidence ≥{" "}
                    {rule.minimumConfidence ?? "nicht gesetzt"}
                  </small>
                </div>
                <StatusBadge value={rule.enabled ? "ENABLED" : "DISABLED"} />
                <button
                  type="button"
                  className="secondary-button compact"
                  disabled={working}
                  onClick={() => void toggle(rule)}
                >
                  {rule.enabled ? "Deaktivieren" : "Aktivieren"}
                </button>
              </article>
            ))
          )}
        </section>
      )}
      <div className="info-note">
        <span>!</span>
        <p>
          <strong>Safety by construction</strong>Regeln verwenden nur validierte
          Felder und Operatoren. Kommentare sind untrusted Input; weder
          Kommentartext noch KI-Ausgabe kann Befehle direkt ausführen.
        </p>
      </div>
    </>
  );
}
