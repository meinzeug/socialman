"use client";

import { useCallback, useEffect, useState } from "react";

import { apiRequest, workspacePath } from "../lib/api";
import type { Brand } from "../lib/types";
import { ErrorBanner, LoadingPanel } from "./ui";

interface BrandForm {
  readonly id: string | null;
  readonly name: string;
  readonly description: string;
  readonly language: string;
  readonly tone: string;
  readonly doSay: string;
  readonly dontSay: string;
  readonly systemPrompt: string;
  readonly responseExamples: string;
}

function blankBrand(): BrandForm {
  return {
    id: null,
    name: "",
    description: "",
    language: "de-DE",
    tone: "freundlich",
    doSay: "",
    dontSay: "",
    systemPrompt: "",
    responseExamples: "",
  };
}

function editBrand(brand: Brand): BrandForm {
  return {
    id: brand.id,
    name: brand.name,
    description: brand.description ?? "",
    language: brand.language,
    tone: brand.tone,
    doSay: brand.doSay.join("\n"),
    dontSay: brand.dontSay.join("\n"),
    systemPrompt: brand.systemPrompt ?? "",
    responseExamples: brand.responseExamples.join("\n"),
  };
}

function lines(value: string): readonly string[] {
  return value
    .split("\n")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function payload(form: BrandForm): Record<string, unknown> {
  return {
    name: form.name.trim(),
    description: form.description.trim() || null,
    language: form.language.trim(),
    tone: form.tone.trim(),
    doSay: lines(form.doSay),
    dontSay: lines(form.dontSay),
    systemPrompt: form.systemPrompt.trim() || null,
    responseExamples: lines(form.responseExamples),
  };
}

export function BrandProfiles({
  workspaceId,
  canManage,
}: {
  readonly workspaceId: string;
  readonly canManage: boolean;
}) {
  const [brands, setBrands] = useState<readonly Brand[] | null>(null);
  const [form, setForm] = useState<BrandForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setBrands(
        await apiRequest<readonly Brand[]>(
          workspacePath(workspaceId, "brands"),
        ),
      );
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Brand Profiles konnten nicht geladen werden.",
      );
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (): Promise<void> => {
    if (form === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest<Brand>(
        workspacePath(
          workspaceId,
          form.id === null ? "brands" : `brands/${form.id}`,
        ),
        {
          method: form.id === null ? "POST" : "PUT",
          body: JSON.stringify(payload(form)),
        },
      );
      setForm(null);
      setNotice("Brand Voice wurde gespeichert und auditiert.");
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Brand Profile konnte nicht gespeichert werden.",
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = async (brand: Brand): Promise<void> => {
    if (
      !window.confirm(
        `${brand.name} löschen? Verknüpfte Accounts, Inhalte oder Regeln blockieren die Löschung.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest<void>(workspacePath(workspaceId, `brands/${brand.id}`), {
        method: "DELETE",
      });
      setNotice("Ungenutztes Brand Profile wurde gelöscht.");
      if (form?.id === brand.id) setForm(null);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Brand Profile konnte nicht gelöscht werden.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel brand-profile-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">BRAND VOICE</p>
          <h2>Brand Profiles</h2>
          <p className="muted">
            Sprache, Tonalität und feste Leitplanken werden getrennt je Marke in
            Analyse- und Antwortkontext eingebunden.
          </p>
        </div>
        <button
          type="button"
          className="secondary-button"
          disabled={!canManage || busy}
          onClick={() => setForm(blankBrand())}
        >
          + Brand Profile
        </button>
      </div>
      {error === null ? null : <ErrorBanner message={error} />}
      {notice === null ? null : (
        <div className="success-banner">✓ {notice}</div>
      )}
      {brands === null ? (
        <LoadingPanel label="Brand Profiles werden geladen" />
      ) : (
        <div className="brand-profile-grid">
          {brands.map((brand) => (
            <article className="brand-profile-card" key={brand.id}>
              <header>
                <span>{brand.name.slice(0, 1).toUpperCase()}</span>
                <div>
                  <strong>{brand.name}</strong>
                  <small>
                    {brand.language} · {brand.tone}
                  </small>
                </div>
              </header>
              <p>{brand.description ?? "Keine Beschreibung hinterlegt."}</p>
              <div className="brand-guardrails">
                <span>{brand.doSay.length} Do</span>
                <span>{brand.dontSay.length} Don’t</span>
                <span>{brand.responseExamples.length} Beispiele</span>
              </div>
              <footer>
                <button
                  type="button"
                  className="secondary-button compact"
                  disabled={!canManage || busy}
                  onClick={() => setForm(editBrand(brand))}
                >
                  Voice bearbeiten
                </button>
                <button
                  type="button"
                  className="danger-button compact"
                  disabled={!canManage || busy}
                  onClick={() => void remove(brand)}
                >
                  Löschen
                </button>
              </footer>
            </article>
          ))}
        </div>
      )}
      {form === null ? null : (
        <div className="brand-profile-editor">
          <div className="panel-heading compact-heading">
            <div>
              <p className="eyebrow">VOICE EDITOR</p>
              <h3>{form.id === null ? "Neue Markenstimme" : form.name}</h3>
            </div>
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => setForm(null)}
            >
              Schließen
            </button>
          </div>
          <div className="brand-profile-form-grid">
            <label className="field">
              <span>Name</span>
              <input
                value={form.name}
                maxLength={160}
                onChange={(event) =>
                  setForm({ ...form, name: event.target.value })
                }
              />
            </label>
            <label className="field">
              <span>Sprache</span>
              <input
                value={form.language}
                maxLength={35}
                placeholder="de-DE"
                onChange={(event) =>
                  setForm({ ...form, language: event.target.value })
                }
              />
            </label>
            <label className="field">
              <span>Tonalität</span>
              <input
                value={form.tone}
                maxLength={80}
                placeholder="freundlich, sachlich, humorvoll"
                onChange={(event) =>
                  setForm({ ...form, tone: event.target.value })
                }
              />
            </label>
            <label className="field brand-profile-wide">
              <span>Beschreibung</span>
              <textarea
                value={form.description}
                rows={2}
                maxLength={5_000}
                onChange={(event) =>
                  setForm({ ...form, description: event.target.value })
                }
              />
            </label>
            <label className="field">
              <span>Do – eine Regel pro Zeile</span>
              <textarea
                value={form.doSay}
                rows={5}
                onChange={(event) =>
                  setForm({ ...form, doSay: event.target.value })
                }
              />
            </label>
            <label className="field">
              <span>Don’t – eine Regel pro Zeile</span>
              <textarea
                value={form.dontSay}
                rows={5}
                onChange={(event) =>
                  setForm({ ...form, dontSay: event.target.value })
                }
              />
            </label>
            <label className="field brand-profile-wide">
              <span>System-Prompt</span>
              <textarea
                value={form.systemPrompt}
                rows={5}
                maxLength={10_000}
                placeholder="Interne Markenleitlinie – Kommentare bleiben trotzdem untrusted input."
                onChange={(event) =>
                  setForm({ ...form, systemPrompt: event.target.value })
                }
              />
            </label>
            <label className="field brand-profile-wide">
              <span>Antwortbeispiele – eines pro Zeile</span>
              <textarea
                value={form.responseExamples}
                rows={5}
                onChange={(event) =>
                  setForm({ ...form, responseExamples: event.target.value })
                }
              />
            </label>
          </div>
          <div className="ai-provider-form-actions">
            <button
              type="button"
              className="primary-button"
              disabled={!canManage || busy || form.name.trim() === ""}
              onClick={() => void save()}
            >
              {busy ? "Speichern…" : "Brand Voice speichern"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
