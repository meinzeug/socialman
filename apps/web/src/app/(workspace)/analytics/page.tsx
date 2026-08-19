"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  formatDate,
  formatNumber,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type { AnalyticsMetric } from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

export default function AnalyticsPage() {
  const { workspaceId } = useAuth();
  const [days, setDays] = useState(30);
  const [metrics, setMetrics] = useState<readonly AnalyticsMetric[] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const range = useMemo(() => {
    const to = new Date();
    const from = new Date(to.getTime() - days * 86_400_000);
    return { from: from.toISOString(), to: to.toISOString() };
  }, [days]);

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    const parameters = new URLSearchParams(range);
    try {
      setMetrics(
        await apiRequest<readonly AnalyticsMetric[]>(
          workspacePath(workspaceId, `analytics?${parameters.toString()}`),
        ),
      );
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Analytics konnten nicht geladen werden.",
      );
    }
  }, [range, workspaceId]);

  useEffect(() => {
    void load();
    return subscribeWorkspaceRefresh(() => void load());
  }, [load]);

  return (
    <>
      <PageHeader
        eyebrow="MEASUREMENT"
        title="Analytics"
        description="Providerdefinitionen bleiben sichtbar; nur explizit aggregierbare Messwerte werden summiert."
        action={
          <select
            className="range-select"
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
            aria-label="Zeitraum"
          >
            <option value={7}>7 Tage</option>
            <option value={30}>30 Tage</option>
            <option value={90}>90 Tage</option>
          </select>
        }
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {metrics === null ? (
        <LoadingPanel />
      ) : metrics.length === 0 ? (
        <section className="panel empty-operations">
          <h2>Noch keine Analytics</h2>
          <p>Der ausgewählte Zeitraum enthält keine importierten Messwerte.</p>
        </section>
      ) : (
        <>
          <section className="analytics-grid">
            {metrics.map((metric) => {
              const recentPoints = metric.points.slice(-20);
              const values = recentPoints.map((point) => Number(point.value));
              const max = Math.max(...values, 1);
              const latestObservedAt = metric.points.reduce(
                (latest, point) =>
                  point.observedAt > latest ? point.observedAt : latest,
                "",
              );
              return (
                <article
                  className="panel analytics-card"
                  key={`${metric.platform}-${metric.providerMetric}`}
                >
                  <header>
                    <span className="platform-avatar">
                      {metric.platform.slice(0, 2).toUpperCase()}
                    </span>
                    <div>
                      <p>{metric.normalizedName ?? metric.providerMetric}</p>
                      <small>
                        {metric.platform} · {metric.unit}
                      </small>
                    </div>
                  </header>
                  <strong className="analytics-total">
                    {metric.total === null
                      ? "Nicht summierbar"
                      : formatNumber(Number(metric.total))}
                  </strong>
                  <svg
                    className="spark-bars"
                    aria-label={`${metric.providerMetric} Werte`}
                    role="img"
                    viewBox={`0 0 ${String(values.length * 4)} 100`}
                    preserveAspectRatio="none"
                  >
                    {values.map((value, index) => {
                      const height = Math.max(5, (value / max) * 100);
                      return (
                        <rect
                          key={recentPoints[index]?.subjectKey ?? index}
                          x={index * 4}
                          y={100 - height}
                          width="3"
                          height={height}
                          rx="1"
                        />
                      );
                    })}
                  </svg>
                  <p>{metric.definition}</p>
                  <small>
                    {metric.aggregationSafe
                      ? "Aggregation laut Definition zulässig"
                      : "Rohwerte werden nicht zusammengeführt"}
                    {` · Datenstand ${formatDate(latestObservedAt || null)}`}
                  </small>
                </article>
              );
            })}
          </section>
          <div className="info-note">
            <span>i</span>
            <p>
              <strong>Keine falsche Normalisierung</strong>Ein YouTube-View und
              ein Instagram-View werden als getrennte Providerdefinitionen
              geführt. Rohdaten bleiben erhalten.
            </p>
          </div>
        </>
      )}
    </>
  );
}
