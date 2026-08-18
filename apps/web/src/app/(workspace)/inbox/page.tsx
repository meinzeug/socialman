"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
  formatDate,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type { ModerationAction, UnifiedComment } from "../../../lib/types";
import { useAuth } from "../../providers";

export default function InboxPage() {
  const { workspaceId } = useAuth();
  const [comments, setComments] = useState<readonly UnifiedComment[] | null>(
    null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [unanswered, setUnanswered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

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
    return () => window.clearTimeout(timer);
  }, [load]);

  const selected = useMemo(
    () => comments?.find((comment) => comment.id === selectedId) ?? null,
    [comments, selectedId],
  );

  async function moderate(
    action: "IGNORE" | "FLAG" | "HIDE" | "DELETE",
  ): Promise<void> {
    if (workspaceId === null || selected === null) return;
    setWorking(true);
    try {
      await apiRequest<ModerationAction>(
        workspacePath(workspaceId, `comments/${selected.id}/moderation`),
        {
          method: "POST",
          body: JSON.stringify({
            action,
            reason: "Manual decision in Unified Inbox",
          }),
        },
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

  return (
    <>
      <PageHeader
        eyebrow="ONE INBOX → ALL COMMUNITIES"
        title="Unified Inbox"
        description="Kommentare aller verbundenen Accounts lesen, filtern und moderieren."
      />
      {error === null ? null : <ErrorBanner message={error} />}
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
            <div className="inbox-count">{comments.length} Kommentare</div>
            <div className="comment-list">
              {comments.map((comment) => (
                <button
                  type="button"
                  className={comment.id === selectedId ? "active" : ""}
                  key={comment.id}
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
                  <div className="analysis-card muted">
                    Für diesen Kommentar liegt noch keine KI-Analyse vor.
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
