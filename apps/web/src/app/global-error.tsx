"use client";

import "./globals.css";

export default function GlobalError({
  error,
  retry,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly retry: () => void;
}) {
  return (
    <html lang="de">
      <body>
        <main className="standalone-state" role="alert">
          <title>Systemfehler · Social MAN</title>
          <div className="brand-mark" aria-hidden="true">
            SM
          </div>
          <p className="eyebrow">Geschützter Systemzustand</p>
          <h1>Social MAN konnte nicht gestartet werden.</h1>
          <p>
            Der Fehler wurde isoliert. Es wurde keine Veröffentlichung oder
            Moderation als erfolgreich markiert.
          </p>
          {error.digest === undefined ? null : (
            <p className="support-reference">Referenz: {error.digest}</p>
          )}
          <button
            className="primary-button"
            type="button"
            onClick={() => retry()}
          >
            Erneut versuchen
          </button>
        </main>
      </body>
    </html>
  );
}
