"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { ApiError } from "../../lib/api";
import { useAuth } from "../providers";

const demoMode =
  process.env["NEXT_PUBLIC_DEMO_MODE"] === "true" ||
  (process.env["NEXT_PUBLIC_DEMO_MODE"] === undefined &&
    process.env.NODE_ENV === "development");

export default function LoginPage() {
  const router = useRouter();
  const { session, loading, login } = useAuth();
  const [email, setEmail] = useState(demoMode ? "demo@socialman.local" : "");
  const [password, setPassword] = useState(
    demoMode ? "socialman-demo-only" : "",
  );
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && session !== null) router.replace("/dashboard");
  }, [loading, router, session]);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSubmitting(true);
    setMessage(null);
    try {
      await login(email, password);
      router.replace("/dashboard");
    } catch (error) {
      setMessage(
        error instanceof ApiError && error.status === 401
          ? "E-Mail-Adresse oder Passwort sind nicht korrekt."
          : error instanceof Error
            ? error.message
            : "Die Anmeldung ist fehlgeschlagen.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-story">
        <div className="login-brand">
          <span className="brand-mark">SM</span>
          <strong>Social MAN</strong>
        </div>
        <div className="login-copy">
          <p className="eyebrow">SOCIAL MEDIA OPERATING SYSTEM</p>
          <h1>
            One input.
            <br />
            <span>Every network.</span>
          </h1>
          <p>
            Publishing, Community und KI-Steuerung für alle deine Accounts – in
            einem ruhigen, zentralen Arbeitsbereich.
          </p>
        </div>
        <div className="network-orbit" aria-hidden="true">
          <span>YT</span>
          <span>IG</span>
          <span>TT</span>
          <span>fb</span>
          <span>in</span>
          <div>SM</div>
        </div>
        <p className="login-footnote">
          Offizielle APIs · Capability-aware · Human in the loop
        </p>
      </section>
      <section className="login-panel">
        <form className="login-card" onSubmit={(event) => void submit(event)}>
          <div>
            <p className="eyebrow">WILLKOMMEN ZURÜCK</p>
            <h2>Bei Social MAN anmelden</h2>
            <p>Verwalte deine Kanäle von einem Ort aus.</p>
          </div>
          {message === null ? null : (
            <div className="form-error" role="alert">
              {message}
            </div>
          )}
          <label>
            <span>E-Mail-Adresse</span>
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <label>
            <span>Passwort</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          <button
            className="primary-button full-button"
            type="submit"
            disabled={submitting}
          >
            {submitting ? "Anmeldung läuft …" : "Anmelden"}
            <span aria-hidden="true">→</span>
          </button>
          {demoMode ? (
            <div className="demo-login-note">
              <span>●</span>
              <div>
                <strong>Demo-Zugang vorausgefüllt</strong>
                <p>Keine Social-Media-Credentials erforderlich.</p>
              </div>
            </div>
          ) : null}
        </form>
      </section>
    </main>
  );
}
