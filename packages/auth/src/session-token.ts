import { createHmac, randomBytes } from "node:crypto";

const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export interface IssuedSessionToken {
  readonly token: string;
  readonly tokenHash: string;
}

export class SessionTokenCodec {
  public constructor(private readonly secret: string) {}

  public issue(): IssuedSessionToken {
    const token = randomBytes(32).toString("base64url");
    return { token, tokenHash: this.hashTrustedValue("session-token", token) };
  }

  public hashToken(token: string): string | undefined {
    return SESSION_TOKEN_PATTERN.test(token)
      ? this.hashTrustedValue("session-token", token)
      : undefined;
  }

  public fingerprint(value: string): string {
    return this.hashTrustedValue("request-fingerprint", value);
  }

  private hashTrustedValue(purpose: string, value: string): string {
    return createHmac("sha256", this.secret)
      .update(purpose)
      .update("\0")
      .update(value)
      .digest("hex");
  }
}
