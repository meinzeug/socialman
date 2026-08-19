"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  EmptyState,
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
import type { ContentItem, PublishingJob } from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

type StatusFilter = "ALL" | ContentItem["status"];

interface EditableVariant {
  readonly id: string;
  readonly expectedVersion: number;
  readonly platform: string;
  readonly accountDisplayName: string;
  readonly kind: string;
  readonly title: string;
  readonly text: string;
  readonly platformFields: string;
}

interface ContentEditor {
  readonly id: string;
  readonly expectedVersion: number;
  readonly title: string;
  readonly text: string;
  readonly variants: readonly EditableVariant[];
  readonly scheduledLocal: string;
  readonly requestedZone: string;
}

function editorFor(item: ContentItem): ContentEditor {
  return {
    id: item.id,
    expectedVersion: item.version,
    title: item.title ?? "",
    text: item.text,
    variants: item.variants.map((variant) => ({
      id: variant.id,
      expectedVersion: variant.version,
      platform: variant.platform,
      accountDisplayName: variant.accountDisplayName,
      kind: variant.kind,
      title: variant.title ?? "",
      text: variant.text,
      platformFields: JSON.stringify(variant.platformFields, null, 2),
    })),
    scheduledLocal: "",
    requestedZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  };
}

function parsePlatformFields(value: string): Readonly<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new Error("Plattformfelder müssen gültiges JSON sein.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Plattformfelder müssen ein JSON-Objekt sein.");
  }
  return parsed as Readonly<Record<string, unknown>>;
}

