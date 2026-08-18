"use client";

import { PageHeader } from "../../../components/ui";
import { useTheme } from "../../providers";

export default function SettingsPage() {
  const { theme, setTheme } = useTheme();
  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE CONFIGURATION"
        title="Settings"
        description="Darstellung und lokale Benutzerpräferenzen."
      />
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
              <span>✓</span>Keine Provider-Secrets im Browser
            </li>
          </ul>
        </article>
      </section>
    </>
  );
}
