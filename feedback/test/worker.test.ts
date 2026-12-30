import { generateKeyPairSync, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as entry from "../src/index";
import worker, { bucket, Limiter, type Env } from "../src/index";
import { PER_ADDRESS, PER_DAY, WINDOW_MS } from "../src/limiter";
import { MAX_BODY_BYTES } from "../src/report";
import { report } from "./fixture";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

/** A Durable Object's storage, in memory. */
function storage() {
  const data = new Map<string, unknown>();
  let alarm: number | null = null;
  return {
    data,
    get: async (key: string) => data.get(key),
    put: async (key: string, value: unknown) => void data.set(key, value),
    delete: async (key: string) => data.delete(key),
    list: async () => new Map(data),
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => void (alarm = at),
  };
}

let store: ReturnType<typeof storage>;
let limiter: Limiter;
let env: Env;
let github: ReturnType<typeof vi.fn>;

beforeEach(() => {
  store = storage();
  limiter = new Limiter({ storage: store } as unknown as DurableObjectState);
  env = {
    LIMITER: {
      idFromName: () => "id",
      get: () => ({
        fetch: (url: string, init: RequestInit) => limiter.fetch(new Request(url, init)),
      }),
    } as unknown as DurableObjectNamespace,
    GITHUB_APP_ID: "123",
    GITHUB_APP_INSTALLATION_ID: "456",
    GITHUB_APP_PRIVATE_KEY: privateKey,
  };
  github = vi.fn(async (url: string) =>
    url.endsWith("/access_tokens")
      ? Response.json({ token: "installation-token" }, { status: 201 })
      : Response.json(
          { html_url: "https://github.com/mbalyi/smart-beat/issues/300", number: 300 },
          { status: 201 },
        ),
  );
  vi.stubGlobal("fetch", github);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const post = (body: unknown = report(), address = "203.0.113.7") =>
  worker.fetch(
    new Request("https://x.test/v1/report", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "cf-connecting-ip": address, "content-type": "application/json" },
    }),
    env,
  );

describe("POST /v1/report", () => {
  it("files the issue as the app, with a token for issues of this repository only", async () => {
    const response = await post();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      url: "https://github.com/mbalyi/smart-beat/issues/300",
      number: 300,
    });

    const [[tokenUrl, tokenInit], [issueUrl, issueInit]] = github.mock.calls as [
      string,
      RequestInit & { headers: Record<string, string> },
    ][];
    expect(tokenUrl).toBe("https://api.github.com/app/installations/456/access_tokens");
    expect(JSON.parse(tokenInit!.body as string)).toEqual({
      repositories: ["smart-beat"],
      permissions: { issues: "write" },
    });
    const [header, payload, signature] = tokenInit!.headers.authorization!.slice(7).split(".");
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
    expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toMatchObject({ iss: "123" });

    expect(issueUrl).toBe("https://api.github.com/repos/mbalyi/smart-beat/issues");
    expect(issueInit!.headers.authorization).toBe("Bearer installation-token");
    expect(JSON.parse(issueInit!.body as string)).toMatchObject({
      title: "No sound after unplugging",
      labels: ["user-report", "bug"],
    });
  });

  it("refuses what is not a report, without calling GitHub", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post({ kind: "bug" })).status).toBe(400);
    expect((await post("x".repeat(MAX_BODY_BYTES + 1))).status).toBe(413);
    expect(github).not.toHaveBeenCalled();
  });

  it("answers 503 until the GitHub App is set up", async () => {
    delete env.GITHUB_APP_PRIVATE_KEY;
    expect((await post()).status).toBe(503);
    expect(store.data.size).toBe(0);
  });

  it("allows a few reports per address in ten minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
    for (let i = 0; i < PER_ADDRESS; i += 1) expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(429);
    expect((await post(report(), "203.0.113.8")).status).toBe(201);
    vi.setSystemTime(Date.now() + WINDOW_MS);
    expect((await post()).status).toBe(201);
  });

  it("has a total per day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
    for (let i = 0; i < PER_DAY; i += 1) expect((await post(report(), `a${i}`)).status).toBe(201);
    expect((await post(report(), "another")).status).toBe(429);
    vi.setSystemTime(new Date("2026-12-31T00:00:01Z"));
    expect((await post(report(), "another")).status).toBe(201);
  });

  it("keeps no address, and forgets its hash after the window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await post();
    expect(JSON.stringify([...store.data])).not.toContain("203.0.113.7");
    vi.setSystemTime(Date.now() + WINDOW_MS);
    await limiter.alarm();
    expect([...store.data.keys()].filter((key) => key.startsWith("ip:"))).toEqual([]);
  });

  it("stops a burst at the rate limit binding", async () => {
    env.REPORT_LIMIT = { limit: async () => ({ success: false }) };
    expect((await post()).status).toBe(429);
    expect(github).not.toHaveBeenCalled();
  });

  it("answers 502 when GitHub refuses, without passing its answer on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    github.mockResolvedValue(new Response("secret details", { status: 403 }));
    const response = await post();
    expect(response.status).toBe(502);
    expect(await response.text()).toBe('{"error":"github"}');
  });

  it("counts an IPv6 connection once, whichever of its addresses sends", async () => {
    for (let i = 0; i < PER_ADDRESS; i += 1) {
      expect((await post(report(), `2001:db8:1:2::${i + 1}`)).status).toBe(201);
    }
    expect((await post(report(), "2001:db8:1:2:ffff:ffff:ffff:ffff")).status).toBe(429);
    expect((await post(report(), "2001:db8:1:3::1")).status).toBe(201);
    expect(bucket("2001:0DB8::1")).toBe(bucket("2001:db8:0:0:1::"));
    expect(bucket("::ffff:203.0.113.7")).toBe("::ffff:203.0.113.7");
  });

  it.each<[string, Record<string, string>]>([
    ["a page of another site", { "content-type": "application/json", origin: "https://x.test" }],
    ["a form or a plain text post", { "content-type": "text/plain" }],
  ])("takes nothing from %s", async (_, headers) => {
    const response = await worker.fetch(
      new Request("https://x.test/v1/report", {
        method: "POST",
        body: JSON.stringify(report()),
        headers,
      }),
      env,
    );
    expect(response.status).toBe(403);
    expect(github).not.toHaveBeenCalled();
  });

  it("stops reading a body of unknown length at the limit", async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    const response = await worker.fetch(
      new Request("https://x.test/v1/report", {
        method: "POST",
        body: endless,
        headers: { "content-type": "application/json" },
        duplex: "half",
      } as RequestInit),
      env,
    );
    expect(response.status).toBe(413);
    expect(sent).toBeLessThan(MAX_BODY_BYTES / 1024 + 5);
  });

  // The runtime refuses to start a Worker whose entry module exports anything but handlers.
  it("exports only handlers and classes from its entry", () => {
    for (const [name, value] of Object.entries(entry)) {
      if (name !== "default") expect(typeof value, name).toBe("function");
    }
  });

  it("knows only its one route", async () => {
    const get = await worker.fetch(new Request("https://x.test/v1/report"), env);
    expect(get.status).toBe(405);
    const other = await worker.fetch(new Request("https://x.test/"), env);
    expect(other.status).toBe(404);
  });
});
