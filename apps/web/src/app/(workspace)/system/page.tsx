"use client";

import { useCallback, useEffect, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
  formatDate,
  formatNumber,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type {
  AuditEntry,
  RateLimitBucket,
  SystemStatus,
} from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

export default function SystemPage() {
  const { workspaceId } = useAuth();
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [audit, setAudit] = useState<readonly AuditEntry[] | null>(null);
  const [rateLimits, setRateLimits] = useState<
    readonly RateLimitBucket[] | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (workspaceId === null) return;
    try {
      const [nextStatus, nextAudit, nextRateLimits] = await Promise.all([
        apiRequest<SystemStatus>(workspacePath(workspaceId, "system")),
        apiRequest<readonly AuditEntry[]>(
          workspacePath(workspaceId, "audit?limit=100"),
        ),
        apiRequest<readonly RateLimitBucket[]>(
          workspacePath(workspaceId, "system/rate-limits"),
        ),
      ]);
      setStatus(nextStatus);
      setAudit(nextAudit);
      setRateLimits(nextRateLimits);
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Systemstatus konnte nicht geladen werden.",
      );
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
    return subscribeWorkspaceRefresh(() => void load());
  }, [load]);

  return (
    <>
      <PageHeader
        eyebrow="OPERATIONS & AUDIT"
        title="System"
        description="Queues, Medienstatus, Quotas und revisionsfähige Benutzer-/Worker-Aktionen."
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {status === null || audit === null || rateLimits === null ? (
        <LoadingPanel />
      ) : (
        <>
          <section className="system-health-grid">
            <article className="panel health-card">
              <span className="live-dot" />
              <div>
                <small>Event Pipeline</small>
                <strong>
                  {formatNumber(
                    Object.values(status.outbox).reduce(
                      (sum, value) => sum + value,
                      0,
                    ),
                  )}{" "}
                  Events
                </strong>
                <p>Letztes Ereignis {formatDate(status.lastEventAt)}</p>
              </div>
              <StatusBadge value="HEALTHY" />
            </article>
            <article className="panel health-card">
              <span
                className={
                  status.publishingFailed > 0
                    ? "health-dot warning"
                    : "health-dot"
                }
              />
              <div>
                <small>Publishing</small>
                <strong>{status.publishingQueued} aktiv</strong>
                <p>{status.publishingFailed} fehlgeschlagen</p>
              </div>
            </article>
            <article className="panel health-card">
              <span
                className={
                  status.mediaFailed > 0 ? "health-dot warning" : "health-dot"
                }
              />
              <div>
                <small>Media</small>
                <strong>{status.mediaProcessing} in Arbeit</strong>
                <p>{status.mediaFailed} abgelehnt</p>
              </div>
            </article>
            <article className="panel health-card">
              <span
                className={
                  status.expiringRateLimits > 0
                    ? "health-dot warning"
                    : "health-dot"
                }
              />
              <div>
                <small>Rate Limits</small>
                <strong>{status.expiringRateLimits} kritisch</strong>
                <p>Deployment- und Account-Buckets</p>
              </div>
            </article>
          </section>
          <section className="panel table-panel system-quota-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">QUOTA BUDGETS</p>
                <h2>Provider-Limits</h2>
              </div>
              <span className="count-badge">{rateLimits.length}</span>
            </div>
            <div className="operations-table">
              <div className="operations-table-head">
                <span>Plattform / Account</span>
                <span>Bucket</span>
                <span>Verbleibend</span>
                <span>Limit</span>
                <span>Reset</span>
              </div>
              {rateLimits.length === 0 ? (
                <p className="muted table-empty">
                  Noch keine Provider-Quota beobachtet. Der erste
                  reservierungspflichtige Aufruf erzeugt einen Snapshot.
                </p>
              ) : (
                rateLimits.map((bucket) => (
                  <div className="operations-table-row" key={bucket.id}>
                    <strong>
                      {bucket.platform.toUpperCase()}
                      <small>{bucket.accountDisplayName ?? "Deployment"}</small>
                    </strong>
                    <span>
                      {bucket.quotaType}
                      <small>{bucket.source}</small>
                    </span>
                    <span>{bucket.remaining ?? "—"}</span>
                    <span>{bucket.limit ?? "—"}</span>
                    <span>{formatDate(bucket.resetAt)}</span>
                  </div>
                ))
              )}
            </div>
          </section>
          <section className="panel table-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">AUDIT TRAIL</p>
                <h2>Letzte Aktionen</h2>
              </div>
              <span className="count-badge">{audit.length}</span>
            </div>
            <div className="audit-list">
              {audit.length === 0 ? (
                <p className="muted">Noch keine Audit-Einträge.</p>
              ) : (
                audit.map((entry) => (
                  <article key={entry.id}>
                    <span className="audit-avatar">
                      {(entry.actorName ?? entry.actorType).slice(0, 1)}
                    </span>
                    <div>
                      <strong>{entry.action}</strong>
                      <p>
                        {entry.actorName ?? entry.actorType} ·{" "}
                        {entry.resourceType}
                        {entry.reason === null ? "" : ` · ${entry.reason}`}
                      </p>
                      <small>
                        {formatDate(entry.occurredAt)} · Correlation{" "}
                        {entry.correlationId.slice(0, 12)}
                      </small>
                    </div>
                  </article>
                ))
              )}
            </div>
          </section>
        </>
      )}
    </>
  );
}
