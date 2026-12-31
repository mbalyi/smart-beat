// `POST /v1/report`: a bug report from the app becomes an issue (docs/feedback.md). Free text goes
// to GitHub and nowhere else: nothing of a report is stored or logged here.

import { createIssue } from "./github";
import { Limiter } from "./limiter";
import { MAX_BODY_BYTES, parseReport, toIssue } from "./report";

export { Limiter };

/** The Workers rate limiting binding (see `wrangler.toml`), as far as this Worker uses it. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  LIMITER: DurableObjectNamespace;
  REPORT_LIMIT?: RateLimiter;
  GITHUB_APP_ID?: string;
  GITHUB_APP_INSTALLATION_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/**
 * What the limits count by: an IPv4 address, or the /64 of an IPv6 one, which is what one home
 * connection has to itself.
 */
export function bucket(address: string): string {
  if (!address.includes(":") || address.includes(".")) return address;
  const [head = "", tail] = address.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - front.length - back.length);
  return [...front, ...Array<string>(zeros).fill("0"), ...back]
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(":");
}

/** The body as text, or `undefined` as soon as it is over the limit: the rest is not read. */
async function readText(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return undefined;
  if (!request.body) return "";
  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(value, { stream: true });
  }
}

async function readBody(request: Request): Promise<unknown> {
  const text = await readText(request);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Only the app sends reports. A web page could make its visitors send them: a browser adds
 * `Origin` to such a request, and cannot send JSON to another site without asking first.
 */
const fromTheApp = (request: Request): boolean =>
  !request.headers.has("origin") &&
  (request.headers.get("content-type") ?? "").startsWith("application/json");

async function receive(request: Request, env: Env): Promise<Response> {
  if (!fromTheApp(request)) return json({ error: "forbidden" }, 403);
  const address = bucket(request.headers.get("cf-connecting-ip") ?? "unknown");
  if (env.REPORT_LIMIT && !(await env.REPORT_LIMIT.limit({ key: address })).success) {
    return json({ error: "rate-limited" }, 429);
  }
  const body = await readBody(request);
  if (body === undefined) return json({ error: "too-large" }, 413);
  const report = parseReport(body);
  if (!report) return json({ error: "invalid" }, 400);
  const {
    GITHUB_APP_ID: appId,
    GITHUB_APP_INSTALLATION_ID: installationId,
    GITHUB_APP_PRIVATE_KEY: privateKey,
  } = env;
  if (!appId || !installationId || !privateKey) return json({ error: "not-configured" }, 503);
  const limiter = env.LIMITER.get(env.LIMITER.idFromName("reports"));
  const allowed = await limiter.fetch("https://limiter/", { method: "POST", body: address });
  if (allowed.status !== 200) return json({ error: "rate-limited" }, 429);
  try {
    return json(await createIssue({ appId, installationId, privateKey }, toIssue(report)), 201);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "The issue was not filed.");
    return json({ error: "github" }, 502);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== "/v1/report") return json({ error: "not-found" }, 404);
    return request.method === "POST" ? receive(request, env) : json({ error: "method" }, 405);
  },
} satisfies ExportedHandler<Env>;
