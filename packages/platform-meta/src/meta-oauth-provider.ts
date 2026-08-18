import {
  OAuthProviderError,
  type OAuthDiscoveredAccount,
  type OAuthProvider,
  type OAuthTokenBundle,
} from "@social-man/oauth-core";
import { z } from "zod";

import { metaCapabilitiesForScopes } from "./meta-capabilities.js";

const MAX_PROVIDER_RESPONSE_BYTES = 2 * 1024 * 1024;
const FACEBOOK_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "pages_manage_engagement",
  "pages_manage_metadata",
  "read_insights",
] as const;
const INSTAGRAM_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_comments",
  "instagram_manage_insights",
] as const;

const tokenSchema = z.looseObject({
  access_token: z.string().min(1).max(16_384),
  token_type: z.string().max(100).optional(),
  expires_in: z.number().int().positive().optional(),
});
const permissionsSchema = z.looseObject({
  data: z
    .array(
      z.looseObject({
        permission: z.string().min(1).max(160),
        status: z.string().max(80),
      }),
    )
    .max(200),
});
const instagramAccountSchema = z.looseObject({
  id: z.string().min(1).max(500),
  username: z.string().min(1).max(500).optional(),
  name: z.string().min(1).max(500).optional(),
});
const pagesSchema = z.looseObject({
  data: z
    .array(
      z.looseObject({
        id: z.string().min(1).max(500),
        name: z.string().min(1).max(500),
        access_token: z.string().min(1).max(16_384),
        tasks: z.array(z.string().min(1).max(160)).max(100).default([]),
        instagram_business_account: instagramAccountSchema.optional(),
      }),
    )
    .max(100),
  paging: z.looseObject({ next: z.url().max(8_192).optional() }).optional(),
});
const providerErrorSchema = z.looseObject({
  error: z
    .looseObject({
      code: z.number().int().optional(),
      error_subcode: z.number().int().optional(),
      type: z.string().max(100).optional(),
    })
    .optional(),
});

export interface MetaOAuthProviderOptions {
  readonly platform: "facebook" | "instagram";
  readonly appId: string;
  readonly appSecret: string;
  readonly loginConfigurationId: string;
  readonly graphVersion?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}

async function boundedJson(response: Response): Promise<unknown> {
  const advertised = Number(response.headers.get("content-length"));
  if (Number.isFinite(advertised) && advertised > MAX_PROVIDER_RESPONSE_BYTES) {
    throw new Error("Meta response exceeds the size limit");
  }
  if (response.body === null) throw new Error("Meta response body is missing");
  const reader: ReadableStreamDefaultReader<Uint8Array> = (
    response.body as ReadableStream<Uint8Array>
  ).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    total += result.value.byteLength;
    if (total > MAX_PROVIDER_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("Meta response exceeds the size limit");
    }
    chunks.push(result.value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(body)) as unknown;
}

async function validatedJson<Output>(
  response: Response,
  schema: z.ZodType<Output>,
  operation: string,
): Promise<Output> {
  if (!response.ok) {
    let providerCode: string | undefined;
    try {
      const parsed = providerErrorSchema.safeParse(await boundedJson(response));
      if (parsed.success) {
        const code = parsed.data.error?.code;
        const subcode = parsed.data.error?.error_subcode;
        providerCode =
          code === undefined
            ? parsed.data.error?.type
            : `META_${String(code)}${subcode === undefined ? "" : `_${String(subcode)}`}`;
      }
    } catch {
      // Provider bodies are optional and never copied into errors.
    }
    const retryAfterSeconds = Number(response.headers.get("retry-after"));
    throw new OAuthProviderError(
      `${operation} failed with HTTP ${String(response.status)}`,
      {
        ...(providerCode === undefined ? {} : { providerCode }),
        retryable: response.status === 429 || response.status >= 500,
        reauthorizationRequired:
          response.status === 401 || response.status === 403,
        ...(Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
          ? { retryAfter: new Date(Date.now() + retryAfterSeconds * 1_000) }
          : {}),
      },
    );
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new Error(`${operation} returned an invalid content type`);
  }
  const parsed = schema.safeParse(await boundedJson(response));
  if (!parsed.success)
    throw new Error(`${operation} returned an invalid response`);
  return parsed.data;
}

export class MetaOAuthProvider implements OAuthProvider {
  public readonly slug: "facebook" | "instagram";
  public readonly displayName: "Facebook Pages" | "Instagram Professional";
  public readonly scopes: readonly string[];
  private readonly request: typeof fetch;
  private readonly now: () => Date;
  private readonly graphVersion: `v${number}.0`;

