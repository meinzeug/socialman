import { createHash, randomBytes, randomUUID } from "node:crypto";

import type {
  CredentialVault,
  EncryptedSecret,
  TokenEnvelope,
} from "./vault.js";
import type {
  OAuthDiscoveredAccount,
  OAuthProvider,
  OAuthTokenBundle,
} from "./provider.js";

const STATE_TTL_MS = 10 * 60_000;

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export interface OAuthStateRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly brandId: string;
  readonly platformSlug: string;
  readonly redirectUri: string;
  readonly codeVerifier: EncryptedSecret;
  readonly expiresAt: Date;
}

export interface StoredOAuthCredential {
  readonly accountId: string;
  readonly workspaceId: string;
  readonly platformSlug: string;
  readonly providerAccountId: string;
  readonly envelope: TokenEnvelope;
}

export interface OAuthRepository {
  createAuthorizationState(
    input: OAuthStateRecord & { readonly stateHash: string },
  ): Promise<void>;
  claimAuthorizationState(input: {
    readonly stateHash: string;
    readonly stateId: string;
    readonly workspaceId: string;
    readonly userId: string;
    readonly now: Date;
  }): Promise<OAuthStateRecord | undefined>;
  completeAuthorization(input: {
    readonly stateId: string;
    readonly workspaceId: string;
    readonly brandId: string;
    readonly platformSlug: string;
    readonly identities: readonly OAuthDiscoveredAccount[];
    readonly envelopes: readonly {
      readonly providerAccountId: string;
      readonly binding: string;
      readonly tokens: OAuthTokenBundle;
      readonly envelope: Awaited<ReturnType<CredentialVault["encryptTokens"]>>;
    }[];
    readonly correlationId: string;
  }): Promise<readonly string[]>;
  failAuthorization(
    stateId: string,
    workspaceId: string,
    safeReason: string,
  ): Promise<void>;
  getCredential(
    workspaceId: string,
    accountId: string,
  ): Promise<StoredOAuthCredential | undefined>;
  getCredentialByProvider(
    workspaceId: string,
    platformSlug: string,
    providerAccountId: string,
  ): Promise<StoredOAuthCredential | undefined>;
  disconnectAccount(input: {
    readonly workspaceId: string;
    readonly accountId: string;
    readonly userId: string;
    readonly providerRevoked: boolean;
    readonly correlationId: string;
  }): Promise<boolean>;
}

export interface OAuthServiceOptions {
  readonly repository: OAuthRepository;
  readonly verifierVault: {
    encrypt(value: string, binding: string): Promise<EncryptedSecret>;
    decrypt(value: EncryptedSecret, binding: string): Promise<string>;
  };
  readonly credentialVault: CredentialVault;
  readonly providers: ReadonlyMap<string, OAuthProvider>;
  readonly now?: () => Date;
  readonly callTimeoutMs?: number;
}

export class OAuthService {
  private readonly now: () => Date;
  private readonly callTimeoutMs: number;

  public constructor(private readonly options: OAuthServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.callTimeoutMs = options.callTimeoutMs ?? 30_000;
  }

  public listProviders(): readonly {
    readonly slug: string;
    readonly displayName: string;
    readonly scopes: readonly string[];
  }[] {
    return [...this.options.providers.values()].map((provider) => ({
      slug: provider.slug,
      displayName: provider.displayName,
      scopes: provider.scopes,
    }));
  }

