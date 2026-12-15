import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/tasks/route";
import { pgDatabase } from "@/lib/db";
import { setTaskStoreDatabase } from "@/lib/task-store";

const connect = vi.hoisted(() => vi.fn());
vi.mock("pg", () => ({
  Pool: class extends EventEmitter {
    connect = connect;
  },
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => {},
}));

const url = "postgresql://postgres.example:test-password@aws-0-example.pooler.supabase.com:6543/postgres";
const timeout = new Error("Connection terminated due to connection timeout");

function connectedClient() {
  const client = Object.assign(new EventEmitter(), {
    query: vi.fn().mockResolvedValue({ rows: [] }),
    release: vi.fn(),
  });
  connect.mockResolvedValue(client);
  return client;
}

afterEach(() => {
  setTaskStoreDatabase(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  connect.mockReset();
});

describe("PostgreSQL task connections", () => {
  it("explains a web URL in the production database setting without opening a socket", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("SUPABASE_DB_URL", "https://example.supabase.co");
    const response = await GET();
    expect(response.status).toBe(503);
    const { error } = await response.json();
    expect(error).toMatch(/web URL.*Transaction pooler URI.*6543/);
    expect(error).not.toContain("example.supabase.co");
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    url.replace("aws-0-example.pooler.supabase.com", "example.supabase.co"),
    url.replace("postgres.example", "postgres"),
    url.replace("test-password", "[YOUR-PASSWORD]"),
    url.replace(":6543", ":443"),
  ])("rejects a misconfigured Supabase URI before connecting (%#)", (invalid) => {
    expect(() => pgDatabase(invalid)).toThrow(/pooler/i);
    expect(connect).not.toHaveBeenCalled();
  });

  it("recovers from a connection timeout without replaying a transaction", async () => {
    const client = connectedClient();
    connect.mockRejectedValueOnce(timeout);
    await pgDatabase(url).transaction((query) => query("INSERT INTO example DEFAULT VALUES"));
    expect(connect).toHaveBeenCalledTimes(2);
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN", "INSERT INTO example DEFAULT VALUES", "COMMIT"]);
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("does not retry once a statement has been sent", async () => {
    const client = connectedClient();
    client.query.mockRejectedValueOnce(timeout);
    await expect(pgDatabase(url).query("SELECT 1")).rejects.toBe(timeout);
    expect(connect).toHaveBeenCalledOnce();
    expect(client.query).toHaveBeenCalledOnce();
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("does not retry authentication failures or publish driver details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    setTaskStoreDatabase(pgDatabase(url));
    connect.mockRejectedValue(Object.assign(new Error("Rejected account postgres.example"), { code: "28P01" }));
    const response = await GET();
    expect(response.status).toBe(503);
    const { error } = await response.json();
    expect(error).toMatch(/authentication failed/i);
    expect(JSON.stringify([error, log.mock.calls])).not.toContain("postgres.example");
    expect(connect).toHaveBeenCalledOnce();
  });

  it("returns 503 on persistent timeout and lets the next task request recover", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    setTaskStoreDatabase(pgDatabase(url));
    connect.mockRejectedValue(timeout);
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/database.*refresh/i) });
    expect(connect).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(log.mock.calls)).not.toContain("test-password");

    connectedClient();
    const retry = await GET();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ tasks: [] });
  });
});
