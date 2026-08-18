"use client";

import { useCallback, useEffect, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
  formatDate,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type {
  Brand,
  OAuthProviderSummary,
  SocialAccount,
} from "../../../lib/types";
import { useAuth } from "../../providers";

interface AuthorizationStart {
  readonly authorizationUrl: string;
  readonly expiresAt: string;
}

function tokenLabel(account: SocialAccount): string {
  switch (account.tokenStatus) {
    case "VALID":
      return account.accessExpiresAt === null
        ? "Gültig"
        : `Gültig bis ${formatDate(account.accessExpiresAt)}`;
    case "EXPIRING":
      return `Läuft am ${formatDate(account.accessExpiresAt)} ab`;
    case "EXPIRED":
      return "Abgelaufen";
    case "REVOKED":
      return "Widerrufen";
    case "MISSING":
      return "Credentials fehlen";
    case "NOT_APPLICABLE":
      return "Demo-Credential";
  }
}

export default function AccountsPage() {
  const { session, workspaceId } = useAuth();
  const [accounts, setAccounts] = useState<readonly SocialAccount[] | null>(
    null,
  );
  const [brands, setBrands] = useState<readonly Brand[]>([]);
  const [providers, setProviders] = useState<readonly OAuthProviderSummary[]>(
    [],
  );
  const [brandId, setBrandId] = useState("");
  const [platform, setPlatform] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const membership = session?.workspaces.find(
    (workspace) => workspace.id === workspaceId,
  );
  const canManage =
    membership?.role === "OWNER" || membership?.role === "ADMIN";

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    try {
      const [nextAccounts, nextBrands, nextProviders] = await Promise.all([
        apiRequest<readonly SocialAccount[]>(
          workspacePath(workspaceId, "accounts"),
        ),
        apiRequest<readonly Brand[]>(workspacePath(workspaceId, "brands")),
        apiRequest<readonly OAuthProviderSummary[]>(
          workspacePath(workspaceId, "oauth/providers"),
        ),
      ]);
      setAccounts(nextAccounts);
      setBrands(nextBrands);
      setProviders(nextProviders);
      setBrandId((current) =>
        current.length > 0 ? current : (nextBrands[0]?.id ?? ""),
      );
      setPlatform((current) =>
        current.length > 0 ? current : (nextProviders[0]?.slug ?? ""),
      );
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Accounts konnten nicht geladen werden.",
      );
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const outcome = new URLSearchParams(window.location.search).get("oauth");
    if (outcome === "connected") {
      setNotice("Die Plattformverbindung wurde sicher gespeichert.");
    } else if (outcome === "error") {
      setError(
        "Die Plattform konnte nicht verbunden werden. Bitte prüfe Freigabe, Scopes und Providerstatus.",
      );
    }
    if (outcome !== null) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  const connect = async (
    selectedBrandId = brandId,
    selectedPlatform = platform,
  ): Promise<void> => {
    if (
      workspaceId === null ||
      selectedBrandId.length === 0 ||
      selectedPlatform.length === 0
    ) {
      return;
    }
    setConnecting(true);
    setError(null);
    try {
      const authorization = await apiRequest<AuthorizationStart>(
        workspacePath(workspaceId, "accounts/connect"),
        {
          method: "POST",
          body: JSON.stringify({
            brandId: selectedBrandId,
            platform: selectedPlatform,
          }),
        },
      );
      window.location.assign(authorization.authorizationUrl);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Verbindung konnte nicht gestartet werden.",
      );
      setConnecting(false);
    }
  };

  const disconnect = async (account: SocialAccount): Promise<void> => {
    if (workspaceId === null) return;
    if (
      !window.confirm(
        `${account.displayName} wirklich trennen? Der Provider-Token wird, soweit unterstützt, widerrufen.`,
      )
    ) {
      return;
    }
    setDisconnectingId(account.id);
    setError(null);
    try {
      await apiRequest<void>(
        workspacePath(workspaceId, `accounts/${account.id}`),
        {
          method: "DELETE",
        },
      );
      setNotice(`${account.displayName} wurde getrennt.`);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Account konnte nicht getrennt werden.",
      );
    } finally {
      setDisconnectingId(null);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="CONNECTION CENTER"
        title="Accounts"
        description="Tokenstatus, Scopes und echte Adapterfähigkeiten pro Account."
      />
      {error === null ? null : <ErrorBanner message={error} />}
      {notice === null ? null : (
        <div className="info-note success-note" role="status">
          <span>✓</span>
          <p>{notice}</p>
        </div>
      )}
      <section className="panel account-connect-panel">
        <div>
          <p className="eyebrow">NEUE VERBINDUNG</p>
          <h2>Plattform per OAuth verbinden</h2>
          <p>
            Social MAN speichert ausschließlich verschlüsselte Tokens. Nur
            serverseitig konfigurierte und freigegebene Provider sind
            auswählbar.
          </p>
        </div>
        <div className="account-connect-fields">
          <label className="field">
            <span>Brand</span>
            <select
              value={brandId}
              onChange={(event) => setBrandId(event.target.value)}
            >
              {brands.map((brand) => (
                <option value={brand.id} key={brand.id}>
                  {brand.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Plattform</span>
            <select
              value={platform}
              onChange={(event) => setPlatform(event.target.value)}
              disabled={providers.length === 0}
            >
              {providers.length === 0 ? (
                <option value="">Kein Live-Provider konfiguriert</option>
              ) : null}
              {providers.map((provider) => (
                <option value={provider.slug} key={provider.slug}>
                  {provider.displayName}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="primary-button"
            disabled={
              !canManage ||
              connecting ||
              providers.length === 0 ||
              brandId === ""
            }
            onClick={() => void connect()}
          >
            {connecting ? "Weiterleitung …" : "＋ Account verbinden"}
          </button>
        </div>
      </section>
      {accounts === null ? (
        <LoadingPanel />
      ) : (
        <section className="account-grid">
          {accounts.map((account) => {
            const supported = account.capabilities.filter(
              (capability) => capability.available,
            );
            const providerConfigured = providers.some(
              (provider) => provider.slug === account.platform,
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
                        : account.username.startsWith("@")
                          ? account.username
                          : `@${account.username}`}
                    </span>
                  </div>
                  <StatusBadge value={account.status} />
                </div>
                <div className="account-details">
                  <span>
                    <small>Tokenstatus</small>
                    <strong>{tokenLabel(account)}</strong>
                  </span>
                  <span>
                    <small>Letzte Synchronisierung</small>
                    <strong>{formatDate(account.lastSyncedAt)}</strong>
                  </span>
                  {account.capabilities.some(
                    (capability) =>
                      account.platform !== "mock" &&
                      capability.key === "COMMENTS_READ" &&
                      capability.available,
                  ) ? (
                    <span>
                      <small>Kommentar-Sync / nächster Lauf</small>
                      <strong>
                        {formatDate(account.commentLastSyncedAt)} /{" "}
                        {formatDate(account.commentNextSyncAt)}
                      </strong>
                    </span>
                  ) : null}
                  {account.capabilities.some(
                    (capability) =>
                      account.platform !== "mock" &&
                      capability.key === "ANALYTICS_READ" &&
                      capability.available,
                  ) ? (
                    <span>
                      <small>Analytics-Sync / nächster Lauf</small>
                      <strong>
                        {formatDate(account.analyticsLastSyncedAt)} /{" "}
                        {formatDate(account.analyticsNextSyncAt)}
                      </strong>
                    </span>
                  ) : null}
                </div>
                {account.commentSyncError === null ? null : (
                  <div className="info-note warning-note" role="status">
                    <span>!</span>
                    <p>
                      Kommentar-Sync: {account.commentSyncError} (Fehler{" "}
                      {account.commentSyncFailureCount})
                    </p>
                  </div>
                )}
                {account.analyticsSyncError === null ? null : (
                  <div className="info-note warning-note" role="status">
                    <span>!</span>
                    <p>
                      Analytics-Sync: {account.analyticsSyncError} (Fehler{" "}
                      {account.analyticsSyncFailureCount})
                    </p>
                  </div>
                )}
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
                <details className="account-technical-details">
                  <summary>Technische Details</summary>
                  <p>{account.grantedScopes.length} OAuth-Scopes gewährt</p>
                  <p>
                    Letzter vollständiger Kommentarabgleich:{" "}
                    {formatDate(account.commentLastFullSyncedAt)}
                  </p>
                  <ul>
                    {account.grantedScopes.map((scope) => (
                      <li key={scope}>{scope}</li>
                    ))}
                  </ul>
                </details>
                {canManage && account.platform !== "mock" ? (
                  <div className="account-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!providerConfigured || connecting}
                      onClick={() =>
                        void connect(account.brandId, account.platform)
                      }
                    >
                      Neu autorisieren
                    </button>
                    <button
                      type="button"
                      className="danger-button"
                      disabled={disconnectingId === account.id}
                      onClick={() => void disconnect(account)}
                    >
                      {disconnectingId === account.id ? "Trenne …" : "Trennen"}
                    </button>
                  </div>
                ) : null}
              </article>
            );
          })}
        </section>
      )}
      <div className="info-note">
        <span>i</span>
        <p>
          <strong>Demo Mode</strong>Mock-Accounts bleiben eindeutig vom
          produktiven OAuth-Bestand getrennt. Live-Verbindungen erfordern
          Provider-Credentials, freigegebene Redirect-URIs und gegebenenfalls
          eine App-Prüfung.
        </p>
      </div>
    </>
  );
}
