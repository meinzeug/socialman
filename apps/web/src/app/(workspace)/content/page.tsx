"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import {
  EmptyState,
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
  formatDate,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type { ContentItem, PublishingJob } from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

export default function ContentPage() {
  const { workspaceId } = useAuth();
  const [items, setItems] = useState<readonly ContentItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    try {
      setItems(
        await apiRequest<readonly ContentItem[]>(
          workspacePath(workspaceId, "content?limit=100"),
        ),
      );
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Content konnte nicht geladen werden.",
      );
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
    return subscribeWorkspaceRefresh(() => void load());
  }, [load]);

  async function publish(item: ContentItem): Promise<void> {
    if (workspaceId === null) return;
    setPublishing(item.id);
    setNotice(null);
    try {
      const job = await apiRequest<PublishingJob>(
        workspacePath(workspaceId, `content/${item.id}/publish`),
        { method: "POST", body: "{}" },
      );
      setNotice(
        `Publishing-Job ${job.id.slice(0, 8)} wurde sicher eingereiht.`,
      );
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Publishing konnte nicht gestartet werden.",
      );
    } finally {
      setPublishing(null);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="CONTENT LIBRARY"
        title="Content"
        description="Master-Inhalte und account-spezifische Varianten an einem Ort."
        action={
          <Link className="primary-button" href="/create">
            ＋ Neuer Content
          </Link>
        }
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {notice === null ? null : (
        <div className="success-banner">✓ {notice}</div>
      )}
      {items === null ? (
        <LoadingPanel />
      ) : items.length === 0 ? (
        <EmptyState
          title="Noch kein Content"
          text="Erstelle deinen ersten Master-Post und verteile ihn über den Mock-Workflow."
          action={
            <Link href="/create" className="primary-button">
              Content erstellen
            </Link>
          }
        />
      ) : (
        <section className="panel table-panel">
          <div className="table-toolbar">
            <div className="filter-tabs">
              <button className="active" type="button">
                Alle <span>{items.length}</span>
              </button>
              <button type="button">Entwürfe</button>
              <button type="button">Geplant</button>
              <button type="button">Veröffentlicht</button>
            </div>
            <button type="button" className="secondary-button">
              Filter
            </button>
          </div>
          <div className="content-table" role="table">
            <div className="content-table-head" role="row">
              <span>Content</span>
              <span>Varianten</span>
              <span>Status</span>
              <span>Aktualisiert</span>
              <span />
            </div>
            {items.map((item) => (
              <article className="content-row" role="row" key={item.id}>
                <div className="content-identity">
                  <div className="content-thumb">
                    {item.variants[0]?.kind === "VIDEO" ||
                    item.variants[0]?.kind === "SHORT"
                      ? "▶"
                      : "Aa"}
                  </div>
                  <span>
                    <strong>{item.title ?? "Ohne Titel"}</strong>
                    <small>
                      {item.brandName} · {item.text || "Kein Master-Text"}
                    </small>
                  </span>
                </div>
                <div className="variant-stack">
                  {item.variants.slice(0, 4).map((variant) => (
                    <span key={variant.id} title={variant.accountDisplayName}>
                      {variant.platform.slice(0, 2).toUpperCase()}
                    </span>
                  ))}
                  <small>{item.variants.length} Ziele</small>
                </div>
                <StatusBadge value={item.status} />
                <span className="table-date">{formatDate(item.updatedAt)}</span>
                <button
                  className="secondary-button compact"
                  type="button"
                  onClick={() => void publish(item)}
                  disabled={
                    publishing === item.id || item.variants.length === 0
                  }
                >
                  {publishing === item.id ? "Wird geplant …" : "Publish"}
                </button>
              </article>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
