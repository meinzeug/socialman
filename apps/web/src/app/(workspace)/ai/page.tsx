"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
  formatNumber,
} from "../../../components/ui";
import { BrandProfiles } from "../../../components/brand-profiles";
import { apiRequest, workspacePath } from "../../../lib/api";
import type {
  AIProviderConfig,
  AIProviderType,
  AIUsage,
} from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

interface ProviderForm {
  readonly id: string | null;
  readonly name: string;
  readonly providerType: AIProviderType;
  readonly endpoint: string;
  readonly model: string;
  readonly temperature: string;
  readonly maxOutputTokens: string;
  readonly timeoutMs: string;
  readonly apiKey: string;
  readonly enabled: boolean;
  readonly monthlyBudget: string;
  readonly budgetCurrency: string;
  readonly inputPricePerMillion: string;
  readonly outputPricePerMillion: string;
  readonly pricingVersion: string;
}

const PROVIDER_LABELS: Readonly<Record<AIProviderType, string>> = {
  DETERMINISTIC_MOCK: "Deterministisch (Demo)",
  OPENAI: "OpenAI",
  OPENROUTER: "OpenRouter",
  OPENAI_COMPATIBLE: "OpenAI-kompatibel",
};

function emptyForm(): ProviderForm {
  return {
    id: null,
    name: "OpenAI",
    providerType: "OPENAI",
    endpoint: "",
    model: "gpt-5-mini",
    temperature: "0.2",
    maxOutputTokens: "1000",
    timeoutMs: "30000",
    apiKey: "",
    enabled: true,
    monthlyBudget: "",
    budgetCurrency: "EUR",
    inputPricePerMillion: "",
    outputPricePerMillion: "",
    pricingVersion: "",
  };
}

function editForm(provider: AIProviderConfig): ProviderForm {
  return {
    id: provider.id,
    name: provider.name,
    providerType: provider.providerType,
    endpoint:
      provider.providerType === "OPENAI_COMPATIBLE"
        ? (provider.endpoint ?? "")
        : "",
    model: provider.model,
    temperature: String(provider.temperature),
    maxOutputTokens: String(provider.maxOutputTokens),
    timeoutMs: String(provider.timeoutMs),
    apiKey: "",
    enabled: provider.enabled,
    monthlyBudget:
      provider.monthlyBudgetMicros === null
        ? ""
        : (Number(provider.monthlyBudgetMicros) / 1_000_000).toFixed(2),
    budgetCurrency: provider.budgetCurrency ?? "EUR",
    inputPricePerMillion:
      provider.inputPriceMicrosPerMillion === null
        ? ""
        : (Number(provider.inputPriceMicrosPerMillion) / 1_000_000).toString(),
    outputPricePerMillion:
      provider.outputPriceMicrosPerMillion === null
        ? ""
        : (Number(provider.outputPriceMicrosPerMillion) / 1_000_000).toString(),
    pricingVersion: provider.pricingVersion ?? "",
  };
}

function providerPayload(form: ProviderForm): Record<string, unknown> {
  const budgetValue = Number(form.monthlyBudget.replace(",", "."));
  const budget = form.monthlyBudget.trim() === "" ? null : budgetValue;
  if (budget !== null && (!Number.isFinite(budget) || budget <= 0)) {
    throw new Error("Das Monatsbudget muss eine positive Zahl sein.");
  }
  const pricingValues = [
    form.inputPricePerMillion.trim(),
    form.outputPricePerMillion.trim(),
    form.pricingVersion.trim(),
  ];
  const hasPricing = pricingValues.every((value) => value !== "");
  if (
    !hasPricing &&
    (pricingValues.some((value) => value !== "") || budget !== null)
  ) {
    throw new Error(
      "Für Kostenkontrolle sind Inputpreis, Outputpreis und Preisversion erforderlich.",
    );
  }
  const inputPrice = hasPricing
    ? Math.round(
        Number(form.inputPricePerMillion.replace(",", ".")) * 1_000_000,
      )
    : null;
  const outputPrice = hasPricing
    ? Math.round(
        Number(form.outputPricePerMillion.replace(",", ".")) * 1_000_000,
      )
    : null;
  if (
    (inputPrice !== null && (!Number.isFinite(inputPrice) || inputPrice < 0)) ||
    (outputPrice !== null && (!Number.isFinite(outputPrice) || outputPrice < 0))
  ) {
    throw new Error("Modellpreise müssen gültige nichtnegative Zahlen sein.");
  }
  return {
    name: form.name.trim(),
    providerType: form.providerType,
    endpoint:
      form.providerType === "OPENAI_COMPATIBLE" ? form.endpoint.trim() : null,
    model: form.model.trim(),
    temperature: Number(form.temperature),
    maxOutputTokens: Number(form.maxOutputTokens),
    timeoutMs: Number(form.timeoutMs),
    ...(form.apiKey.trim() === "" ? {} : { apiKey: form.apiKey.trim() }),
    enabled: form.enabled,
    monthlyBudgetMicros:
      budget === null ? null : Math.round(budget * 1_000_000),
    budgetCurrency: budget === null ? null : form.budgetCurrency.trim(),
    inputPriceMicrosPerMillion: inputPrice,
    outputPriceMicrosPerMillion: outputPrice,
    pricingCurrency: hasPricing ? form.budgetCurrency.trim() : null,
    pricingVersion: hasPricing ? form.pricingVersion.trim() : null,
  };
}

