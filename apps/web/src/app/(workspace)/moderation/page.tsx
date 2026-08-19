"use client";

import { useCallback, useEffect, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  formatDate,
} from "../../../components/ui";
import {
  apiRequest,
  createIdempotencyKey,
  workspacePath,
} from "../../../lib/api";
import type { ModerationAction, UnifiedComment } from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

export default function ModerationPage() {
  const { workspaceId } = useAuth();
  const [comments, setComments] = useState<readonly UnifiedComment[] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    try {
      setComments(
        await apiRequest<readonly UnifiedComment[]>(
          workspacePath(workspaceId, "comments?needsReview=true&limit=100"),
        ),
      );
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Moderationsqueue konnte nicht geladen werden.",
      );
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
    return subscribeWorkspaceRefresh(() => void load());
  }, [load]);

  async function decide(
    comment: UnifiedComment,
    action: "IGNORE" | "HIDE" | "DELETE",
  ): Promise<void> {
    if (workspaceId === null) return;
    setWorking(comment.id);
    try {
      await apiRequest<ModerationAction>(
        workspacePath(workspaceId, `comments/${comment.id}/moderation`),
        {
          method: "POST",
          headers: { "Idempotency-Key": createIdempotencyKey("moderation") },
          body: JSON.stringify({
            action,
            reason: `Human-confirmed ${action.toLowerCase()}`,
          }),
        },
      );
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Entscheidung konnte nicht gespeichert werden.",
      );
    } finally {
      setWorking(null);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="HUMAN IN THE LOOP"
        title="AI Moderation Queue"
        description="Jede Aktion bleibt capability-bewusst, nachvollziehbar und unter menschlicher Kontrolle."
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {comments === null ? (
        <LoadingPanel />
      ) : (
        <section className="moderation-grid">
          {comments.map((comment) => (
            <article className="panel moderation-card" key={comment.id}>
              <header>
                <span className="platform-avatar">
                  {comment.platform.slice(0, 2).toUpperCase()}
                </span>
                <span>
                  <strong>{comment.accountDisplayName}</strong>
                  <small>
                    {comment.authorName} · {formatDate(comment.publishedAt)}
                  </small>
                </span>
                <span className="review-pill">Review</span>
              </header>
              <blockquote>“{comment.text}”</blockquote>
              <div className="moderation-analysis">
                <div>
                  <p className="eyebrow">AI CLASSIFICATION</p>
                  <strong>
                    {comment.analysis?.classifications.join(" · ") ??
                      "MANUELLE PRÜFUNG"}
                  </strong>
                </div>
                <span>
                  {Math.round((comment.analysis?.confidence ?? 0) * 100)}%
                </span>
              </div>
              <div className="score-row">
                <span>
                  Toxicity{" "}
                  <b>{Math.round((comment.analysis?.toxicity ?? 0) * 100)}%</b>
                </span>
                <span>
                  Spam{" "}
                  <b>
                    {Math.round((comment.analysis?.spamProbability ?? 0) * 100)}
                    %
                  </b>
                </span>
              </div>
              <footer>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={working === comment.id}
                  onClick={() => void decide(comment, "IGNORE")}
                >
                  Ignorieren
                </button>
                {comment.capabilities.hide ? (
                  <button
                    type="button"
                    className="secondary-button warning-button"
                    disabled={working === comment.id}
                    onClick={() => void decide(comment, "HIDE")}
                  >
                    Verbergen
                  </button>
                ) : null}
                {comment.capabilities.delete ? (
                  <button
                    type="button"
                    className="secondary-button danger-button"
                    disabled={working === comment.id}
                    onClick={() => void decide(comment, "DELETE")}
                  >
                    Löschen
                  </button>
                ) : null}
              </footer>
            </article>
          ))}
        </section>
      )}
    </>
  );
}
