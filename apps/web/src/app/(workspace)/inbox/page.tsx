"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
  formatDate,
} from "../../../components/ui";
import {
  apiRequest,
  createIdempotencyKey,
  workspacePath,
} from "../../../lib/api";
import type {
  BulkModerationAction,
  BulkModerationPreview,
  BulkModerationResult,
  ModerationAction,
  UnifiedComment,
} from "../../../lib/types";
import type { AIAnalysisRequest } from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

export default function InboxPage() {
  const { workspaceId } = useAuth();
  const [comments, setComments] = useState<readonly UnifiedComment[] | null>(
    null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [query, setQuery] = useState("");
  const [unanswered, setUnanswered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    const parameters = new URLSearchParams({ limit: "100" });
    if (unanswered) parameters.set("unanswered", "true");
    if (query.trim().length > 0) parameters.set("q", query.trim());
    try {
      const result = await apiRequest<readonly UnifiedComment[]>(
        workspacePath(workspaceId, `comments?${parameters.toString()}`),
      );
      setComments(result);
      setSelectedIds((current) =>
        current.filter((id) => result.some((comment) => comment.id === id)),
      );
      setSelectedId((current) =>
        current !== null && result.some((comment) => comment.id === current)
          ? current
          : (result[0]?.id ?? null),
      );
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Inbox konnte nicht geladen werden.",
      );
    }
  }, [query, unanswered, workspaceId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 250);
    const unsubscribe = subscribeWorkspaceRefresh(() => void load());
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [load]);

  const selected = useMemo(
    () => comments?.find((comment) => comment.id === selectedId) ?? null,
    [comments, selectedId],
  );
  const selectedComments = useMemo(
    () => comments?.filter((comment) => selectedIds.includes(comment.id)) ?? [],
    [comments, selectedIds],
  );
  const allVisibleSelected =
    comments !== null &&
    comments.length > 0 &&
    selectedIds.length === comments.length;

  useEffect(() => {
    setReplyText(selected?.analysis?.suggestedReply ?? "");
  }, [selected?.id, selected?.analysis?.suggestedReply]);

  async function moderate(
    action: "IGNORE" | "REPLY" | "FLAG" | "HIDE" | "DELETE",
  ): Promise<void> {
    if (workspaceId === null || selected === null) return;
    setWorking(true);
    try {
      await apiRequest<ModerationAction>(
        workspacePath(workspaceId, `comments/${selected.id}/moderation`),
        {
          method: "POST",
          headers: { "Idempotency-Key": createIdempotencyKey("moderation") },
          body: JSON.stringify({
            action,
            reason: "Manual decision in Unified Inbox",
            ...(action === "REPLY" ? { text: replyText.trim() } : {}),
          }),
        },
      );
      setNotice(
        action === "REPLY"
          ? "Antwort wurde geprüft und zur Plattformausführung eingereiht."
          : "Moderationsentscheidung wurde gespeichert.",
      );
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Moderation konnte nicht ausgeführt werden.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function analyze(): Promise<void> {
    if (workspaceId === null || selected === null) return;
    setWorking(true);
    setNotice(null);
    try {
      const analysis = await apiRequest<AIAnalysisRequest>(
        workspacePath(workspaceId, `comments/${selected.id}/analyze`),
        { method: "POST", body: "{}" },
      );
      setNotice(
        analysis.status === "COMPLETED"
          ? "Die aktuelle Analyse wurde geladen."
          : "Die Analyse wurde sicher eingereiht und erscheint nach der Worker-Verarbeitung.",
      );
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "KI-Analyse konnte nicht gestartet werden.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function bulk(action: BulkModerationAction): Promise<void> {
    if (workspaceId === null || selectedIds.length === 0) return;
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const preview = await apiRequest<BulkModerationPreview>(
        workspacePath(workspaceId, "comments/bulk/preview"),
        {
          method: "POST",
          body: JSON.stringify({
            commentIds: selectedIds,
            action,
            reason: `Human-confirmed bulk ${action.toLowerCase()}`,
          }),
        },
      );
      const allowed = preview.items.filter((item) => item.allowed).length;
      const blocked = preview.items.length - allowed;
      if (
        !window.confirm(
          `${String(allowed)} Aktion(en) ausführen${blocked > 0 ? `, ${String(blocked)} nicht unterstützt` : ""}? Die Vorschau läuft um ${formatDate(preview.expiresAt)} ab.`,
        )
      ) {
        return;
      }
      const result = await apiRequest<readonly BulkModerationResult[]>(
        workspacePath(workspaceId, "comments/bulk/execute"),
        {
          method: "POST",
          headers: {
            "Idempotency-Key": createIdempotencyKey("bulk-moderation"),
          },
          body: JSON.stringify({ previewToken: preview.token }),
        },
      );
      const completed = result.filter(
        (item) => item.status === "COMPLETED" || item.status === "QUEUED",
      ).length;
      const skipped = result.length - completed;
      setNotice(
        `${String(completed)} Bulk-Aktion(en) übernommen${skipped > 0 ? `, ${String(skipped)} übersprungen/fehlgeschlagen` : ""}.`,
      );
      setSelectedIds([]);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Bulk-Moderation konnte nicht ausgeführt werden.",
      );
    } finally {
      setWorking(false);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="ONE INBOX → ALL COMMUNITIES"
        title="Unified Inbox"
        description="Kommentare aller verbundenen Accounts lesen, filtern und moderieren."
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {notice === null ? null : (
        <div className="success-banner">✓ {notice}</div>
      )}
      {comments === null ? (
        <LoadingPanel />
      ) : (
        <section className="panel inbox-shell">
          <div className="inbox-list-pane">
            <div className="inbox-tools">
              <label>
                <span>⌕</span>
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Kommentare durchsuchen …"
                />
              </label>
              <button
                type="button"
                className={unanswered ? "active" : ""}
                onClick={() => setUnanswered((value) => !value)}
              >
                Unbeantwortet
              </button>
            </div>
            <div className="inbox-count">
              <label>
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  aria-label="Alle sichtbaren Kommentare auswählen"
                  onChange={() =>
                    setSelectedIds(
                      allVisibleSelected
                        ? []
                        : comments.map((comment) => comment.id),
                    )
                  }
                />
                {comments.length} Kommentare
              </label>
              <span>{selectedIds.length} ausgewählt</span>
            </div>
            {selectedIds.length === 0 ? null : (
              <div
                className="inbox-bulk-bar"
                role="toolbar"
                aria-label="Bulk-Aktionen"
              >
                <button
                  type="button"
                  disabled={working}
                  onClick={() => void bulk("ANALYZE")}
                >
                  KI analysieren
                </button>
                <button
                  type="button"
                  disabled={working}
                  onClick={() => void bulk("FLAG")}
                >
                  Markieren
                </button>
                <button
                  type="button"
                  disabled={working}
                  onClick={() => void bulk("IGNORE")}
                >
                  Ignorieren
                </button>
                {selectedComments.every(
                  (comment) => comment.capabilities.hide,
                ) ? (
                  <button
                    type="button"
                    className="warning-button"
                    disabled={working}
                    onClick={() => void bulk("HIDE")}
                  >
                    Verbergen
                  </button>
                ) : null}
                {selectedComments.every(
                  (comment) => comment.capabilities.delete,
                ) ? (
                  <button
                    type="button"
                    className="danger-button"
                    disabled={working}
                    onClick={() => void bulk("DELETE")}
                  >
                    Löschen
                  </button>
                ) : null}
              </div>
            )}
            <div className="comment-list">
              {comments.map((comment) => (
                <div className="comment-list-item" key={comment.id}>
                  <label className="comment-selector">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(comment.id)}
                      aria-label={`Kommentar von ${comment.authorName} auswählen`}
                      onChange={() =>
                        setSelectedIds((current) =>
                          current.includes(comment.id)
                            ? current.filter((id) => id !== comment.id)
                            : [...current, comment.id],
                        )
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className={comment.id === selectedId ? "active" : ""}
                    onClick={() => setSelectedId(comment.id)}
                  >
                    <span className="platform-avatar">
                      {comment.platform.slice(0, 2).toUpperCase()}
                    </span>
                    <span className="comment-preview">
                      <span>
                        <strong>{comment.authorName}</strong>
                        <small>{formatDate(comment.publishedAt)}</small>
                      </span>
                      <b>{comment.accountDisplayName}</b>
                      <p>{comment.text}</p>
                      <span className="comment-flags">
                        {comment.needsReview ? <em>Review</em> : null}
                        {comment.answered ? <em>Beantwortet</em> : null}
                        {comment.analysis?.classifications
                          .slice(0, 2)
                          .map((value) => (
                            <em key={value}>{value}</em>
                          ))}
                      </span>
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div className="inbox-detail-pane">
            {selected === null ? (
              <p className="muted">Wähle einen Kommentar aus.</p>
            ) : (
              <>
                <header className="comment-detail-head">
                  <span className="platform-avatar large">
                    {selected.platform.slice(0, 2).toUpperCase()}
                  </span>
                  <div>
                    <h2>{selected.authorName}</h2>
                    <p>
                      {selected.accountDisplayName} ·{" "}
                      {formatDate(selected.publishedAt)}
                    </p>
                  </div>
                  <StatusBadge value={selected.status} />
                </header>
                <div className="comment-body">
                  <p>{selected.text}</p>
                  <span>♡ {selected.likeCount ?? 0}</span>
                </div>
                {selected.analysis === null ? (
                  <div className="analysis-card empty-analysis">
                    <span>
                      Für diesen Kommentar liegt noch keine KI-Analyse vor.
                    </span>
                    <button
                      type="button"
                      className="secondary-button compact"
                      disabled={working}
                      onClick={() => void analyze()}
                    >
                      KI analysieren
                    </button>
                  </div>
                ) : (
                  <div className="analysis-card">
                    <div>
                      <p className="eyebrow">AI ANALYSIS</p>
                      <strong>
                        {selected.analysis.classifications.join(" · ")}
                      </strong>
                    </div>
                    <div className="score-row">
                      <span>
                        Toxizität{" "}
                        <b>
                          {Math.round((selected.analysis.toxicity ?? 0) * 100)}%
                        </b>
                      </span>
                      <span>
                        Spam{" "}
                        <b>
                          {Math.round(
                            (selected.analysis.spamProbability ?? 0) * 100,
                          )}
                          %
                        </b>
                      </span>
                      <span>
                        Confidence{" "}
                        <b>
                          {Math.round(
                            (selected.analysis.confidence ?? 0) * 100,
                          )}
                          %
                        </b>
                      </span>
                    </div>
                    <p>
                      Empfehlung:{" "}
                      <strong>
                        {selected.analysis.recommendedAction ?? "REVIEW"}
                      </strong>
                    </p>
                  </div>
                )}
                {selected.capabilities.reply ? (
                  <div className="reply-composer">
                    <label htmlFor="inbox-reply">Antwort</label>
                    <textarea
                      id="inbox-reply"
                      value={replyText}
                      onChange={(event) => setReplyText(event.target.value)}
                      maxLength={2000}
                      rows={4}
                      placeholder="Antwort verfassen oder KI-Vorschlag bearbeiten …"
                    />
                    <div>
                      <small>{replyText.length}/2000 Zeichen</small>
                      <button
                        type="button"
                        className="primary-button compact"
                        disabled={working || replyText.trim().length === 0}
                        onClick={() => void moderate("REPLY")}
                      >
                        Antworten
                      </button>
                    </div>
                  </div>
                ) : null}
                <div className="moderation-buttons">
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={working}
                    onClick={() => void moderate("IGNORE")}
                  >
                    Ignorieren
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={working}
                    onClick={() => void moderate("FLAG")}
                  >
                    Markieren
                  </button>
                  {selected.capabilities.hide ? (
                    <button
                      type="button"
                      className="secondary-button warning-button"
                      disabled={working}
                      onClick={() => void moderate("HIDE")}
                    >
                      Verbergen
                    </button>
                  ) : null}
                  {selected.capabilities.delete ? (
                    <button
                      type="button"
                      className="secondary-button danger-button"
                      disabled={working}
                      onClick={() => void moderate("DELETE")}
                    >
                      Löschen
                    </button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </section>
      )}
    </>
  );
}