export default function ContentPage() {
  const { workspaceId } = useAuth();
  const [items, setItems] = useState<readonly ContentItem[] | null>(null);
  const [jobs, setJobs] = useState<readonly PublishingJob[] | null>(null);
  const [filter, setFilter] = useState<StatusFilter>("ALL");
  const [editor, setEditor] = useState<ContentEditor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [targetCommand, setTargetCommand] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    try {
      const [contentItems, publishingJobs] = await Promise.all([
        apiRequest<readonly ContentItem[]>(
          workspacePath(workspaceId, "content?limit=100"),
        ),
        apiRequest<readonly PublishingJob[]>(
          workspacePath(workspaceId, "publishing?limit=30"),
        ),
      ]);
      setItems(contentItems);
      setJobs(publishingJobs);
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

  const filtered = useMemo(
    () =>
      items?.filter((item) => filter === "ALL" || item.status === filter) ?? [],
    [filter, items],
  );

  const saveDraft = async (): Promise<ContentItem | null> => {
    if (workspaceId === null || editor === null) return null;
    setSaving(true);
    setError(null);
    try {
      const updated = await apiRequest<ContentItem>(
        workspacePath(workspaceId, `content/${editor.id}`),
        {
          method: "PATCH",
          body: JSON.stringify({
            expectedVersion: editor.expectedVersion,
            title: editor.title.trim() || null,
            text: editor.text,
            variants: editor.variants.map((variant) => ({
              id: variant.id,
              expectedVersion: variant.expectedVersion,
              title: variant.title.trim() || null,
              text: variant.text,
              platformFields: parsePlatformFields(variant.platformFields),
            })),
          }),
        },
      );
      setEditor(editorFor(updated));
      setNotice("Master und Plattformvarianten wurden atomar gespeichert.");
      await load();
      return updated;
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Content konnte nicht gespeichert werden.",
      );
      return null;
    } finally {
      setSaving(false);
    }
  };

  const publish = async (
    item: ContentItem,
    schedule?: { readonly scheduledAt: string; readonly requestedZone: string },
  ): Promise<void> => {
    if (workspaceId === null) return;
    setPublishing(item.id);
    setNotice(null);
    setError(null);
    try {
      const job = await apiRequest<PublishingJob>(
        workspacePath(workspaceId, `content/${item.id}/publish`),
        {
          method: "POST",
          headers: { "Idempotency-Key": createIdempotencyKey("publish") },
          body: JSON.stringify(schedule ?? {}),
        },
      );
      setNotice(
        schedule === undefined
          ? `Publishing-Job ${job.id.slice(0, 8)} wurde sicher eingereiht.`
          : `Publishing-Job ${job.id.slice(0, 8)} wurde für ${formatDate(job.scheduledAt)} geplant.`,
      );
      setEditor(null);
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
  };

  const saveAndPublish = async (scheduled: boolean): Promise<void> => {
    if (editor === null) return;
    if (scheduled && editor.scheduledLocal === "") {
      setError("Wähle einen zukünftigen Veröffentlichungszeitpunkt.");
      return;
    }
    const scheduledDate = scheduled ? new Date(editor.scheduledLocal) : null;
    if (
      scheduledDate !== null &&
      (!Number.isFinite(scheduledDate.getTime()) ||
        scheduledDate.getTime() <= Date.now())
    ) {
      setError("Die Planzeit muss gültig sein und in der Zukunft liegen.");
      return;
    }
    if (scheduled && editor.requestedZone.trim() === "") {
      setError("Für geplante Posts ist eine IANA-Zeitzone erforderlich.");
      return;
    }
    const updated = await saveDraft();
    if (updated === null) return;
    await publish(
      updated,
      scheduled
        ? {
            scheduledAt: scheduledDate?.toISOString() ?? "",
            requestedZone: editor.requestedZone,
          }
        : undefined,
    );
  };

  const updateVariant = (
    variantId: string,
    change: (variant: EditableVariant) => EditableVariant,
  ): void => {
    if (editor === null) return;
    setEditor({
      ...editor,
      variants: editor.variants.map((variant) =>
        variant.id === variantId ? change(variant) : variant,
      ),
    });
  };

  const runTargetCommand = async (
    jobId: string,
    targetId: string,
    command: "retry" | "cancel",
  ): Promise<void> => {
    if (workspaceId === null) return;
    if (
      command === "cancel" &&
      !window.confirm(
        "Dieses noch nicht gestartete Publishing-Ziel wirklich abbrechen?",
      )
    ) {
      return;
    }
    const commandKey = `${command}:${targetId}`;
    setTargetCommand(commandKey);
    setError(null);
    setNotice(null);
    try {
      await apiRequest<PublishingJob>(
        workspacePath(
          workspaceId,
          `publishing/${jobId}/targets/${targetId}/${command}`,
        ),
        {
          method: "POST",
          headers: {
            "Idempotency-Key": createIdempotencyKey(
              `publishing-target-${command}`,
            ),
          },
        },
      );
      setNotice(
        command === "retry"
          ? "Das fehlgeschlagene Ziel wurde mit einem begrenzten neuen Versuch eingereiht."
          : "Das Publishing-Ziel wurde vor dem Provider-Aufruf abgebrochen.",
      );
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Publishing-Aktion konnte nicht ausgeführt werden.",
      );
    } finally {
      setTargetCommand(null);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="CONTENT LIBRARY"
        title="Content"
        description="Master-Inhalte, account-spezifische Varianten und Zeitplanung an einem Ort."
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
      {editor === null ? null : (
        <section className="panel content-editor-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">MASTER + VARIANTS</p>
              <h2>Content bearbeiten</h2>
            </div>
            <button
              type="button"
              className="secondary-button compact"
              disabled={saving || publishing !== null}
              onClick={() => setEditor(null)}
            >
              Schließen
            </button>
          </div>
          <div className="content-master-editor">
            <label className="field">
              <span>Master-Titel</span>
              <input
                value={editor.title}
                maxLength={500}
                onChange={(event) =>
                  setEditor({ ...editor, title: event.target.value })
                }
              />
            </label>
            <label className="field">
              <span>Master-Text</span>
              <textarea
                value={editor.text}
                rows={5}
                maxLength={100_000}
                onChange={(event) =>
                  setEditor({ ...editor, text: event.target.value })
                }
              />
            </label>
          </div>
          <div className="content-variant-editor-grid">
            {editor.variants.map((variant) => (
              <article className="content-variant-editor" key={variant.id}>
                <header>
                  <span>{variant.platform.slice(0, 2).toUpperCase()}</span>
                  <div>
                    <strong>{variant.accountDisplayName}</strong>
                    <small>
                      {variant.platform} · {variant.kind}
                    </small>
                  </div>
                </header>
                <label className="field">
                  <span>Plattformtitel</span>
                  <input
                    value={variant.title}
                    maxLength={500}
                    onChange={(event) =>
                      updateVariant(variant.id, (current) => ({
                        ...current,
                        title: event.target.value,
                      }))
                    }
                  />
                </label>
                <label className="field">
                  <span>Caption / Beschreibung</span>
                  <textarea
                    value={variant.text}
                    rows={6}
                    maxLength={100_000}
                    onChange={(event) =>
                      updateVariant(variant.id, (current) => ({
                        ...current,
                        text: event.target.value,
                      }))
                    }
                  />
                </label>
                <details>
                  <summary>Erweiterte Plattformfelder</summary>
                  <label className="field">
                    <span>JSON-Objekt</span>
                    <textarea
                      value={variant.platformFields}
                      rows={5}
                      spellCheck={false}
                      onChange={(event) =>
                        updateVariant(variant.id, (current) => ({
                          ...current,
                          platformFields: event.target.value,
                        }))
                      }
                    />
                  </label>
                </details>
              </article>
            ))}
          </div>
          <div className="content-editor-footer">
            <div className="content-schedule-fields">
              <label className="field">
                <span>Planzeit</span>
                <input
                  type="datetime-local"
                  value={editor.scheduledLocal}
                  onChange={(event) =>
                    setEditor({
                      ...editor,
                      scheduledLocal: event.target.value,
                    })
                  }
                />
              </label>
              <label className="field">
                <span>IANA-Zeitzone</span>
                <input
                  value={editor.requestedZone}
                  maxLength={100}
                  onChange={(event) =>
                    setEditor({ ...editor, requestedZone: event.target.value })
                  }
                />
              </label>
            </div>
            <div className="content-editor-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={saving || publishing !== null}
                onClick={() => void saveDraft()}
              >
                {saving ? "Speichern…" : "Entwurf speichern"}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={saving || publishing !== null}
                onClick={() => void saveAndPublish(true)}
              >
                Planen
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={saving || publishing !== null}
                onClick={() => void saveAndPublish(false)}
              >
                Jetzt veröffentlichen
              </button>
            </div>
          </div>
        </section>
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
              {(
                [
                  ["ALL", "Alle"],
                  ["DRAFT", "Entwürfe"],
                  ["SCHEDULED", "Geplant"],
                  ["READY", "Bereit"],
                  ["ARCHIVED", "Archiviert"],
                ] as const
              ).map(([value, label]) => (
                <button
                  className={filter === value ? "active" : ""}
                  type="button"
                  key={value}
                  onClick={() => setFilter(value)}
                >
                  {label}
                  <span>
                    {
                      items.filter(
                        (item) => value === "ALL" || item.status === value,
                      ).length
                    }
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="content-table" role="table">
            <div className="content-table-head" role="row">
              <span>Content</span>
              <span>Varianten</span>
              <span>Status</span>
              <span>Aktualisiert</span>
              <span />
            </div>
            {filtered.map((item) => (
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
                <div className="content-row-actions">
                  <button
                    className="secondary-button compact"
                    type="button"
                    onClick={() => setEditor(editorFor(item))}
                    disabled={
                      item.status !== "DRAFT" && item.status !== "READY"
                    }
                  >
                    Bearbeiten
                  </button>
                  <button
                    className="secondary-button compact"
                    type="button"
                    onClick={() => void publish(item)}
                    disabled={
                      publishing === item.id ||
                      item.variants.length === 0 ||
                      item.status === "SCHEDULED" ||
                      item.status === "ARCHIVED"
                    }
                  >
                    {publishing === item.id ? "Queue…" : "Publish"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
      {jobs === null ? null : (
        <section className="panel publishing-operations-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">PUBLISHING OPERATIONS</p>
              <h2>Jobs und Plattformziele</h2>
            </div>
            <small>{jobs.length} zuletzt gestartete Jobs</small>
          </div>
          {jobs.length === 0 ? (
            <p className="muted">Noch keine Publishing-Jobs vorhanden.</p>
          ) : (
            <div className="publishing-job-stack">
              {jobs.map((job) => (
                <article className="publishing-job-card" key={job.id}>
                  <header>
                    <span>
                      <strong>Job {job.id.slice(0, 8)}</strong>
                      <small>
                        {formatDate(job.scheduledAt ?? job.createdAt)}
                      </small>
                    </span>
                    <StatusBadge value={job.status} />
                  </header>
                  <div className="publishing-target-list">
                    {job.targets.map((target) => {
                      const retryKey = `retry:${target.id}`;
                      const cancelKey = `cancel:${target.id}`;
                      const cancellable = new Set([
                        "DRAFT",
                        "QUEUED",
                        "WAITING_RATE_LIMIT",
                        "RETRYING",
                      ]).has(target.status);
                      return (
                        <div className="publishing-target-row" key={target.id}>
                          <span className="platform-avatar">
                            {target.platform.slice(0, 2).toUpperCase()}
                          </span>
                          <span className="publishing-target-name">
                            <strong>{target.accountDisplayName}</strong>
                            <small>
                              Versuch {target.attemptCount}/{target.maxAttempts}
                              {target.lastErrorMessage === null
                                ? ""
                                : ` · ${target.lastErrorMessage}`}
                            </small>
                          </span>
                          <StatusBadge value={target.status} />
                          <span className="publishing-target-actions">
                            {target.status === "FAILED" ? (
                              <button
                                type="button"
                                className="secondary-button compact"
                                disabled={targetCommand !== null}
                                onClick={() =>
                                  void runTargetCommand(
                                    job.id,
                                    target.id,
                                    "retry",
                                  )
                                }
                              >
                                {targetCommand === retryKey
                                  ? "Retry…"
                                  : "Erneut versuchen"}
                              </button>
                            ) : null}
                            {cancellable ? (
                              <button
                                type="button"
                                className="secondary-button compact danger-button"
                                disabled={targetCommand !== null}
                                onClick={() =>
                                  void runTargetCommand(
                                    job.id,
                                    target.id,
                                    "cancel",
                                  )
                                }
                              >
                                {targetCommand === cancelKey
                                  ? "Abbruch…"
                                  : "Abbrechen"}
                              </button>
                            ) : null}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}
