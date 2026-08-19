import {
  OAuthProviderError,
  type CredentialVault,
  type OAuthProvider,
  type OAuthTokenBundle,
  type TokenEnvelope,
} from "@social-man/oauth-core";

export interface OAuthRefreshLease {
  readonly credentialId: string;
  readonly workspaceId: string;
  readonly accountId: string;
  readonly providerAccountId: string;
  readonly platformSlug: string;
  readonly attemptNumber: number;
  readonly envelope: TokenEnvelope;
  readonly tokenType: string | null;
  readonly grantedScopes: readonly string[];
  readonly accessExpiresAt: Date | null;
  readonly refreshExpiresAt: Date | null;
}

export interface OAuthRefreshRepository {
  createExpiryWarnings(
    refreshTokenWarningMs: number,
    accessTokenWarningMs: number,
  ): Promise<number>;
  claimDue(
    workerId: string,
    limit: number,
    staleAfterMs: number,
    refreshBeforeMs: number,
  ): Promise<readonly OAuthRefreshLease[]>;
  completeSuccess(input: {
    readonly lease: OAuthRefreshLease;
    readonly workerId: string;
    readonly tokens: OAuthTokenBundle;
    readonly envelope: TokenEnvelope;
    readonly refreshTokenRotated: boolean;
    readonly correlationId: string;
  }): Promise<boolean>;
  completeFailure(input: {
    readonly lease: OAuthRefreshLease;
    readonly workerId: string;
    readonly safeReason: string;
    readonly reauthorizationRequired: boolean;
    readonly nextAttemptAt: Date | null;
    readonly correlationId: string;
  }): Promise<boolean>;
}

export interface OAuthRefreshCycleResult {
  readonly claimed: number;
  readonly warningsCreated: number;
  readonly refreshed: number;
  readonly retried: number;
  readonly reauthorizationRequired: number;
  readonly staleCompletions: number;
}

export interface OAuthRefreshProcessorOptions {
  readonly repository: OAuthRefreshRepository;
  readonly providers: ReadonlyMap<string, OAuthProvider>;
  readonly credentialVault: CredentialVault;
  readonly workerId: string;
  readonly batchSize: number;
  readonly staleAfterMs: number;
  readonly refreshBeforeMs: number;
  readonly callTimeoutMs: number;
  readonly refreshTokenWarningMs?: number;
  readonly accessTokenWarningMs?: number;
  readonly warningScanIntervalMs?: number;
  readonly maxAttempts?: number;
  readonly now?: () => Date;
}

interface RefreshFailure {
  readonly safeReason: string;
  readonly retryable: boolean;
  readonly reauthorizationRequired: boolean;
  readonly retryAfter: Date | null;
}

function safeFailure(error: unknown): RefreshFailure {
  if (error instanceof OAuthProviderError) {
    return {
      safeReason:
        error.providerCode === null
          ? "OAuth provider refresh failed"
          : `OAuth provider refresh failed (${error.providerCode})`,
      retryable: error.retryable,
      reauthorizationRequired: error.reauthorizationRequired,
      retryAfter: error.retryAfter,
    };
  }
  return {
    safeReason: "OAuth credential refresh failed",
    retryable: false,
    reauthorizationRequired: true,
    retryAfter: null,
  };
}

function abortRequested(signal: AbortSignal): boolean {
  return signal.aborted;
}

export class OAuthRefreshProcessor {
  private readonly maxAttempts: number;
  private readonly now: () => Date;
  private readonly refreshTokenWarningMs: number;
  private readonly accessTokenWarningMs: number;
  private readonly warningScanIntervalMs: number;
  private nextWarningScanAt = 0;

  public constructor(private readonly options: OAuthRefreshProcessorOptions) {
    this.maxAttempts = options.maxAttempts ?? 8;
    this.now = options.now ?? (() => new Date());
    this.refreshTokenWarningMs =
      options.refreshTokenWarningMs ?? 30 * 24 * 60 * 60_000;
    this.accessTokenWarningMs =
      options.accessTokenWarningMs ?? 3 * 24 * 60 * 60_000;
    this.warningScanIntervalMs = options.warningScanIntervalMs ?? 60 * 60_000;
  }

