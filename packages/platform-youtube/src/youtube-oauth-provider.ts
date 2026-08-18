import {
  OAuthProviderError,
  type OAuthDiscoveredAccount,
  type OAuthProvider,
  type OAuthTokenBundle,
} from "@social-man/oauth-core";
import { z } from "zod";

import { youtubeCapabilitiesForScopes } from "./youtube-platform-adapter.js";

const tokenResponseSchema = z.looseObject({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
});

const channelsResponseSchema = z.looseObject({
  items: z
    .array(
      z.looseObject({
        id: z.string().min(1),
        snippet: z.looseObject({
          title: z.string().min(1),
          customUrl: z.string().optional(),
        }),
      }),
    )
    .max(100),
});

const providerErrorSchema = z.looseObject({
  error: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,100}$/u)
    .optional(),
});

const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube.force-ssl",
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
] as const;

export interface YouTubeOAuthProviderOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}

async function validatedJson<Output>(
  response: Response,
  schema: z.ZodType<Output>,
  operation: string,
): Promise<Output> {
  if (!response.ok) {
    let providerCode: string | undefined;
    try {
      const error = providerErrorSchema.safeParse(await response.json());
      providerCode = error.success ? error.data.error : undefined;
    } catch {
      // Provider error bodies are optional and never included in the public message.
    }
    const retryAfterSeconds = Number(response.headers.get("retry-after"));
    throw new OAuthProviderError(
      `${operation} failed with HTTP ${String(response.status)}`,
      {
        ...(providerCode === undefined ? {} : { providerCode }),
        retryable: response.status === 429 || response.status >= 500,
        reauthorizationRequired:
          response.status === 401 || providerCode === "invalid_grant",
        ...(Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
          ? {
              retryAfter: new Date(Date.now() + retryAfterSeconds * 1_000),
            }
          : {}),
      },
    );
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new Error(`${operation} returned an invalid content type`);
  }
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) {
    throw new Error(`${operation} returned an invalid response`);
  }
  return parsed.data;
}

export class YouTubeOAuthProvider implements OAuthProvider {
  public readonly slug = "youtube";
  public readonly displayName = "YouTube";
  public readonly scopes = YOUTUBE_SCOPES;
  private readonly request: typeof fetch;
  private readonly now: () => Date;

  public constructor(private readonly options: YouTubeOAuthProviderOptions) {
    if (
      options.clientId.trim().length === 0 ||
      options.clientSecret.length < 8
    ) {
      throw new Error("YouTube OAuth credentials are invalid");
    }
    this.request = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  public authorizationUrl(input: {
    readonly state: string;
    readonly codeChallenge: string;
    readonly redirectUri: string;
  }): URL {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      access_type: "offline",
      client_id: this.options.clientId,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
      include_granted_scopes: "true",
      prompt: "consent",
      redirect_uri: input.redirectUri,
      response_type: "code",
      scope: this.scopes.join(" "),
      state: input.state,
    }).toString();
    return url;
  }

  public async exchangeCode(input: {
    readonly code: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
    readonly signal: AbortSignal;
  }): Promise<OAuthTokenBundle> {
    const response = await this.request("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        code: input.code,
        code_verifier: input.codeVerifier,
        grant_type: "authorization_code",
        redirect_uri: input.redirectUri,
      }),
      redirect: "error",
      signal: input.signal,
    });
    return this.toTokenBundle(
      await validatedJson(
        response,
        tokenResponseSchema,
        "YouTube token exchange",
      ),
    );
  }

  public async discoverAccounts(input: {
    readonly tokens: OAuthTokenBundle;
    readonly signal: AbortSignal;
  }): Promise<readonly OAuthDiscoveredAccount[]> {
    const url = new URL("https://www.googleapis.com/youtube/v3/channels");
    url.search = new URLSearchParams({
      mine: "true",
      part: "id,snippet",
      maxResults: "50",
    }).toString();
    const response = await this.request(url, {
      headers: { authorization: `Bearer ${input.tokens.accessToken}` },
      redirect: "error",
      signal: input.signal,
    });
    const channels = await validatedJson(
      response,
      channelsResponseSchema,
      "YouTube channel discovery",
    );
    return channels.items.map((channel) => ({
      providerAccountId: channel.id,
      displayName: channel.snippet.title,
      username: channel.snippet.customUrl ?? null,
      accountType: "CHANNEL",
      metadata: { channelId: channel.id },
      capabilities: youtubeCapabilitiesForScopes(input.tokens.grantedScopes),
    }));
  }

  public async refreshTokens(input: {
    readonly refreshToken: string;
    readonly signal: AbortSignal;
  }): Promise<OAuthTokenBundle> {
    const response = await this.request("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        grant_type: "refresh_token",
        refresh_token: input.refreshToken,
      }),
      redirect: "error",
      signal: input.signal,
    });
    return this.toTokenBundle(
      await validatedJson(
        response,
        tokenResponseSchema,
        "YouTube token refresh",
      ),
    );
  }

  public async revokeToken(input: {
    readonly accessToken: string;
    readonly signal: AbortSignal;
  }): Promise<void> {
    const url = new URL("https://oauth2.googleapis.com/revoke");
    url.searchParams.set("token", input.accessToken);
    const response = await this.request(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      redirect: "error",
      signal: input.signal,
    });
    if (!response.ok) {
      throw new Error(
        `YouTube token revocation failed with HTTP ${String(response.status)}`,
      );
    }
  }

  private toTokenBundle(
    token: z.output<typeof tokenResponseSchema>,
  ): OAuthTokenBundle {
    const now = this.now().getTime();
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? null,
      tokenType: token.token_type ?? "Bearer",
      grantedScopes:
        token.scope === undefined
          ? this.scopes
          : token.scope.split(/\s+/u).filter((scope) => scope.length > 0),
      accessExpiresAt:
        token.expires_in === undefined
          ? null
          : new Date(now + token.expires_in * 1_000),
      refreshExpiresAt:
        token.refresh_token_expires_in === undefined
          ? null
          : new Date(now + token.refresh_token_expires_in * 1_000),
    };
  }
}