  public async begin(input: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly brandId: string;
    readonly platformSlug: string;
    readonly redirectUri: string;
  }): Promise<{
    readonly authorizationUrl: string;
    readonly expiresAt: string;
  }> {
    const provider = this.options.providers.get(input.platformSlug);
    if (provider === undefined)
      throw new Error("OAuth provider is not configured");
    const stateSecret = base64Url(randomBytes(32));
    const codeVerifier = base64Url(randomBytes(64));
    const stateId = randomUUID();
    const state = `${input.workspaceId}.${stateId}.${stateSecret}`;
    const expiresAt = new Date(this.now().getTime() + STATE_TTL_MS);
    const encryptedVerifier = await this.options.verifierVault.encrypt(
      codeVerifier,
      stateId,
    );
    await this.options.repository.createAuthorizationState({
      id: stateId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      brandId: input.brandId,
      platformSlug: input.platformSlug,
      redirectUri: input.redirectUri,
      codeVerifier: encryptedVerifier,
      expiresAt,
      stateHash: sha256(state),
    });
    const authorizationUrl = provider.authorizationUrl({
      state,
      codeChallenge: base64Url(
        createHash("sha256").update(codeVerifier, "utf8").digest(),
      ),
      redirectUri: input.redirectUri,
    });
    return {
      authorizationUrl: authorizationUrl.toString(),
      expiresAt: expiresAt.toISOString(),
    };
  }

  public async complete(input: {
    readonly userId: string;
    readonly state: string;
    readonly expectedPlatformSlug: string;
    readonly code: string;
    readonly correlationId: string;
  }): Promise<{
    readonly accountIds: readonly string[];
    readonly workspaceId: string;
  }> {
    const parsedState = parseOAuthState(input.state);
    const state = await this.options.repository.claimAuthorizationState({
      stateHash: sha256(input.state),
      stateId: parsedState.stateId,
      workspaceId: parsedState.workspaceId,
      userId: input.userId,
      now: this.now(),
    });
    if (state === undefined)
      throw new Error("OAuth state is invalid, expired, or already used");
    if (
      state.id !== parsedState.stateId ||
      state.workspaceId !== parsedState.workspaceId ||
      state.platformSlug !== input.expectedPlatformSlug
    ) {
      await this.options.repository.failAuthorization(
        state.id,
        state.workspaceId,
        "OAuth callback binding mismatch",
      );
      throw new Error(
        "OAuth callback does not match the authorization request",
      );
    }
    const provider = this.options.providers.get(state.platformSlug);
    if (provider === undefined) {
      await this.options.repository.failAuthorization(
        state.id,
        state.workspaceId,
        "Provider is no longer configured",
      );
      throw new Error("OAuth provider is not configured");
    }
    try {
      const verifier = await this.options.verifierVault.decrypt(
        state.codeVerifier,
        state.id,
      );
      const tokens = await provider.exchangeCode({
        code: input.code,
        codeVerifier: verifier,
        redirectUri: state.redirectUri,
        signal: AbortSignal.timeout(this.callTimeoutMs),
      });
      const identities = await provider.discoverAccounts({
        tokens,
        signal: AbortSignal.timeout(this.callTimeoutMs),
      });
      if (identities.length === 0 || identities.length > 100) {
        throw new Error("OAuth provider returned an invalid account set");
      }
      const envelopes = await Promise.all(
        identities.map(async (identity) => {
          let accountTokens = identity.tokens ?? tokens;
          const binding = `${state.workspaceId}:${state.platformSlug}:${identity.providerAccountId}`;
          if (accountTokens.refreshToken === null) {
            const existing =
              await this.options.repository.getCredentialByProvider(
                state.workspaceId,
                state.platformSlug,
                identity.providerAccountId,
              );
            if (existing !== undefined) {
              const previous = await this.options.credentialVault.decryptTokens(
                binding,
                existing.envelope,
              );
              accountTokens = {
                ...accountTokens,
                refreshToken: previous.refreshToken,
              };
            }
          }
          if (
            provider.refreshTokens !== undefined &&
            accountTokens.refreshToken === null
          ) {
            throw new Error(
              "OAuth provider did not issue a required offline credential",
            );
          }
          return {
            providerAccountId: identity.providerAccountId,
            binding,
            tokens: accountTokens,
            envelope: await this.options.credentialVault.encryptTokens(
              binding,
              accountTokens.accessToken,
              accountTokens.refreshToken,
            ),
          };
        }),
      );
      const accountIds = await this.options.repository.completeAuthorization({
        stateId: state.id,
        workspaceId: state.workspaceId,
        brandId: state.brandId,
        platformSlug: state.platformSlug,
        identities,
        envelopes,
        correlationId: input.correlationId,
      });
      return { accountIds, workspaceId: state.workspaceId };
    } catch (error) {
      await this.options.repository.failAuthorization(
        state.id,
        state.workspaceId,
        error instanceof Error ? error.name : "OAuthError",
      );
      throw error;
    }
  }

  public async reject(input: {
    readonly userId: string;
    readonly state: string;
    readonly expectedPlatformSlug: string;
    readonly providerError: string;
  }): Promise<void> {
    const parsedState = parseOAuthState(input.state);
    const state = await this.options.repository.claimAuthorizationState({
      stateHash: sha256(input.state),
      stateId: parsedState.stateId,
      workspaceId: parsedState.workspaceId,
      userId: input.userId,
      now: this.now(),
    });
    if (state?.platformSlug !== input.expectedPlatformSlug) {
      throw new Error("OAuth denial does not match an active request");
    }
    await this.options.repository.failAuthorization(
      state.id,
      state.workspaceId,
      `Provider denied authorization: ${input.providerError}`.slice(0, 160),
    );
  }

  public async disconnect(input: {
    readonly workspaceId: string;
    readonly accountId: string;
    readonly userId: string;
    readonly correlationId: string;
  }): Promise<void> {
    const credential = await this.options.repository.getCredential(
      input.workspaceId,
      input.accountId,
    );
    if (credential === undefined) {
      throw new Error("OAuth account credential was not found");
    }
    const provider = this.options.providers.get(credential.platformSlug);
    let providerRevoked = false;
    if (provider?.revokeToken !== undefined) {
      const binding = `${credential.workspaceId}:${credential.platformSlug}:${credential.providerAccountId}`;
      const tokens = await this.options.credentialVault.decryptTokens(
        binding,
        credential.envelope,
      );
      await provider.revokeToken({
        accessToken: tokens.accessToken,
        signal: AbortSignal.timeout(this.callTimeoutMs),
      });
      providerRevoked = true;
    }
    const disconnected = await this.options.repository.disconnectAccount({
      ...input,
      providerRevoked,
    });
    if (!disconnected) {
      throw new Error("OAuth account was not found");
    }
  }
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export function parseOAuthState(value: string): {
  readonly workspaceId: string;
  readonly stateId: string;
} {
  const [workspaceId, stateId, secret, extra] = value.split(".");
  if (
    workspaceId === undefined ||
    stateId === undefined ||
    secret === undefined ||
    extra !== undefined ||
    !UUID.test(workspaceId) ||
    !UUID.test(stateId) ||
    !/^[A-Za-z0-9_-]{40,100}$/u.test(secret)
  ) {
    throw new Error("OAuth state is malformed");
  }
  return { workspaceId, stateId };
}
