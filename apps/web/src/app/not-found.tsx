import Link from "next/link";

export default function NotFound() {
  return (
    <main className="standalone-state">
      <div className="brand-mark" aria-hidden="true">
        SM
      </div>
      <p className="eyebrow">404 · Nicht gefunden</p>
      <h1>Diese Ansicht existiert nicht.</h1>
      <p>
        Der Link ist möglicherweise veraltet. Über das Dashboard erreichst du
        alle verfügbaren Bereiche.
      </p>
      <Link className="primary-button" href="/dashboard">
        Dashboard öffnen
      </Link>
    </main>
  );
}
