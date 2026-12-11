import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { proxy } from "@/proxy";

const USER = "dispatch";
const PASS = "bot pass:with-colon";
const KEYS = ["APP_LOGIN_USERNAME", "APP_LOGIN_PASSWORD", "VERCEL"] as const;

const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
const call = (path: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(`http://localhost${path}`, { headers }));
const passedThrough = (res: Response) => res.headers.get("x-middleware-next") === "1";

beforeEach(() => KEYS.forEach((k) => delete process.env[k]));
afterEach(() => KEYS.forEach((k) => delete process.env[k]));

describe("app login", () => {
  beforeEach(() => {
    process.env.APP_LOGIN_USERNAME = USER;
    process.env.APP_LOGIN_PASSWORD = PASS;
  });

  it("asks for a login on the page and every API", () => {
    for (const path of ["/", "/api/tasks", "/api/tasks/x/run", "/api/xcelerator/documents"]) {
      const res = call(path);
      expect(res.status, path).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/^Basic realm=/);
    }
  });

  it("lets the right login through and rejects others", () => {
    expect(passedThrough(call("/", { Authorization: basic(USER, PASS) }))).toBe(true);
    expect(call("/", { Authorization: basic(USER, "wrong") }).status).toBe(401);
    expect(call("/", { Authorization: `Bearer ${PASS}` }).status).toBe(401);
  });
});

describe("login not configured", () => {
  it("stays open locally", () => {
    expect(passedThrough(call("/"))).toBe(true);
  });

  it("stays open on Vercel", () => {
    process.env.VERCEL = "1";
    expect(passedThrough(call("/"))).toBe(true);
  });
});