  public async processDue(
    signal: AbortSignal,
  ): Promise<OAuthRefreshCycleResult> {
    const totals = {
      claimed: 0,
      warningsCreated: 0,
      refreshed: 0,
      retried: 0,
      reauthorizationRequired: 0,
      staleCompletions: 0,
    };
    if (signal.aborted) return totals;
    const now = this.now().getTime();
    if (now >= this.nextWarningScanAt) {
      totals.warningsCreated =
        await this.options.repository.createExpiryWarnings(
          this.refreshTokenWarningMs,
          this.accessTokenWarningMs,
        );
      this.nextWarningScanAt = now + this.warningScanIntervalMs;
    }
    const leases = await this.options.repository.claimDue(
      this.options.workerId,
      this.options.batchSize,
      this.options.staleAfterMs,
      this.options.refreshBeforeMs,
    );
    totals.claimed = leases.length;
    for (const lease of leases) {
      if (abortRequested(signal)) break;
      const result = await this.refresh(lease, signal);
      if (!result.applied) totals.staleCompletions += 1;
      else totals[result.outcome] += 1;
    }
    return totals;
  }

  private async refresh(
    lease: OAuthRefreshLease,
    parentSignal: AbortSignal,
  ): Promise<{
    readonly applied: boolean;
    readonly outcome: "refreshed" | "retried" | "reauthorizationRequired";
  }> {
    const correlationId = `oauth-refresh:${lease.credentialId}:${String(lease.attemptNumber)}`;
    const provider = this.options.providers.get(lease.platformSlug);
    if (provider?.refreshTokens === undefined) {
      return await this.fail(lease, correlationId, {
        safeReason: "OAuth refresh provider is unavailable",
        retryable: true,
        reauthorizationRequired: false,
        retryAfter: null,
      });
    }
    try {
      const binding = `${lease.workspaceId}:${lease.platformSlug}:${lease.providerAccountId}`;
      const current = await this.options.credentialVault.decryptTokens(
        binding,
        lease.envelope,
      );
      if (current.refreshToken === null) {
        return await this.fail(lease, correlationId, {
          safeReason: "OAuth refresh token is unavailable",
          retryable: false,
          reauthorizationRequired: true,
          retryAfter: null,
        });
      }
      const tokens = await provider.refreshTokens({
        refreshToken: current.refreshToken,
        signal: AbortSignal.any([
          parentSignal,
          AbortSignal.timeout(this.options.callTimeoutMs),
        ]),
      });
      const effectiveTokens: OAuthTokenBundle = {
        ...tokens,
        refreshToken: tokens.refreshToken ?? current.refreshToken,
        grantedScopes:
          tokens.grantedScopes.length === 0
            ? lease.grantedScopes
            : tokens.grantedScopes,
      };
      const envelope = await this.options.credentialVault.encryptTokens(
        binding,
        effectiveTokens.accessToken,
        effectiveTokens.refreshToken,
      );
      const applied = await this.options.repository.completeSuccess({
        lease,
        workerId: this.options.workerId,
        tokens: effectiveTokens,
        envelope,
        refreshTokenRotated: tokens.refreshToken !== null,
        correlationId,
      });
      return { applied, outcome: "refreshed" };
    } catch (error) {
      return await this.fail(lease, correlationId, safeFailure(error));
    }
  }

  private async fail(
    lease: OAuthRefreshLease,
    correlationId: string,
    failure: RefreshFailure,
  ): Promise<{
    readonly applied: boolean;
    readonly outcome: "retried" | "reauthorizationRequired";
  }> {
    const exhausted = lease.attemptNumber >= this.maxAttempts;
    const reauthorizationRequired =
      failure.reauthorizationRequired || !failure.retryable || exhausted;
    const exponentialDelayMs = Math.min(
      60 * 60_000,
      30_000 * 2 ** Math.max(0, lease.attemptNumber - 1),
    );
    const nextAttemptAt = reauthorizationRequired
      ? null
      : (failure.retryAfter ??
        new Date(this.now().getTime() + exponentialDelayMs));
    const applied = await this.options.repository.completeFailure({
      lease,
      workerId: this.options.workerId,
      safeReason: failure.safeReason,
      reauthorizationRequired,
      nextAttemptAt,
      correlationId,
    });
    return {
      applied,
      outcome: reauthorizationRequired ? "reauthorizationRequired" : "retried",
    };
  }
}
