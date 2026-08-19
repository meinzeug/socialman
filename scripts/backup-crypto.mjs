#!/usr/bin/env node

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { resolve } from "node:path";
import { pipeline } from "node:stream/promises";

const MAGIC = Buffer.from("SMBACK01", "ascii");
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + NONCE_BYTES;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

function encryptionKey() {
  const keyFile = process.env["BACKUP_ENCRYPTION_KEY_FILE"];
  const configured =
    keyFile === undefined
      ? process.env["BACKUP_ENCRYPTION_KEY"]
      : readFileSync(keyFile, "utf8");
  if (configured === undefined) {
    throw new Error(
      "BACKUP_ENCRYPTION_KEY_FILE or BACKUP_ENCRYPTION_KEY is required",
    );
  }
  const normalized = configured.trim();
  const key = Buffer.from(normalized, "base64");
  if (
    key.length !== 32 ||
    key.toString("base64").replace(/=+$/u, "") !==
      normalized.replace(/=+$/u, "")
  ) {
    throw new Error("Backup encryption key must be canonical 32-byte base64");
  }
  return key;
}

function validatePaths(input, output) {
  const source = resolve(input);
  const destination = resolve(output);
  if (source === destination) {
    throw new Error("Backup input and output must be different files");
  }
  if (!statSync(source).isFile()) {
    throw new Error("Backup input must be a regular file");
  }
  if (existsSync(destination)) {
    throw new Error("Backup output already exists");
  }
  return { source, destination };
}

async function encrypt(input, output) {
  const { source, destination } = validatePaths(input, output);
  const key = encryptionKey();
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  key.fill(0);
  const descriptor = openSync(destination, "wx", 0o600);
  try {
    writeSync(descriptor, Buffer.concat([MAGIC, nonce]), 0, HEADER_BYTES, 0);
    const encrypted = createWriteStream(destination, {
      autoClose: false,
      fd: descriptor,
      start: HEADER_BYTES,
    });
    await pipeline(createReadStream(source), cipher, encrypted);
    const tag = cipher.getAuthTag();
    const position = statSync(destination).size;
    writeSync(descriptor, tag, 0, tag.length, position);
    fsyncSync(descriptor);
  } catch (error) {
    closeSync(descriptor);
    rmSync(destination, { force: true });
    throw error;
  }
  closeSync(descriptor);
}

async function decrypt(input, output) {
  const { source, destination } = validatePaths(input, output);
  const key = encryptionKey();
  const size = statSync(source).size;
  if (size <= HEADER_BYTES + TAG_BYTES) {
    throw new Error("Encrypted backup is truncated");
  }
  const descriptor = openSync(source, "r");
  const header = Buffer.alloc(HEADER_BYTES);
  const tag = Buffer.alloc(TAG_BYTES);
  try {
    if (readSync(descriptor, header, 0, header.length, 0) !== header.length) {
      throw new Error("Encrypted backup header is truncated");
    }
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error("Encrypted backup format is unsupported");
    }
    if (
      readSync(descriptor, tag, 0, tag.length, size - TAG_BYTES) !== tag.length
    ) {
      throw new Error("Encrypted backup authentication tag is truncated");
    }
  } finally {
    closeSync(descriptor);
  }
  const nonce = header.subarray(MAGIC.length);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  key.fill(0);
  decipher.setAuthTag(tag);
  try {
    await pipeline(
      createReadStream(source, {
        start: HEADER_BYTES,
        end: size - TAG_BYTES - 1,
      }),
      decipher,
      createWriteStream(destination, { flags: "wx", mode: 0o600 }),
    );
  } catch (error) {
    rmSync(destination, { force: true });
    throw error;
  }
}

const [operation, input, output] = process.argv.slice(2);
if (
  (operation !== "encrypt" && operation !== "decrypt") ||
  input === undefined ||
  output === undefined
) {
  fail("Usage: backup-crypto.mjs <encrypt|decrypt> <input> <output>");
} else {
  try {
    await (operation === "encrypt"
      ? encrypt(input, output)
      : decrypt(input, output));
  } catch (error) {
    fail(error instanceof Error ? error.message : "Backup crypto failed");
  }
}
