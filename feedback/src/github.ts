// Files the issue as a GitHub App that may only write issues of this one repository.

import type { Issue } from "./report";

const API = "https://api.github.com";
const REPOSITORY = { owner: "mbalyi", name: "smart-beat" };

export interface GitHubApp {
  appId: string;
  installationId: string;
  /** PKCS#8 PEM (docs/feedback.md shows how to convert the key GitHub gives). */
  privateKey: string;
}

const base64url = (data: ArrayBuffer | string): string => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** The short-lived token that says "I am the app". */
export async function appToken(app: GitHubApp, now = Date.now()): Promise<string> {
  const der = Uint8Array.from(atob(app.privateKey.replace(/-----[^-]+-----|\s/g, "")), (c) =>
    c.charCodeAt(0),
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const seconds = Math.floor(now / 1000);
  const unsigned = [
    base64url(JSON.stringify({ alg: "RS256", typ: "JWT" })),
    // A minute back, for a clock that runs ahead.
    base64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: app.appId })),
  ].join(".");
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${base64url(signature)}`;
}

async function post(path: string, token: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${API}${path}`, {
    method: "POST",
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "user-agent": "smart-beat-feedback",
      "x-github-api-version": "2022-11-28",
    },
    body: JSON.stringify(body),
  });
  // The status only: an answer of GitHub is never passed on or logged.
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

export async function createIssue(
  app: GitHubApp,
  issue: Issue,
): Promise<{ url: string; number: number }> {
  const access = await post(
    `/app/installations/${encodeURIComponent(app.installationId)}/access_tokens`,
    await appToken(app),
    { repositories: [REPOSITORY.name], permissions: { issues: "write" } },
  );
  const created = await post(
    `/repos/${REPOSITORY.owner}/${REPOSITORY.name}/issues`,
    String(access.token),
    issue,
  );
  return { url: String(created.html_url), number: Number(created.number) };
}
