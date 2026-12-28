import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Compares two secrets in constant time, whatever their lengths. */
export function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return expected !== "" && timingSafeEqual(digest(given), digest(expected));
}

/** Meta signs each webhook body with the app secret: `X-Hub-Signature-256: sha256=<hex>`. */
export function isSignedByMeta(
  rawBody: Buffer,
  header: string | null | undefined,
  appSecret: string,
): boolean {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const given = Buffer.from(header.slice("sha256=".length), "hex");
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Signs a media link, so that it opens that one file, until then, without the MCP token. */
export function mediaSignature(messageId: string, expires: string, secret: string): string {
  return createHmac("sha256", secret).update(`media:${messageId}:${expires}`).digest("hex");
}
