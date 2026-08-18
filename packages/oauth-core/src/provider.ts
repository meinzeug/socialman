export interface OAuthAuthorizationInput {
  readonly state: string;
  readonly codeChallenge: string;
  readonly redirectUri: string;
}

export interface OAuthTokenBundle {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly tokenType: string | null;
  readonly grantedScopes: readonly string[];
  readonly accessExpiresAt: Date | null;
  readonly refreshExpiresAt: Date | null;
}

export interface OAuthDiscoveredAccount {
  readonly providerAccountId: string;
  readonly displayName: string;
  readonly username: string | null;
  readonly accountType: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly capabilities?: readonly OAuthAccountCapability[];
  readonly tokens?: OAuthTokenBundle;
}

export interface OAuthAccountCapability {
  readonly key: string;
  readonly status: "SUPPORTED" | "RESTRICTED" | "UNSUPPORTED" | "UNKNOWN";
  readonly available: boolean;
  readonly requiredScopes: readonly string[];
  readonly missingScopes: readonly string[];
  readonly restrictions: readonly string[];
  readonly reason: string | null;
  readonly sourceUrl: string;
  readonly sourceVerifiedAt: string;
}

export interface OAuthProvider {
  readonly slug: string;
  readonly displayName: string;
  readonly scopes: readonly string[];
  authorizationUrl(input: OAuthAuthorizationInput): URL;
  exchangeCode(input: {
    readonly code: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
    readonly signal: AbortSignal;
  }): Promise<OAuthTokenBundle>;
  discoverAccounts(input: {
    readonly tokens: OAuthTokenBundle;
    readonly signal: AbortSignal;
  }): Promise<readonly OAuthDiscoveredAccount[]>;
  refreshTokens?(input: {
    readonly refreshToken: string;
    readonly signal: AbortSignal;
  }): Promise<OAuthTokenBundle>;
  revokeToken?(input: {
    readonly accessToken: string;
    readonly signal: AbortSignal;
  }): Promise<void>;
}
