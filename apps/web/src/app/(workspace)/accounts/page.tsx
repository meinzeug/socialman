"use client";

import { useEffect, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
  formatDate,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type { SocialAccount } from "../../../lib/types";
import { useAuth } from "../../providers";

export default function AccountsPage() {
  const { workspaceId } = useAuth();
  const [accounts, setAccounts] = useState<readonly SocialAccount[] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (workspaceId === null) return;
    apiRequest<readonly SocialAccount[]>(workspacePath(workspaceId, "accounts"))
      .then(setAccounts)
      .catch((requestError: unknown) =>
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Accounts konnten nicht geladen werden.",
        ),
      );
  }, [workspaceId]);

  return (
    <>
      <PageHeader
        eyebrow="CONNECTION CENTER"
        title="Accounts"
        description="Tokenstatus, Scopes und echte Adapterfähigkeiten pro Account."
        action={
          <button type="button" className="primary-button" disabled>
            ＋ Account verbinden
          </button>
        }
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {accounts === null ? (
        <LoadingPanel />
      ) : (
        <section className="account-grid">
          {accounts.map((account) => {
            const supported = account.capabilities.filter(
              (capability) => capability.available,
            );
            return (
              <article className="panel account-card" key={account.id}>
                <div className="account-card-head">
                  <span className="platform-avatar large">
                    {account.platform.slice(0, 2).toUpperCase()}
                  </span>
                  <div>
                    <p>{account.platformDisplayName}</p>
                    <h2>{account.displayName}</h2>
                    <span>
                      {account.username === null
                        ? account.accountType
                        : `@${account.username}`}
                    </span>
                  </div>
                  <StatusBadge value={account.status} />
                </div>
                <div className="account-details">
                  <span>
                    <small>Account-Typ</small>
                    <strong>{account.accountType}</strong>
                  </span>
                  <span>
                    <small>Letzte Synchronisierung</small>
                    <strong>{formatDate(account.lastSyncedAt)}</strong>
                  </span>
                </div>
                <div className="capability-list">
                  <p className="eyebrow">CAPABILITIES · {supported.length}</p>
                  <div>
                    {supported.slice(0, 8).map((capability) => (
                      <span key={capability.key}>
                        ✓ {capability.key.replaceAll("_", " ")}
                      </span>
                    ))}
                  </div>
                </div>
                <button type="button" className="secondary-button full-button">
                  Details anzeigen
                </button>
              </article>
            );
          })}
        </section>
      )}
      <div className="info-note">
        <span>i</span>
        <p>
          <strong>Demo Mode</strong>Diese Accounts stammen ausschließlich aus
          dem eindeutig gekennzeichneten Mock-Adapter. Eine echte
          Plattformverbindung wird erst nach OAuth und Providerfreigabe
          angeboten.
        </p>
      </div>
    </>
  );
}
