"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  formatNumber,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type { AIUsage } from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

export default function AIPage() {
  const { workspaceId } = useAuth();
  const [usage, setUsage] = useState<AIUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      setUsage(
        await apiRequest<AIUsage>(
          workspacePath(
            workspaceId,
            `ai/usage?${new URLSearchParams(range).toString()}`,
          ),
        ),
      );
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "KI-Verbrauch konnte nicht geladen werden.",
      );
    }
  }, [range, workspaceId]);
  useEffect(() => {
    void load();
    return subscribeWorkspaceRefresh(() => void load());
  }, [load]);
  const cost = usage === null ? 0 : Number(usage.costMicros) / 1_000_000;

  return (
    <>
      <PageHeader
        eyebrow="ONE AI LAYER → ALL ACCOUNTS"
        title="AI Control Center"
        description="Provider-, Modell-, Token- und Kostennutzung mit nachvollziehbaren Analysen."
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {usage === null ? (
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
                  Der lokale deterministische Provider verbraucht keine extern
                  berechneten Tokens.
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
