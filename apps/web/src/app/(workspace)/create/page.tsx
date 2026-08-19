"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { ErrorBanner, LoadingPanel, PageHeader } from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type {
  Brand,
  ContentItem,
  ContentKind,
  MediaAsset,
  MediaUploadSession,
  SocialAccount,
} from "../../../lib/types";
import { useAuth } from "../../providers";

interface VariantDraft {
  readonly title: string;
  readonly text: string;
  readonly platformFields: string;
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

export default function CreatePage() {
  const router = useRouter();
  const { workspaceId } = useAuth();
  const [brands, setBrands] = useState<readonly Brand[] | null>(null);
  const [accounts, setAccounts] = useState<readonly SocialAccount[] | null>(
    null,
  );
  const [brandId, setBrandId] = useState("");
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [variantDrafts, setVariantDrafts] = useState<
    Readonly<Record<string, VariantDraft>>
  >({});
  const [kind, setKind] = useState<ContentKind>("VIDEO");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [media, setMedia] = useState<MediaAsset | null>(null);
  const [uploading, setUploading] = useState(false);
  const [thumbnailFile, setThumbnailFile] = useState<File | null>(null);
  const [thumbnail, setThumbnail] = useState<MediaAsset | null>(null);
  const [uploadingThumbnail, setUploadingThumbnail] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (workspaceId === null) return;
    Promise.all([
      apiRequest<readonly Brand[]>(workspacePath(workspaceId, "brands")),
      apiRequest<readonly SocialAccount[]>(
        workspacePath(workspaceId, "accounts"),
      ),
    ])
      .then(([nextBrands, nextAccounts]) => {
        setBrands(nextBrands);
        setAccounts(nextAccounts);
        const first = nextBrands[0];
        if (first !== undefined) setBrandId(first.id);
      })
      .catch((requestError: unknown) =>
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Composer konnte nicht geladen werden.",
        ),
      );
  }, [workspaceId]);

  const availableAccounts = useMemo(
    () =>
      accounts?.filter(
        (account) => account.brandId === brandId && account.status === "ACTIVE",
      ) ?? [],
    [accounts, brandId],
  );
  const hasYouTubeVideoTarget = useMemo(
    () =>
      (kind === "VIDEO" || kind === "SHORT") &&
      selected.some(
        (id) =>
          availableAccounts.find((account) => account.id === id)?.platform ===
          "youtube",
      ),
    [availableAccounts, kind, selected],
  );

  useEffect(() => {
    setSelected((current) =>
      current.filter((id) =>
        availableAccounts.some(
          (account) =>
            account.id === id &&
            account.capabilities.some(
              (capability) =>
                capability.key === `PUBLISH_${kind}` && capability.available,
            ),
        ),
      ),
    );
  }, [availableAccounts, kind]);

  function toggle(accountId: string): void {
    setSelected((current) => {
      if (current.includes(accountId)) {
        return current.filter((id) => id !== accountId);
      }
      setVariantDrafts((drafts) => ({
        ...drafts,
        [accountId]: drafts[accountId] ?? {
          title,
          text,
          platformFields: "{}",
        },
      }));
      return [...current, accountId];
    });
  }

  function updateVariantDraft(
    accountId: string,
    change: (draft: VariantDraft) => VariantDraft,
  ): void {
    setVariantDrafts((drafts) => ({
      ...drafts,
      [accountId]: change(
        drafts[accountId] ?? { title, text, platformFields: "{}" },
      ),
    }));
  }

  function selectFile(nextFile: File | undefined): void {
    setMedia(null);
    if (nextFile === undefined) {
      setFile(null);
      return;
    }
    const isImage = ["image/jpeg", "image/png", "image/webp"].includes(
      nextFile.type,
    );
    const isVideo = ["video/mp4", "video/quicktime", "video/webm"].includes(
      nextFile.type,
    );
    if (!isImage && !isVideo) {
      setFile(null);
      setError("Erlaubt sind MP4, MOV, WEBM, JPG, PNG und WEBP.");
      return;
    }
    if (nextFile.size <= 0 || nextFile.size > 5 * 1024 * 1024 * 1024) {
      setFile(null);
      setError("Die Datei muss zwischen 1 Byte und 5 GB groß sein.");
      return;
    }
    setError(null);
    setFile(nextFile);
    setKind(isImage ? "IMAGE" : "VIDEO");
  }

  async function uploadMedia(): Promise<void> {
    if (workspaceId === null || file === null) return;
    setUploading(true);
    setError(null);
    try {
      const session = await apiRequest<MediaUploadSession>(
        workspacePath(workspaceId, "media/uploads"),
        {
          method: "POST",
          body: JSON.stringify({
            originalName: file.name,
            contentType: file.type,
            sizeBytes: file.size,
          }),
        },
      );
      setMedia(session.asset);
      const uploaded = await fetch(session.upload.url, {
        method: session.upload.method,
        headers: session.upload.headers,
        body: file,
      });
      if (!uploaded.ok) {
        throw new Error(
          `Object-Storage-Upload fehlgeschlagen (${String(uploaded.status)}).`,
        );
      }
      let current = await apiRequest<MediaAsset>(
        workspacePath(workspaceId, `media/${session.asset.id}/complete`),
        { method: "POST", body: "{}" },
      );
      setMedia(current);
      for (
        let attempt = 0;
        attempt < 120 && current.state !== "READY";
        attempt += 1
      ) {
        if (current.state === "REJECTED") {
          throw new Error(
            current.rejectionReason ??
              "Die Datei hat die Sicherheitsprüfung nicht bestanden.",
          );
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
        current = await apiRequest<MediaAsset>(
          workspacePath(workspaceId, `media/${session.asset.id}`),
        );
        setMedia(current);
      }
      if (current.state !== "READY") {
        throw new Error(
          "Die Medienprüfung dauert länger als erwartet. Der Status bleibt gespeichert.",
        );
      }
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Medien-Upload konnte nicht abgeschlossen werden.",
      );
    } finally {
      setUploading(false);
    }
  }

  function selectThumbnail(nextFile: File | undefined): void {
    setThumbnail(null);
    if (nextFile === undefined) {
      setThumbnailFile(null);
      return;
    }
    if (!new Set(["image/jpeg", "image/png"]).has(nextFile.type)) {
      setThumbnailFile(null);
      setError("YouTube-Thumbnails müssen JPEG- oder PNG-Dateien sein.");
      return;
    }
    if (nextFile.size <= 0 || nextFile.size > 2 * 1024 * 1024) {
      setThumbnailFile(null);
      setError("YouTube-Thumbnails dürfen maximal 2 MB groß sein.");
      return;
    }
    setError(null);
    setThumbnailFile(nextFile);
  }

  async function uploadThumbnail(): Promise<void> {
    if (workspaceId === null || thumbnailFile === null) return;
    setUploadingThumbnail(true);
    setError(null);
    try {
      const session = await apiRequest<MediaUploadSession>(
        workspacePath(workspaceId, "media/uploads"),
        {
          method: "POST",
          body: JSON.stringify({
            originalName: thumbnailFile.name,
            contentType: thumbnailFile.type,
            sizeBytes: thumbnailFile.size,
          }),
        },
      );
      setThumbnail(session.asset);
      const uploaded = await fetch(session.upload.url, {
        method: session.upload.method,
        headers: session.upload.headers,
        body: thumbnailFile,
      });
      if (!uploaded.ok) {
        throw new Error(
          `Thumbnail-Upload fehlgeschlagen (${String(uploaded.status)}).`,
        );
      }
      let current = await apiRequest<MediaAsset>(
        workspacePath(workspaceId, `media/${session.asset.id}/complete`),
        { method: "POST", body: "{}" },
      );
      setThumbnail(current);
      for (
        let attempt = 0;
        attempt < 120 && current.state !== "READY";
        attempt += 1
      ) {
        if (current.state === "REJECTED") {
          throw new Error(
            current.rejectionReason ??
              "Das Thumbnail hat die Sicherheitsprüfung nicht bestanden.",
          );
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
        current = await apiRequest<MediaAsset>(
          workspacePath(workspaceId, `media/${session.asset.id}`),
        );
        setThumbnail(current);
      }
      if (current.state !== "READY") {
        throw new Error(
          "Die Thumbnail-Prüfung dauert länger als erwartet. Der Status bleibt gespeichert.",
        );
      }
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Thumbnail konnte nicht hochgeladen werden.",
      );
    } finally {
      setUploadingThumbnail(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (workspaceId === null || selected.length === 0) {
      setError("Wähle mindestens einen Ziel-Account aus.");
      return;
    }
    if (kind !== "TEXT" && media?.state !== "READY") {
      setError(
        "Lade zuerst ein Medium hoch und warte auf die erfolgreiche Prüfung.",
      );
      return;
    }
    if (
      hasYouTubeVideoTarget &&
      thumbnailFile !== null &&
      thumbnail?.state !== "READY"
    ) {
      setError(
        "Lade das ausgewählte Thumbnail hoch oder entferne die Auswahl.",
      );
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest<ContentItem>(workspacePath(workspaceId, "content"), {
        method: "POST",
        body: JSON.stringify({
          brandId,
          sourceMediaId: kind === "TEXT" ? null : media?.id,
          title: title.trim() || null,
          text,
          variants: selected.map((socialAccountId) => {
            const draft = variantDrafts[socialAccountId] ?? {
              title,
              text,
              platformFields: "{}",
            };
            return {
              socialAccountId,
              thumbnailMediaId:
                (kind === "VIDEO" || kind === "SHORT") &&
                availableAccounts.find(
                  (account) => account.id === socialAccountId,
                )?.platform === "youtube"
                  ? (thumbnail?.id ?? null)
                  : null,
              kind,
              title: draft.title.trim() || null,
              text: draft.text,
              platformFields: parsePlatformFields(draft.platformFields),
            };
          }),
        }),
      });
      router.push("/content");
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Content konnte nicht gespeichert werden.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (brands === null || accounts === null)
    return <LoadingPanel label="Composer wird vorbereitet" />;

  return (
    <>
      <PageHeader
        eyebrow="ONE INPUT → MANY NETWORKS"
        title="Content erstellen"
        description="Erstelle einen Master-Post und passe ihn für jeden Account an."
      />
      {error === null ? null : <ErrorBanner message={error} />}
      <form className="composer-grid" onSubmit={(event) => void submit(event)}>
        <section className="panel composer-main">
          <div className="composer-step">
            <span>01</span>
            <div>
              <p className="eyebrow">MASTER CONTENT</p>
              <h2>Inhalt</h2>
            </div>
          </div>
          <label className="field">
            <span>Brand</span>
            <select
              value={brandId}
              onChange={(event) => setBrandId(event.target.value)}
            >
              {brands.map((brand) => (
                <option key={brand.id} value={brand.id}>
                  {brand.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Titel</span>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={500}
              placeholder="Worum geht es in diesem Beitrag?"
            />
          </label>
          <label className="field">
            <span>Beschreibung / Caption</span>
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={100000}
              rows={8}
              placeholder="Erzähle deine Geschichte …"
            />
            <small>{text.length.toLocaleString("de-DE")} Zeichen</small>
          </label>
          <div className="field">
            <span>Content-Typ</span>
            <div className="kind-picker">
              {(["TEXT", "IMAGE", "VIDEO", "SHORT", "STORY"] as const).map(
                (value) => (
                  <button
                    type="button"
                    className={kind === value ? "active" : ""}
                    onClick={() => setKind(value)}
                    key={value}
                  >
                    {value}
                  </button>
                ),
              )}
            </div>
          </div>
          {kind === "TEXT" ? null : (
            <div
              className={`upload-drop ${media?.state === "READY" ? "ready" : ""}`}
            >
              <span>{media?.state === "READY" ? "✓" : "↑"}</span>
              <div className="upload-copy">
                <strong>
                  {file === null ? "Medium auswählen" : file.name}
                </strong>
                <p>
                  {media === null
                    ? "MP4, MOV, WEBM, JPG, PNG oder WEBP · maximal 5 GB"
                    : media.state === "READY"
                      ? `Sicher geprüft · ${media.detectedMimeType ?? media.declaredMimeType ?? "Medium"}`
                      : `Status: ${media.state}`}
                </p>
              </div>
              <label className="secondary-button compact upload-picker">
                Auswählen
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,image/jpeg,image/png,image/webp"
                  disabled={uploading}
                  onChange={(event) => selectFile(event.target.files?.[0])}
                />
              </label>
              <button
                type="button"
                className="primary-button compact"
                disabled={
                  file === null || uploading || media?.state === "READY"
                }
                onClick={() => void uploadMedia()}
              >
                {uploading ? "Prüfung läuft …" : "Hochladen"}
              </button>
            </div>
          )}
          {!hasYouTubeVideoTarget ? null : (
            <div
              className={`upload-drop ${thumbnail?.state === "READY" ? "ready" : ""}`}
            >
              <span>{thumbnail?.state === "READY" ? "✓" : "▧"}</span>
              <div className="upload-copy">
                <strong>
                  {thumbnailFile === null
                    ? "YouTube-Thumbnail (optional)"
                    : thumbnailFile.name}
                </strong>
                <p>
                  {thumbnail === null
                    ? "JPEG oder PNG · maximal 2 MB"
                    : thumbnail.state === "READY"
                      ? "Sicher geprüft · wird nach dem Video gesetzt"
                      : `Status: ${thumbnail.state}`}
                </p>
              </div>
              <label className="secondary-button compact upload-picker">
                Auswählen
                <input
                  type="file"
                  accept="image/jpeg,image/png"
                  disabled={uploadingThumbnail}
                  onChange={(event) => selectThumbnail(event.target.files?.[0])}
                />
              </label>
              <button
                type="button"
                className="primary-button compact"
                disabled={
                  thumbnailFile === null ||
                  uploadingThumbnail ||
                  thumbnail?.state === "READY"
                }
                onClick={() => void uploadThumbnail()}
              >
                {uploadingThumbnail ? "Prüfung läuft …" : "Hochladen"}
              </button>
            </div>
          )}
          {selected.length === 0 ? null : (
            <div className="composer-variants">
              <div className="composer-step">
                <span>03</span>
                <div>
                  <p className="eyebrow">PLATFORM VARIANTS</p>
                  <h2>Varianten vor dem Speichern</h2>
                </div>
              </div>
              <div className="composer-variant-grid">
                {selected.map((accountId) => {
                  const account = availableAccounts.find(
                    (item) => item.id === accountId,
                  );
                  if (account === undefined) return null;
                  const draft = variantDrafts[accountId] ?? {
                    title,
                    text,
                    platformFields: "{}",
                  };
                  return (
                    <article className="composer-variant-card" key={accountId}>
                      <header>
                        <div>
                          <span className="platform-avatar">
                            {account.platform.slice(0, 2).toUpperCase()}
                          </span>
                          <div>
                            <strong>{account.displayName}</strong>
                            <small>
                              {account.platformDisplayName} · {kind}
                            </small>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="secondary-button compact"
                          onClick={() =>
                            updateVariantDraft(accountId, (current) => ({
                              ...current,
                              title,
                              text,
                            }))
                          }
                        >
                          Master übernehmen
                        </button>
                      </header>
                      <label className="field">
                        <span>Plattformtitel</span>
                        <input
                          value={draft.title}
                          maxLength={500}
                          onChange={(event) =>
                            updateVariantDraft(accountId, (current) => ({
                              ...current,
                              title: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Caption / Beschreibung</span>
                        <textarea
                          value={draft.text}
                          rows={5}
                          maxLength={100_000}
                          onChange={(event) =>
                            updateVariantDraft(accountId, (current) => ({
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
                            value={draft.platformFields}
                            rows={4}
                            spellCheck={false}
                            onChange={(event) =>
                              updateVariantDraft(accountId, (current) => ({
                                ...current,
                                platformFields: event.target.value,
                              }))
                            }
                          />
                        </label>
                      </details>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </section>
        <aside className="panel composer-targets">
          <div className="composer-step">
            <span>02</span>
            <div>
              <p className="eyebrow">DISTRIBUTION</p>
              <h2>Accounts</h2>
            </div>
          </div>
          <p className="muted">
            Nur aktive Accounts der gewählten Brand werden angeboten.
          </p>
          <div className="account-picker">
            {availableAccounts.map((account) => {
              const capability = account.capabilities.find(
                (item) => item.key === `PUBLISH_${kind}`,
              );
              const disabled = capability?.available !== true;
              return (
                <label
                  className={`${selected.includes(account.id) ? "selected" : ""} ${disabled ? "disabled" : ""}`}
                  key={account.id}
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(account.id)}
                    disabled={disabled}
                    onChange={() => toggle(account.id)}
                  />
                  <span className="platform-avatar">
                    {account.platform.slice(0, 2).toUpperCase()}
                  </span>
                  <span>
                    <strong>{account.displayName}</strong>
                    <small>
                      {account.username === null
                        ? account.platformDisplayName
                        : `@${account.username}`}
                    </small>
                  </span>
                  <b>{disabled ? "Nicht verfügbar" : "✓"}</b>
                </label>
              );
            })}
          </div>
          {availableAccounts.length === 0 ? (
            <p className="muted">Keine aktiven Accounts für diese Brand.</p>
          ) : null}
          <div className="composer-summary">
            <span>{selected.length} Accounts ausgewählt</span>
            <strong>{selected.length} Varianten</strong>
          </div>
          <button
            className="primary-button full-button"
            type="submit"
            disabled={
              submitting ||
              selected.length === 0 ||
              (kind !== "TEXT" && media?.state !== "READY") ||
              (hasYouTubeVideoTarget &&
                thumbnailFile !== null &&
                thumbnail?.state !== "READY")
            }
          >
            {submitting ? "Speichern …" : "Als Entwurf speichern"}
            <span>→</span>
          </button>
        </aside>
      </form>
    </>
  );
}
