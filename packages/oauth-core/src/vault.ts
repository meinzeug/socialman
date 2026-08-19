import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const WRAP_FORMAT_VERSION = 1;
const KEY_VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;

export interface KeyEncryptionKey {
  readonly version: string;
  readonly key: Uint8Array;
}

export interface KeyEncryptionKeyProvider {
  activeKey(): Promise<KeyEncryptionKey>;
  keyByVersion(version: string): Promise<KeyEncryptionKey>;
}

export interface EncryptedValue {
  readonly ciphertext: Uint8Array;
  readonly nonce: Uint8Array;
  readonly tag: Uint8Array;
}

export interface EncryptedSecret extends EncryptedValue {
  readonly keyVersion: string;
}

export interface TokenEnvelope {
  readonly accessToken: EncryptedValue;
  readonly refreshToken: EncryptedValue | null;
  readonly wrappedDataKey: Uint8Array;
  readonly keyVersion: string;
}

export class LocalKeyEncryptionKeyProvider implements KeyEncryptionKeyProvider {
  private readonly active: KeyEncryptionKey;
  private readonly keys = new Map<string, Uint8Array>();

  public constructor(
    encodedKey: string,
    version = "local-v1",
    decryptionKeys: Readonly<Record<string, string>> = {},
  ) {
    if (!KEY_VERSION.test(version)) {
      throw new Error("Token encryption key version is invalid");
    }
    if (Object.hasOwn(decryptionKeys, version)) {
      throw new Error(
        "Active token encryption key version must not be duplicated",
      );
    }
    const activeKey = this.decodeKey(encodedKey);
    this.active = { version, key: activeKey };
    this.keys.set(version, activeKey);
    for (const [previousVersion, previousEncodedKey] of Object.entries(
      decryptionKeys,
    )) {
      if (!KEY_VERSION.test(previousVersion)) {
        throw new Error("Token decryption key version is invalid");
      }
      this.keys.set(previousVersion, this.decodeKey(previousEncodedKey));
    }
  }

  public activeKey(): Promise<KeyEncryptionKey> {
    return Promise.resolve(this.active);
  }

  public keyByVersion(version: string): Promise<KeyEncryptionKey> {
    const key = this.keys.get(version);
    if (key === undefined) {
      return Promise.reject(
        new Error("Token encryption key version is unavailable"),
      );
    }
    return Promise.resolve({ version, key });
  }

  private decodeKey(encodedKey: string): Uint8Array {
    const decoded = Buffer.from(encodedKey, "base64");
    if (
      decoded.length !== KEY_BYTES ||
      decoded.toString("base64") !== encodedKey
    ) {
      throw new Error(
        "Token encryption key must be canonical base64 for 32 bytes",
      );
    }
    return new Uint8Array(decoded);
  }
}

function encrypt(
  plaintext: Uint8Array,
  key: Uint8Array,
  aad: string,
): EncryptedValue {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    ciphertext: new Uint8Array(ciphertext),
    nonce: new Uint8Array(nonce),
    tag: new Uint8Array(cipher.getAuthTag()),
  };
}

function decrypt(value: EncryptedValue, key: Uint8Array, aad: string): Buffer {
  if (value.nonce.length !== NONCE_BYTES || value.tag.length !== TAG_BYTES) {
    throw new Error("Encrypted token envelope is malformed");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, value.nonce);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(value.tag));
  return Buffer.concat([decipher.update(value.ciphertext), decipher.final()]);
}

function tokenAad(binding: string, kind: "access" | "refresh"): string {
  return `social-man:oauth-token:v1:${binding}:${kind}`;
}

function wrapAad(binding: string, keyVersion: string): string {
  return `social-man:data-key:v1:${binding}:${keyVersion}`;
}

export class CredentialVault {
  public constructor(private readonly keys: KeyEncryptionKeyProvider) {}

  public async encryptTokens(
    binding: string,
    accessToken: string,
    refreshToken: string | null,
  ): Promise<TokenEnvelope> {
    const wrappingKey = await this.keys.activeKey();
    const dataKey = randomBytes(KEY_BYTES);
    const wrapped = encrypt(
      dataKey,
      wrappingKey.key,
      wrapAad(binding, wrappingKey.version),
    );
    const wrappedDataKey = Buffer.concat([
      Buffer.from([WRAP_FORMAT_VERSION]),
      Buffer.from(wrapped.nonce),
      Buffer.from(wrapped.tag),
      Buffer.from(wrapped.ciphertext),
    ]);
    try {
      return {
        accessToken: encrypt(
          Buffer.from(accessToken, "utf8"),
          dataKey,
          tokenAad(binding, "access"),
        ),
        refreshToken:
          refreshToken === null
            ? null
            : encrypt(
                Buffer.from(refreshToken, "utf8"),
                dataKey,
                tokenAad(binding, "refresh"),
              ),
        wrappedDataKey: new Uint8Array(wrappedDataKey),
        keyVersion: wrappingKey.version,
      };
    } finally {
      dataKey.fill(0);
    }
  }

  public async decryptTokens(
    binding: string,
    envelope: TokenEnvelope,
  ): Promise<{
    readonly accessToken: string;
    readonly refreshToken: string | null;
  }> {
    const packed = Buffer.from(envelope.wrappedDataKey);
    if (
      packed.length !== 1 + NONCE_BYTES + TAG_BYTES + KEY_BYTES ||
      packed[0] !== WRAP_FORMAT_VERSION
    ) {
      throw new Error("Wrapped token data key is malformed");
    }
    const wrappingKey = await this.keys.keyByVersion(envelope.keyVersion);
    const dataKey = decrypt(
      {
        nonce: packed.subarray(1, 1 + NONCE_BYTES),
        tag: packed.subarray(1 + NONCE_BYTES, 1 + NONCE_BYTES + TAG_BYTES),
        ciphertext: packed.subarray(1 + NONCE_BYTES + TAG_BYTES),
      },
      wrappingKey.key,
      wrapAad(binding, envelope.keyVersion),
    );
    try {
      return {
        accessToken: decrypt(
          envelope.accessToken,
          dataKey,
          tokenAad(binding, "access"),
        ).toString("utf8"),
        refreshToken:
          envelope.refreshToken === null
            ? null
            : decrypt(
                envelope.refreshToken,
                dataKey,
                tokenAad(binding, "refresh"),
              ).toString("utf8"),
      };
    } finally {
      dataKey.fill(0);
    }
  }
}

export class TransientSecretVault {
  public constructor(private readonly keys: KeyEncryptionKeyProvider) {}

  public async encrypt(
    value: string,
    binding: string,
  ): Promise<EncryptedSecret> {
    const key = await this.keys.activeKey();
    return {
      ...encrypt(
        Buffer.from(value, "utf8"),
        key.key,
        `social-man:oauth-state:v1:${binding}:${key.version}`,
      ),
      keyVersion: key.version,
    };
  }

  public async decrypt(
    value: EncryptedSecret,
    binding: string,
  ): Promise<string> {
    const key = await this.keys.keyByVersion(value.keyVersion);
    return decrypt(
      value,
      key.key,
      `social-man:oauth-state:v1:${binding}:${key.version}`,
    ).toString("utf8");
  }
}
