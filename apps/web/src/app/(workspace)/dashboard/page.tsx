"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
  formatDate,
  formatNumber,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type { DashboardData } from "../../../lib/types";
import { useAuth } from "../../providers";

const metricDefinitions = [
  {
    key: "connectedAccounts",
    label: "Connected Accounts",
    hint: "Alle Systeme stabil",
    tone: "mint",
    symbol: "◎",
  },
  {
    key: "postsToday",
    label: "Posts heute",
    hint: "Plattformübergreifend",
    tone: "blue",
    symbol: "↗",
  },
  {
    key: "scheduledPosts",
    label: "Geplant",
    hint: "Nächste 24 Stunden",
    tone: "violet",
    symbol: "◷",
  },
  {
    key: "unansweredComments",
    label: "Unbeantwortet",
    hint: "Community Inbox",
    tone: "amber",
    symbol: "◇",
  },
] as const;

export default function DashboardPage() {
  const { workspaceId, session } = useAuth();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (workspaceId === null) return;
    let active = true;
    const load = async (): Promise<void> => {
      try {
        const result = await apiRequest<DashboardData>(
          workspacePath(workspaceId, "dashboard"),
        );
        if (active) {
          setData(result);
          setError(null);
        }
      } catch (requestError) {
        if (active)
          setError(
            requestError instanceof Error
              ? requestError.message
              : "Dashboard konnte nicht geladen werden.",
          );
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 10_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [workspaceId]);

  const firstName = session?.user.displayName.split(" ")[0] ?? "dort";

  return (
    <>
      <PageHeader
        eyebrow="OVERVIEW"
        title={`Guten Tag, ${firstName}.`}
        description="Das passiert gerade in deinem Social-Media-System."
        action={
          <Link className="primary-button" href="/create">
            <span>＋</span> Content erstellen
          </Link>
        }
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {data === null ? (
        <LoadingPanel />
      ) : (
        <>
          <section className="metric-grid" aria-label="Kennzahlen">
            {metricDefinitions.map((metric) => (
              <article className="metric-card" key={metric.key}>
                <div className={`metric-icon metric-${metric.tone}`}>
                  {metric.symbol}
                </div>
                <div>
                  <span>{metric.label}</span>
                  <strong>{formatNumber(data[metric.key])}</strong>
                  <small>{metric.hint}</small>
                </div>
              </article>
            ))}
          </section>

          <section className="dashboard-grid">
            <article className="panel activity-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">LIVE OPERATIONS</p>
                  <h2>Publishing-Aktivität</h2>
                </div>
                <Link href="/content">Alle anzeigen →</Link>
              </div>
              {data.recentJobs.length === 0 ? (
                <p className="muted">Noch keine Publishing-Jobs vorhanden.</p>
              ) : (
                <div className="job-list">
                  {data.recentJobs.map((job) => (
                    <div className="job-row" key={job.id}>
                      <div className="job-platform">
                        {job.targets[0]?.platform.slice(0, 2).toUpperCase() ??
                          "SM"}
                      </div>
                      <div className="job-main">
                        <strong>Publishing Job</strong>
                        <span>
                          {job.targets
                            .map((target) => target.accountDisplayName)
                            .join(", ")}
                        </span>
                      </div>
                      <span className="job-time">
                        {formatDate(job.updatedAt)}
                      </span>
                      <StatusBadge value={job.status} />
                    </div>
                  ))}
                </div>
              )}
            </article>

            <aside className="panel attention-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">ACTION CENTER</p>
                  <h2>Aufmerksamkeit</h2>
                </div>
                <span className="count-badge">
                  {data.failedPublishingTargets +
                    data.moderationQueue +
                    data.accountProblems}
                </span>
              </div>
              <Link className="attention-row" href="/content">
                <span className="attention-icon danger">!</span>
                <span>
                  <strong>
                    {formatNumber(data.failedPublishingTargets)} fehlgeschlagene
                    Uploads
                  </strong>
                  <small>Publishing prüfen und erneut versuchen</small>
                </span>
                <b>›</b>
              </Link>
              <div className="attention-row disabled">
                <span className="attention-icon warning">◇</span>
                <span>
                  <strong>
                    {formatNumber(data.moderationQueue)} Moderationsfälle
                  </strong>
                  <small>Inbox-Modul folgt im nächsten Release-Gate</small>
                </span>
                <b>›</b>
              </div>
              <Link className="attention-row" href="/accounts">
                <span className="attention-icon info">◎</span>
                <span>
                  <strong>
                    {formatNumber(data.accountProblems)} Account-Probleme
                  </strong>
                  <small>Verbindungen und Capabilities prüfen</small>
                </span>
                <b>›</b>
              </Link>
            </aside>
          </section>

          <section className="panel system-strip">
            <div>
              <span className="live-dot" />
              <span>
                <strong>Systemstatus</strong>
                <small>API verbunden · Demo Mode aktiv</small>
              </span>
            </div>
            <div className="system-stat">
              <small>Neue Kommentare</small>
              <strong>{formatNumber(data.newComments)}</strong>
            </div>
            <div className="system-stat">
              <small>Benachrichtigungen</small>
              <strong>{formatNumber(data.unreadNotifications)}</strong>
            </div>
            <Link href="/accounts">System öffnen →</Link>
          </section>
        </>
      )}
    </>
  );
}