  public constructor(private readonly options: MetaOAuthProviderOptions) {
    if (!/^\d{5,40}$/u.test(options.appId)) {
      throw new Error("Meta app ID is invalid");
    }
    if (options.appSecret.length < 16) {
      throw new Error("Meta app secret is invalid");
    }
    if (!/^\d{5,40}$/u.test(options.loginConfigurationId)) {
      throw new Error("Meta login configuration ID is invalid");
    }
    if (
      options.graphVersion !== undefined &&
      !/^v\d{1,2}\.0$/u.test(options.graphVersion)
    ) {
      throw new Error("Meta Graph API version is invalid");
    }
    this.slug = options.platform;
    this.displayName =
      options.platform === "facebook"
        ? "Facebook Pages"
        : "Instagram Professional";
    this.scopes =
      options.platform === "facebook" ? FACEBOOK_SCOPES : INSTAGRAM_SCOPES;
    this.request = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.graphVersion = (options.graphVersion ?? "v26.0") as `v${number}.0`;
  }

  public authorizationUrl(input: {
    readonly state: string;
    readonly codeChallenge: string;
    readonly redirectUri: string;
  }): URL {
    const url = new URL(
      `https://www.facebook.com/${this.graphVersion}/dialog/oauth`,
    );
    url.search = new URLSearchParams({
      client_id: this.options.appId,
      config_id: this.options.loginConfigurationId,
      override_default_response_type: "true",
      redirect_uri: input.redirectUri,
      response_type: "code",
      scope: this.scopes.join(","),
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
    const shortToken = await this.tokenRequest(
      {
        client_id: this.options.appId,
        client_secret: this.options.appSecret,
        code: input.code,
        redirect_uri: input.redirectUri,
      },
      "Meta authorization-code exchange",
      input.signal,
    );
    const longToken = await this.tokenRequest(
      {
        client_id: this.options.appId,
        client_secret: this.options.appSecret,
        fb_exchange_token: shortToken.access_token,
        grant_type: "fb_exchange_token",
      },
      "Meta long-lived token exchange",
      input.signal,
    );
    const permissionsUrl = this.graphUrl("me/permissions");
    permissionsUrl.searchParams.set("limit", "200");
    const permissions = await validatedJson(
      await this.request(permissionsUrl, {
        headers: { authorization: `Bearer ${longToken.access_token}` },
        redirect: "error",
        signal: input.signal,
      }),
      permissionsSchema,
      "Meta permission discovery",
    );
    const expiresIn = longToken.expires_in ?? shortToken.expires_in;
    return {
      accessToken: longToken.access_token,
      refreshToken: null,
      tokenType: longToken.token_type ?? shortToken.token_type ?? "Bearer",
      grantedScopes: permissions.data
        .filter((permission) => permission.status === "granted")
        .map((permission) => permission.permission),
      accessExpiresAt:
        expiresIn === undefined
          ? null
          : new Date(this.now().getTime() + expiresIn * 1_000),
      refreshExpiresAt: null,
    };
  }

  public async discoverAccounts(input: {
    readonly tokens: OAuthTokenBundle;
    readonly signal: AbortSignal;
  }): Promise<readonly OAuthDiscoveredAccount[]> {
    const url = this.graphUrl("me/accounts");
    url.search = new URLSearchParams({
      fields:
        "id,name,access_token,tasks,instagram_business_account{id,username,name}",
      limit: "100",
    }).toString();
    const pages = await validatedJson(
      await this.request(url, {
        headers: { authorization: `Bearer ${input.tokens.accessToken}` },
        redirect: "error",
        signal: input.signal,
      }),
      pagesSchema,
      "Meta managed-account discovery",
    );
    if (pages.paging?.next !== undefined) {
      throw new OAuthProviderError(
        "Meta account discovery exceeds the supported 100-account connection batch",
        { retryable: false, reauthorizationRequired: false },
      );
    }
    return pages.data.flatMap((page) => {
      const instagram = page.instagram_business_account;
      if (this.slug === "instagram" && instagram === undefined) return [];
      const providerAccountId =
        this.slug === "facebook" ? page.id : (instagram?.id ?? "");
      const displayName =
        this.slug === "facebook"
          ? page.name
          : (instagram?.name ?? instagram?.username ?? providerAccountId);
      const username =
        this.slug === "facebook" ? null : (instagram?.username ?? null);
      const identity: OAuthDiscoveredAccount = {
        providerAccountId,
        displayName,
        username,
        accountType: this.slug === "facebook" ? "PAGE" : "PROFESSIONAL",
        metadata: {
          pageId: page.id,
          tasks: page.tasks,
          discovery: "meta-graph-api",
        },
        capabilities: metaCapabilitiesForScopes(
          this.slug,
          input.tokens.grantedScopes,
          page.tasks,
        ),
        tokens: {
          ...input.tokens,
          accessToken: page.access_token,
        },
      };
      return [identity];
    });
  }

  private graphUrl(path: string): URL {
    return new URL(
      `https://graph.facebook.com/${this.graphVersion}/${path.replace(/^\/+/, "")}`,
    );
  }

  private async tokenRequest(
    parameters: Readonly<Record<string, string>>,
    operation: string,
    signal: AbortSignal,
  ): Promise<z.output<typeof tokenSchema>> {
    const url = this.graphUrl("oauth/access_token");
    const response = await this.request(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(parameters),
      redirect: "error",
      signal,
    });
    return await validatedJson(response, tokenSchema, operation);
  }
}
