"use client";

import Link from "next/link";

export default function RootError({
  error,
  retry,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly retry: () => void;
}) {
  return (
    <main className="standalone-state" role="alert">
      <div className="brand-mark" aria-hidden="true">
        SM
      </div>
      <p className="eyebrow">Sicherer Fehlerzustand</p>
      <h1>Die Ansicht konnte nicht geladen werden.</h1>
      <p>
        Es wurden keine unvollständigen Aktionen bestätigt. Versuche die Ansicht
        erneut zu laden oder kehre zur Anmeldung zurück.
      </p>
      {error.digest === undefined ? null : (
        <p className="support-reference">Referenz: {error.digest}</p>
      )}
      <div className="state-actions">
        <button
          className="primary-button"
          type="button"
          onClick={() => retry()}
        >
          Erneut versuchen
        </button>
        <Link className="secondary-button" href="/login">
          Zur Anmeldung
        </Link>
      </div>
    </main>
  );
}
