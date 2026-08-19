#!/usr/bin/env node

import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Backup manifest ${name} is invalid`);
  }
  return value;
}

function digest(value, name) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error(`Backup manifest ${name} is invalid`);
  }
  return value;
}

const [manifestPath, encryptedPath, plaintextPath] = process.argv.slice(2);
if (
  manifestPath === undefined ||
  encryptedPath === undefined ||
  plaintextPath === undefined
) {
  throw new Error(
    "Usage: verify-backup-manifest.mjs <manifest> <encrypted> <plaintext>",
  );
}
const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
if (
  typeof parsed !== "object" ||
  parsed === null ||
  parsed.format !== "social-man-postgresql-backup-v1"
) {
  throw new Error("Backup manifest format is invalid");
}
const encryptedBytes = positiveInteger(
  parsed.encryptedBytes,
  "encryptedBytes",
);
const plaintextBytes = positiveInteger(parsed.plaintextBytes, "plaintextBytes");
const encryptedSha256 = digest(
  parsed.encryptedSha256,
  "encryptedSha256",
);
const plaintextSha256 = digest(parsed.plaintextSha256, "plaintextSha256");
if (
  statSync(encryptedPath).size !== encryptedBytes ||
  statSync(plaintextPath).size !== plaintextBytes ||
  (await sha256(encryptedPath)) !== encryptedSha256 ||
  (await sha256(plaintextPath)) !== plaintextSha256
) {
  throw new Error("Backup artifact does not match its manifest");
}
