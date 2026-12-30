// `POST /v1/report`: a bug report from the app becomes an issue (docs/feedback.md). Free text goes
// to GitHub and nowhere else: nothing of a report is stored or logged here.

import { createIssue } from "./github";
import { Limiter } from "./limiter";
import { parseReport, toIssue } from "./report";

export { Limiter };

/** Far above the longest report the limits allow. */
export const MAX_BODY_BYTES = 40_000;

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

async function readBody(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return undefined;
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function receive(request: Request, env: Env): Promise<Response> {
  const address = request.headers.get("cf-connecting-ip") ?? "unknown";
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
