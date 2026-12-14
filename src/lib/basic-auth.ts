// HTTP Basic authentication check for the app login (src/proxy.ts).
//
// Server-only.

import { timingSafeEqual } from "node:crypto";

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * True when the request carries these credentials as
 * "Authorization: Basic base64(username:password)".
 */
export function basicAuthMatches(headers: Headers, username: string, password: string): boolean {
  const auth = headers.get("authorization") ?? "";
  const encoded = auth.match(/^Basic\s+([A-Za-z0-9+/=]+)\s*$/i)?.[1];
  if (!encoded) return false;
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const sep = decoded.indexOf(":");
  if (sep < 0) return false;
  // Compare both parts every time so a wrong username takes as long as a wrong password.
  const userOk = safeEqual(decoded.slice(0, sep), username);
  const passOk = safeEqual(decoded.slice(sep + 1), password);
  return userOk && passOk;
}