export default function AIPage() {
  const { session, workspaceId } = useAuth();
  const [usage, setUsage] = useState<AIUsage | null>(null);
  const [providers, setProviders] = useState<
    readonly AIProviderConfig[] | null
  >(null);
  const [form, setForm] = useState<ProviderForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const membership = session?.workspaces.find(
    (workspace) => workspace.id === workspaceId,
  );
  const canManage =
    membership?.role === "OWNER" || membership?.role === "ADMIN";
  const range = useMemo(() => {
    const to = new Date();
    return {
      from: new Date(to.getFullYear(), to.getMonth(), 1).toISOString(),
      to: to.toISOString(),
    };
  }, []);

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    try {
      const [nextUsage, nextProviders] = await Promise.all([
        apiRequest<AIUsage>(
          workspacePath(
            workspaceId,
            `ai/usage?${new URLSearchParams(range).toString()}`,
          ),
        ),
        apiRequest<readonly AIProviderConfig[]>(
          workspacePath(workspaceId, "ai/providers"),
        ),
      ]);
      setUsage(nextUsage);
      setProviders(nextProviders);
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "KI-Konfiguration konnte nicht geladen werden.",
      );
    }
  }, [range, workspaceId]);

  useEffect(() => {
    void load();
    return subscribeWorkspaceRefresh(() => void load());
  }, [load]);

  const saveProvider = async (): Promise<void> => {
    if (workspaceId === null || form === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest<AIProviderConfig>(
        workspacePath(
          workspaceId,
          form.id === null ? "ai/providers" : `ai/providers/${form.id}`,
        ),
        {
          method: form.id === null ? "POST" : "PUT",
          body: JSON.stringify(providerPayload(form)),
        },
      );
      setForm(null);
      setNotice(
        "Provider gespeichert. Zugangsdaten bleiben verschlüsselt und werden nicht zurückgegeben.",
      );
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Provider konnte nicht gespeichert werden.",
      );
    } finally {
      setBusy(false);
    }
  };

  const removeProvider = async (provider: AIProviderConfig): Promise<void> => {
    if (
      workspaceId === null ||
      !window.confirm(
        `${provider.name} löschen? Provider mit Audit-Historie können nur deaktiviert werden.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest<void>(
        workspacePath(workspaceId, `ai/providers/${provider.id}`),
        { method: "DELETE" },
      );
      setNotice("Provider-Konfiguration wurde gelöscht.");
      if (form?.id === provider.id) setForm(null);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Provider konnte nicht gelöscht werden.",
      );
    } finally {
      setBusy(false);
    }
  };

  const cost = usage === null ? 0 : Number(usage.costMicros) / 1_000_000;

  return (
    <>
      <PageHeader
        eyebrow="ONE AI LAYER → ALL ACCOUNTS"
        title="AI Control Center"
        description="Provider, verschlüsselte Credentials, Modellnutzung und Kosten zentral steuern."
        action={
          <button
            type="button"
            className="primary-button"
            disabled={!canManage || busy}
            onClick={() => setForm(emptyForm())}
          >
            + Provider verbinden
          </button>
        }
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {notice === null ? null : (
        <div className="info-note success-note" role="status">
          <span>✓</span>
          <p>{notice}</p>
        </div>
      )}
      {usage === null || providers === null ? (
        <LoadingPanel />
      ) : (
        <>
          <section className="metric-grid">
            <article className="metric-card">
              <div className="metric-icon metric-violet">◇</div>
              <div>
                <span>Analysen im Monat</span>
                <strong>{formatNumber(usage.analysesCompleted)}</strong>
                <small>Abgeschlossene Aufgaben</small>
              </div>
            </article>
            <article className="metric-card">
              <div className="metric-icon metric-blue">↗</div>
              <div>
                <span>Input Tokens</span>
                <strong>{formatNumber(usage.inputTokens)}</strong>
                <small>Alle Provider</small>
              </div>
            </article>
            <article className="metric-card">
              <div className="metric-icon metric-mint">↘</div>
              <div>
                <span>Output Tokens</span>
                <strong>{formatNumber(usage.outputTokens)}</strong>
                <small>Alle Provider</small>
              </div>
            </article>
            <article className="metric-card">
              <div className="metric-icon metric-amber">€</div>
              <div>
                <span>Kosten</span>
                <strong>
                  {usage.currency === null
                    ? "Nicht bepreist"
                    : new Intl.NumberFormat("de-DE", {
                        style: "currency",
                        currency: usage.currency,
                      }).format(cost)}
                </strong>
                <small>Gespeicherte Preisversionen</small>
              </div>
            </article>
          </section>

          <section className="panel ai-provider-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">PROVIDER GOVERNANCE</p>
                <h2>Provider-Konfiguration</h2>
                <p className="muted">
                  Genau ein Provider ist aktiv. Offizielle Endpunkte sind fest
                  verdrahtet; eigene Endpunkte benötigen eine serverseitige
                  Allowlist.
                </p>
              </div>
            </div>
            <div className="ai-provider-grid">
              {providers.map((provider) => (
                <article className="ai-provider-card" key={provider.id}>
                  <div className="ai-provider-title">
                    <div>
                      <span className="platform-mark">AI</span>
                      <div>
                        <strong>{provider.name}</strong>
                        <small>{PROVIDER_LABELS[provider.providerType]}</small>
                      </div>
                    </div>
                    <StatusBadge
                      value={provider.enabled ? "ACTIVE" : "DISABLED"}
                    />
                  </div>
                  <dl className="ai-provider-facts">
                    <div>
                      <dt>Modell</dt>
                      <dd>{provider.model}</dd>
                    </div>
                    <div>
                      <dt>Credential</dt>
                      <dd>
                        {provider.hasCredential
                          ? "Verschlüsselt gespeichert"
                          : "Nicht erforderlich"}
                      </dd>
                    </div>
                    <div>
                      <dt>Timeout</dt>
                      <dd>{provider.timeoutMs / 1_000} s</dd>
                    </div>
                    <div>
                      <dt>Monatsbudget</dt>
                      <dd>
                        {provider.monthlyBudgetMicros === null ||
                        provider.budgetCurrency === null
                          ? "Kein Limit"
                          : new Intl.NumberFormat("de-DE", {
                              style: "currency",
                              currency: provider.budgetCurrency,
                            }).format(
                              Number(provider.monthlyBudgetMicros) / 1_000_000,
                            )}
                      </dd>
                    </div>
                    <div>
                      <dt>Modellpreis</dt>
                      <dd>
                        {provider.pricingVersion === null
                          ? "Nicht konfiguriert"
                          : `${provider.pricingVersion} · ${provider.pricingCurrency ?? ""}`}
                      </dd>
                    </div>
                  </dl>
                  <div className="ai-provider-actions">
                    <button
                      type="button"
                      className="secondary-button compact"
                      disabled={!canManage || busy}
                      onClick={() => setForm(editForm(provider))}
                    >
                      Bearbeiten
                    </button>
                    <button
                      type="button"
                      className="danger-button compact"
                      disabled={!canManage || busy || provider.enabled}
                      onClick={() => void removeProvider(provider)}
                    >
                      Löschen
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>

          {form === null ? null : (
            <section className="panel ai-provider-form-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">SECURE CONNECTION</p>
                  <h2>
                    {form.id === null
                      ? "Provider verbinden"
                      : "Provider ändern"}
                  </h2>
                </div>
                <button
                  type="button"
                  className="secondary-button compact"
                  disabled={busy}
                  onClick={() => setForm(null)}
                >
                  Schließen
                </button>
              </div>
              <div className="ai-provider-form-grid">
                <label className="field">
                  <span>Name</span>
                  <input
                    value={form.name}
                    maxLength={160}
                    onChange={(event) =>
                      setForm({ ...form, name: event.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>Provider</span>
                  <select
                    value={form.providerType}
                    onChange={(event) => {
                      const providerType = event.target.value as AIProviderType;
                      setForm({
                        ...form,
                        providerType,
                        endpoint:
                          providerType === "OPENAI_COMPATIBLE"
                            ? form.endpoint
                            : "",
                      });
                    }}
                  >
                    {Object.entries(PROVIDER_LABELS).map(([value, label]) => (
                      <option value={value} key={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Modell</span>
                  <input
                    value={form.model}
                    maxLength={200}
                    placeholder="gpt-5-mini"
                    onChange={(event) =>
                      setForm({ ...form, model: event.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>API Key</span>
                  <input
                    value={form.apiKey}
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      form.id === null
                        ? "Erforderlich für externe Provider"
                        : "Leer lassen, um Schlüssel beizubehalten"
                    }
                    onChange={(event) =>
                      setForm({ ...form, apiKey: event.target.value })
                    }
                  />
                </label>
                {form.providerType !== "OPENAI_COMPATIBLE" ? null : (
                  <label className="field ai-provider-endpoint">
                    <span>API Endpoint</span>
                    <input
                      value={form.endpoint}
                      type="url"
                      placeholder="https://models.example.com/v1"
                      onChange={(event) =>
                        setForm({ ...form, endpoint: event.target.value })
                      }
                    />
                  </label>
                )}
                <label className="field">
                  <span>Temperature</span>
                  <input
                    value={form.temperature}
                    type="number"
                    min="0"
                    max="2"
                    step="0.1"
                    onChange={(event) =>
                      setForm({ ...form, temperature: event.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>Max. Output Tokens</span>
                  <input
                    value={form.maxOutputTokens}
                    type="number"
                    min="16"
                    max="32768"
                    onChange={(event) =>
                      setForm({ ...form, maxOutputTokens: event.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>Timeout (ms)</span>
                  <input
                    value={form.timeoutMs}
                    type="number"
                    min="1000"
                    max="120000"
                    step="1000"
                    onChange={(event) =>
                      setForm({ ...form, timeoutMs: event.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>Monatsbudget (optional)</span>
                  <input
                    value={form.monthlyBudget}
                    inputMode="decimal"
                    placeholder="25,00"
                    onChange={(event) =>
                      setForm({ ...form, monthlyBudget: event.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>Währung</span>
                  <input
                    value={form.budgetCurrency}
                    maxLength={3}
                    disabled={form.monthlyBudget.trim() === ""}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        budgetCurrency: event.target.value.toUpperCase(),
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>Input-Preis / 1 Mio. Tokens</span>
                  <input
                    value={form.inputPricePerMillion}
                    inputMode="decimal"
                    placeholder="0,15"
                    onChange={(event) =>
                      setForm({
                        ...form,
                        inputPricePerMillion: event.target.value,
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>Output-Preis / 1 Mio. Tokens</span>
                  <input
                    value={form.outputPricePerMillion}
                    inputMode="decimal"
                    placeholder="0,60"
                    onChange={(event) =>
                      setForm({
                        ...form,
                        outputPricePerMillion: event.target.value,
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>Preisversion / Stand</span>
                  <input
                    value={form.pricingVersion}
                    maxLength={100}
                    placeholder="provider-2026-08-18"
                    onChange={(event) =>
                      setForm({ ...form, pricingVersion: event.target.value })
                    }
                  />
                </label>
              </div>
              <label className="ai-provider-enable">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(event) =>
                    setForm({ ...form, enabled: event.target.checked })
                  }
                />
                <span>
                  <strong>Als aktiven Provider verwenden</strong>
                  <small>Deaktiviert den derzeit aktiven Provider.</small>
                </span>
              </label>
              <div className="ai-provider-form-actions">
                <button
                  type="button"
                  className="primary-button"
                  disabled={!canManage || busy}
                  onClick={() => void saveProvider()}
                >
                  {busy ? "Speichern…" : "Provider sicher speichern"}
                </button>
              </div>
            </section>
          )}

          {workspaceId === null ? null : (
            <BrandProfiles workspaceId={workspaceId} canManage={canManage} />
          )}

          <section className="panel table-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">USAGE BREAKDOWN</p>
                <h2>Provider und Modelle</h2>
              </div>
            </div>
            <div className="operations-table">
              <div className="operations-table-head">
                <span>Provider</span>
                <span>Modell / Aufgabe</span>
                <span>Input</span>
                <span>Output</span>
                <span>Kosten</span>
              </div>
              {usage.groups.length === 0 ? (
                <p className="muted table-empty">
                  Noch keine bepreiste externe Modellnutzung in diesem Monat.
                </p>
              ) : (
                usage.groups.map((group) => (
                  <div
                    className="operations-table-row"
                    key={`${group.provider}-${group.model}-${group.taskType}`}
                  >
                    <strong>{group.provider}</strong>
                    <span>
                      {group.model}
                      <small>{group.taskType}</small>
                    </span>
                    <span>{formatNumber(group.inputTokens)}</span>
                    <span>{formatNumber(group.outputTokens)}</span>
                    <span>{group.costMicros} µ</span>
                  </div>
                ))
              )}
            </div>
          </section>
          <div className="info-note">
            <span>i</span>
            <p>
              <strong>Policy-Grenze</strong>KI-Ausgaben führen keine Datenbank-
              oder Plattformaktion direkt aus. Jede Aktion läuft durch
              validierte Tools, Policy und Audit.
            </p>
          </div>
        </>
      )}
    </>
  );
}
