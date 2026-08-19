"use client";

export default function WorkspaceError({
  error,
  retry,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly retry: () => void;
}) {
  return (
    <section className="empty-state workspace-fallback" role="alert">
      <div className="empty-mark" aria-hidden="true">
        !
      </div>
      <h1>Arbeitsbereich vorübergehend nicht verfügbar</h1>
      <p>
        Der letzte bestätigte Plattformstatus bleibt erhalten. Lade die Daten
        erneut, bevor du eine Aktion wiederholst.
      </p>
      {error.digest === undefined ? null : (
        <p className="support-reference">Referenz: {error.digest}</p>
      )}
      <button className="primary-button" type="button" onClick={() => retry()}>
        Daten erneut laden
      </button>
    </section>
  );
}
