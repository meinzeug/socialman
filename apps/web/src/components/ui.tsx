import type { ReactNode } from "react";

export function StatusBadge({ value }: { readonly value: string }) {
  const normalized = value.toLowerCase().replaceAll("_", "-");
  return (
    <span className={`status status-${normalized}`}>
      {value.replaceAll("_", " ")}
    </span>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  readonly eyebrow: string;
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="page-description">{description}</p>
      </div>
      {action === undefined ? null : (
        <div className="page-action">{action}</div>
      )}
    </header>
  );
}

export function ErrorBanner({ message }: { readonly message: string }) {
  return (
    <div className="error-banner" role="alert">
      <span aria-hidden="true">!</span>
      <p>{message}</p>
    </div>
  );
}

export function LoadingPanel({
  label = "Daten werden geladen",
}: {
  readonly label?: string;
}) {
  return (
    <div className="loading-panel" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({
  title,
  text,
  action,
}: {
  readonly title: string;
  readonly text: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-mark" aria-hidden="true">
        SM
      </div>
      <h2>{title}</h2>
      <p>{text}</p>
      {action}
    </div>
  );
}

export function formatDate(value: string | null): string {
  if (value === null) return "–";
  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("de-DE").format(value);
}
