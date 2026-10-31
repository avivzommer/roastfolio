/**
 * Symmetric encryption for the case-study passwords designers hand us.
 *
 * AES-256-GCM, key from CASE_PASSWORD_KEY (32 bytes, hex). Kept separate from
 * ADMIN_SECRET on purpose: rotating the admin secret (to log everyone out)
 * must not make every stored password unreadable.
 *
 * Ciphertext format: `<iv>.<authTag>.<data>`, each base64url.
 *
 * When the key is missing, `canEncryptSecrets()` is false and callers fall
 * back to the old behavior — use the password for the crawl, store nothing.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function getKey(): Buffer | null {
  const hex = process.env.CASE_PASSWORD_KEY;
  if (!hex) return null;
  const key = Buffer.from(hex, "hex");
  if (key.length !== 32) {
    console.warn(
      "[secret-box] CASE_PASSWORD_KEY must be 32 bytes of hex (64 chars); ignoring it.",
    );
    return null;
  }
  return key;
}

export function canEncryptSecrets(): boolean {
  return getKey() !== null;
}

export function encryptSecret(plain: string): string | null {
  const key = getKey();
  if (!key) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, data].map((b) => b.toString("base64url")).join(".");
}

/** Returns null when the key is missing, rotated, or the value is corrupt. */
export function decryptSecret(sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  const key = getKey();
  if (!key) return null;
  const [iv, tag, data] = sealed.split(".");
  if (!iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(iv, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(data, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}
