"use client";

import { useCallback, useEffect, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
  formatDate,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type { PrivacyOverview, RetentionPolicy } from "../../../lib/types";
import { useAuth } from "../../providers";
import { useTheme } from "../../providers";

type EditablePolicy = Omit<RetentionPolicy, "lastAppliedAt" | "updatedAt">;

const RETENTION_FIELDS = [
  ["rawPayloadDays", "Rohdaten", "Webhook-, Plattform- und Analytics-Payloads"],
  ["commentRetentionDays", "Kommentare", "Normalisierte Community-Inhalte"],
  ["analyticsRetentionDays", "Analytics", "Metrik-Snapshots"],
  ["aiPayloadDays", "KI-Ausgaben", "Modellantworten und Tool-Argumente"],
  ["notificationDays", "Benachrichtigungen", "Gelesene und erledigte Hinweise"],
  ["auditDays", "Audit", "Reduzierte Revisionsnachweise; mindestens 365 Tage"],
  ["outboxDays", "Event-Outbox", "Abgeschlossene interne Ereignisse"],
  ["exportAvailabilityDays", "Exporte", "Download-Verfügbarkeit"],
  ["backupMaximumDays", "Backups", "Dokumentiertes maximales Ablaufziel"],
] as const satisfies readonly [keyof EditablePolicy, string, string][];

function editable(policy: RetentionPolicy): EditablePolicy {
  return {
    rawPayloadDays: policy.rawPayloadDays,
    commentRetentionDays: policy.commentRetentionDays,
    analyticsRetentionDays: policy.analyticsRetentionDays,
    aiPayloadDays: policy.aiPayloadDays,
    notificationDays: policy.notificationDays,
    auditDays: policy.auditDays,
    outboxDays: policy.outboxDays,
    exportAvailabilityDays: policy.exportAvailabilityDays,
    backupMaximumDays: policy.backupMaximumDays,
  };
}

function fileSize(value: number | null): string {
  if (value === null) return "—";
  if (value < 1_024) return `${String(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / 1024 / 1024).toFixed(1)} MiB`;
}

export default function SettingsPage() {
  const { theme, setTheme } = useTheme();
  const { session, workspaceId } = useAuth();
  const [privacy, setPrivacy] = useState<PrivacyOverview | null>(null);
  const [policy, setPolicy] = useState<EditablePolicy | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const membership = session?.workspaces.find(
    (workspace) => workspace.id === workspaceId,
  );
  const canManage =
    membership?.role === "OWNER" || membership?.role === "ADMIN";
  const canDelete = membership?.role === "OWNER";

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    try {
      const next = await apiRequest<PrivacyOverview>(
        workspacePath(workspaceId, "privacy"),
      );
      setPrivacy(next);
      setPolicy(editable(next.policy));
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Datenschutzeinstellungen konnten nicht geladen werden.",
      );
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const savePolicy = async (): Promise<void> => {
    if (workspaceId === null || policy === null) return;
    setBusy("policy");
    setError(null);
    try {
      await apiRequest<RetentionPolicy>(
        workspacePath(workspaceId, "privacy/retention"),
        { method: "PATCH", body: JSON.stringify(policy) },
      );
      setNotice("Aufbewahrungsregeln wurden gespeichert.");
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Aufbewahrungsregeln konnten nicht gespeichert werden.",
      );
    } finally {
      setBusy(null);
    }
  };

  const requestExport = async (): Promise<void> => {
    if (workspaceId === null) return;
    setBusy("export");
    setError(null);
    try {
      await apiRequest(workspacePath(workspaceId, "privacy/exports"), {
        method: "POST",
        body: JSON.stringify({}),
      });
      setNotice("Der portable Workspace-Export wurde eingeplant.");
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Export konnte nicht gestartet werden.",
      );
    } finally {
      setBusy(null);
    }
  };

  const downloadExport = async (exportId: string): Promise<void> => {
    if (workspaceId === null) return;
    setBusy(exportId);
    setError(null);
    try {
      const download = await apiRequest<{
        readonly url: string;
        readonly expiresAt: string;
      }>(workspacePath(workspaceId, `privacy/exports/${exportId}/download`));
      window.location.assign(download.url);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Export konnte nicht heruntergeladen werden.",
      );
      setBusy(null);
    }
  };

  const scheduleDeletion = async (): Promise<void> => {
    if (workspaceId === null || privacy === null) return;
    if (
      !window.confirm(
        "Workspace wirklich zur endgültigen Löschung vormerken? Alle Mutationen werden sofort eingefroren.",
      )
    ) {
      return;
    }
    setBusy("deletion");
    setError(null);
    try {
      await apiRequest(workspacePath(workspaceId, "privacy/deletion"), {
        method: "POST",
        body: JSON.stringify({ confirmation }),
      });
      setNotice(
        "Löschung eingeplant. Der Workspace ist jetzt schreibgeschützt.",
      );
      setConfirmation("");
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Löschung konnte nicht eingeplant werden.",
      );
    } finally {
      setBusy(null);
    }
  };

  const cancelDeletion = async (): Promise<void> => {
    if (workspaceId === null) return;
    setBusy("deletion");
    setError(null);
    try {
      await apiRequest<void>(workspacePath(workspaceId, "privacy/deletion"), {
        method: "DELETE",
      });
      setNotice("Die Workspace-Löschung wurde storniert.");
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Löschung konnte nicht storniert werden.",
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE CONFIGURATION"
        title="Settings"
        description="Darstellung, Datenschutz, Export und kontrollierter Daten-Lifecycle."
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {notice === null ? null : (
        <div className="info-note success-note" role="status">
          <span>✓</span>
          <p>{notice}</p>
        </div>
      )}
      <section className="settings-layout">
        <article className="panel settings-card">
          <div>
            <p className="eyebrow">APPEARANCE</p>
            <h2>Darstellung</h2>
            <p className="muted">
              Die Auswahl wird lokal in diesem Browser gespeichert.
            </p>
          </div>
          <div className="theme-picker">
            {(["light", "dark", "system"] as const).map((value) => (
              <button
                type="button"
                key={value}
                className={theme === value ? "active" : ""}
                onClick={() => setTheme(value)}
              >
                <span className={`theme-preview ${value}`} />
                <strong>
                  {value === "light"
                    ? "Light"
                    : value === "dark"
                      ? "Dark"
                      : "System"}
                </strong>
                <small>{theme === value ? "Aktiv" : "Auswählen"}</small>
              </button>
            ))}
          </div>
        </article>
        <article className="panel settings-card">
          <div>
            <p className="eyebrow">SECURITY BASELINE</p>
            <h2>Sitzung und Datenschutz</h2>
          </div>
          <ul className="security-list">
            <li>
              <span>✓</span>Opaque serverseitige Session
            </li>
            <li>
              <span>✓</span>HttpOnly Cookie und Origin-Prüfung
            </li>
            <li>
              <span>✓</span>Workspace-RBAC und PostgreSQL RLS
            </li>
            <li>
              <span>✓</span>Keine Provider-Secrets im Browser oder Export
            </li>
          </ul>
        </article>
      </section>
      {privacy === null || policy === null ? (
        <LoadingPanel />
      ) : (
        <>
          <section className="panel privacy-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">RETENTION POLICY</p>
                <h2>Aufbewahrungsfristen</h2>
                <p>
                  Tage pro Datenkategorie. Kürzere Provider-Vorgaben bleiben
                  unabhängig davon verbindlich.
                </p>
              </div>
              <button
                type="button"
                className="primary-button"
                disabled={
                  !canManage || busy !== null || privacy.deletion !== null
                }
                onClick={() => void savePolicy()}
              >
                {busy === "policy" ? "Speichert …" : "Regeln speichern"}
              </button>
            </div>
            <div className="retention-grid">
              {RETENTION_FIELDS.map(([key, label, hint]) => (
                <label className="field" key={key}>
                  <span>{label}</span>
                  <input
                    type="number"
                    min={key === "auditDays" ? 365 : 1}
                    max={3_650}
                    value={policy[key]}
                    disabled={!canManage || privacy.deletion !== null}
                    onChange={(event) =>
                      setPolicy((current) =>
                        current === null
                          ? current
                          : {
                              ...current,
                              [key]: Number(event.target.value),
                            },
                      )
                    }
                  />
                  <em>{hint}</em>
                </label>
              ))}
            </div>
            <p className="muted">
              Letzter Lauf: {formatDate(privacy.policy.lastAppliedAt)} ·
              aktualisiert {formatDate(privacy.policy.updatedAt)}
            </p>
          </section>
          <section className="settings-layout privacy-lower-grid">
            <article className="panel settings-card">
              <div className="panel-heading compact-heading">
                <div>
                  <p className="eyebrow">PORTABLE EXPORT</p>
                  <h2>Workspace-Daten exportieren</h2>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={
                    !canManage || busy !== null || privacy.deletion !== null
                  }
                  onClick={() => void requestExport()}
                >
                  {busy === "export" ? "Plant …" : "Export erstellen"}
                </button>
              </div>
              <div className="privacy-export-list">
                {privacy.exports.length === 0 ? (
                  <p className="muted">Noch kein Export angefordert.</p>
                ) : (
                  privacy.exports.map((item) => (
                    <article key={item.id}>
                      <div>
                        <StatusBadge value={item.status} />
                        <strong>{formatDate(item.createdAt)}</strong>
                        <small>
                          {fileSize(item.sizeBytes)} · Ablauf{" "}
                          {formatDate(item.expiresAt)}
                        </small>
                        {item.errorMessage === null ? null : (
                          <small className="danger-text">
                            {item.errorMessage}
                          </small>
                        )}
                      </div>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={!item.downloadAvailable || busy !== null}
                        onClick={() => void downloadExport(item.id)}
                      >
                        Download
                      </button>
                    </article>
                  ))
                )}
              </div>
            </article>
            <article className="panel settings-card privacy-danger-card">
              <p className="eyebrow">DANGER ZONE</p>
              <h2>Workspace endgültig löschen</h2>
              {privacy.deletion === null ? (
                <>
                  <p>
                    Nach sieben Tagen werden Provider-Verbindungen widerrufen,
                    Objekte gelöscht und Workspace-Daten kaskadiert entfernt.
                  </p>
                  <label className="field">
                    <span>
                      Zur Bestätigung <strong>{privacy.workspaceSlug}</strong>
                      eingeben
                    </span>
                    <input
                      value={confirmation}
                      autoComplete="off"
                      onChange={(event) => setConfirmation(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="danger-button"
                    disabled={
                      !canDelete ||
                      busy !== null ||
                      confirmation !== privacy.workspaceSlug
                    }
                    onClick={() => void scheduleDeletion()}
                  >
                    Workspace-Löschung einplanen
                  </button>
                </>
              ) : (
                <div className="deletion-scheduled">
                  <StatusBadge value={privacy.deletion.status} />
                  <strong>
                    Löschung am {formatDate(privacy.deletion.scheduledFor)}
                  </strong>
                  <p>Der Workspace ist bis zur Stornierung schreibgeschützt.</p>
                  {privacy.deletion.lastError === null ? null : (
                    <p className="danger-text">{privacy.deletion.lastError}</p>
                  )}
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={
                      !canDelete ||
                      busy !== null ||
                      privacy.deletion.status === "PROCESSING"
                    }
                    onClick={() => void cancelDeletion()}
                  >
                    Löschung stornieren
                  </button>
                </div>
              )}
            </article>
          </section>
        </>
      )}
    </>
  );
}
