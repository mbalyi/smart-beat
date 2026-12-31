import { describe, expect, it } from "vitest";
import { LIMITS, neutralTitle, parseReport, quoted, toIssue } from "../src/report";
import { report } from "./fixture";

describe("validation", () => {
  it("takes what the app sends", () => {
    expect(parseReport(report({ contact: "me@example.com" }))).toMatchObject({ kind: "bug" });
    expect(
      parseReport({ kind: "idea", title: "Add a tuner", description: "A tuner, please." }),
    ).toMatchObject({ steps: "", details: [] });
  });

  it.each([
    ["not an object", []],
    ["an unknown field", report({ labels: ["x"] })],
    ["an unknown kind", report({ kind: "rant" })],
    ["a short title", report({ title: " hi " })],
    ["a long title", report({ title: "x".repeat(LIMITS.maxTitle + 1) })],
    ["a short description", report({ description: "no" })],
    ["a long description", report({ description: "x".repeat(LIMITS.maxText + 1) })],
    ["long steps", report({ steps: "x".repeat(LIMITS.maxText + 1) })],
    ["a bad e-mail", report({ contact: "nobody" })],
    ["an unknown detail", report({ diagnostics: { path: "/Users/jane" } })],
    ["a detail of the prototype", report({ diagnostics: { toString: "x" } })],
    ["an unknown system", report({ diagnostics: { os: "beos" } })],
    ["a free-text version", report({ diagnostics: { version: "@everyone" } })],
    ["a free-text failure", report({ diagnostics: { errors: ["see http://x.test"] } })],
    ["too many failures", report({ diagnostics: { errors: Array(11).fill("audio:io (a_b)") } })],
  ])("refuses %s", (_, body) => {
    expect(parseReport(body)).toBeNull();
  });
});

describe("the issue", () => {
  it("notifies nobody and links nowhere from the title", () => {
    const title = neutralTitle("@octocat see #12 GH-3\nat https://x.test or www.x.test");
    for (const live of ["@octocat", "#12", "GH-3", "://", "www.", "\n"]) {
      expect(title).not.toContain(live);
    }
    expect(title.replace(/\u200b/g, "")).toBe(
      "@octocat see #12 GH-3 at https://x.test or www.x.test",
    );
  });

  it("keeps typed text inside a code block it cannot leave", () => {
    const text = "```\n@everyone <img src=x> https://x.test fixes #1\n````";
    const block = quoted(text);
    expect(block.startsWith("`````text\n")).toBe(true);
    expect(block.endsWith("\n`````")).toBe(true);
    expect(block).toContain(text);
  });

  it("has the labels, the text and the diagnostics as a folded table", () => {
    const issue = toIssue(parseReport(report({ steps: "1. Play", contact: "me@example.com" }))!);
    expect(issue.labels).toEqual(["user-report", "bug"]);
    expect(issue.body).toContain("### What happened\n\n```text\nPlayback stays silent");
    expect(issue.body).toContain("### Steps to reproduce\n\n```text\n1. Play\n```");
    expect(issue.body).toContain("### Contact\n\n```text\nme@example.com\n```");
    expect(issue.body).toContain("<summary>Diagnostics</summary>");
    expect(issue.body).toContain("| Last failed actions | `audio:audio (audio_start)` |");
  });

  it("labels ideas and other reports, and leaves out empty parts", () => {
    const body = { title: "Add a tuner", description: "A tuner, please." };
    expect(toIssue(parseReport({ ...body, kind: "idea" })!).labels).toEqual([
      "user-report",
      "enhancement",
    ]);
    const other = toIssue(parseReport({ ...body, kind: "other" })!);
    expect(other.labels).toEqual(["user-report"]);
    expect(other.body).not.toMatch(/Steps|Contact|Diagnostics/);
  });
});
