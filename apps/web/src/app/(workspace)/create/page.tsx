"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { ErrorBanner, LoadingPanel, PageHeader } from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type {
  Brand,
  ContentItem,
  ContentKind,
  SocialAccount,
} from "../../../lib/types";
import { useAuth } from "../../providers";

export default function CreatePage() {
  const router = useRouter();
  const { workspaceId } = useAuth();
  const [brands, setBrands] = useState<readonly Brand[] | null>(null);
  const [accounts, setAccounts] = useState<readonly SocialAccount[] | null>(
    null,
  );
  const [brandId, setBrandId] = useState("");
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [kind, setKind] = useState<ContentKind>("VIDEO");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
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

  useEffect(() => {
    setSelected((current) =>
      current.filter((id) =>
        availableAccounts.some((account) => account.id === id),
      ),
    );
  }, [availableAccounts]);

  function toggle(accountId: string): void {
    setSelected((current) =>
      current.includes(accountId)
        ? current.filter((id) => id !== accountId)
        : [...current, accountId],
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (workspaceId === null || selected.length === 0) {
      setError("Wähle mindestens einen Ziel-Account aus.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest<ContentItem>(workspacePath(workspaceId, "content"), {
        method: "POST",
        body: JSON.stringify({
          brandId,
          title: title.trim() || null,
          text,
          variants: selected.map((socialAccountId) => ({
            socialAccountId,
            kind,
            title: title.trim() || null,
            text,
            platformFields: {},
          })),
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
          <div className="upload-drop">
            <span>↑</span>
            <div>
              <strong>Medien-Upload folgt im Storage-Release-Gate</strong>
              <p>
                Dieser verifizierte Composer veröffentlicht aktuell
                credential-frei über MockPlatform.
              </p>
            </div>
          </div>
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
            disabled={submitting || selected.length === 0}
          >
            {submitting ? "Speichern …" : "Als Entwurf speichern"}
            <span>→</span>
          </button>
        </aside>
      </form>
    </>
  );
}
