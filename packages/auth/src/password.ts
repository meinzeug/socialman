import { argon2id, hash, verify } from "argon2";

import type { PasswordHasher } from "./types.js";

const ARGON2_OPTIONS = {
  type: argon2id,
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
  hashLength: 32,
} as const;

export class Argon2idPasswordHasher implements PasswordHasher {
  public async hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  public async verify(
    passwordHash: string,
    password: string,
  ): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }
}
