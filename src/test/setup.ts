import "@testing-library/jest-dom/vitest";
import { clearMocks } from "@tauri-apps/api/mocks";
import { cleanup } from "@testing-library/react";
import { toast } from "sonner";
import { afterAll, afterEach, beforeEach } from "vitest";

import { installMatchMedia } from "@/test/match-media";
import { removeMediaDevices } from "@/test/media-devices";

// jsdom gaps that Radix UI relies on.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub;
// alphaTab fills this gap with a polyfill that has no disconnect(), which the Radix tooltip calls,
// so put a complete one in place before alphaTab loads.
class IntersectionObserverStub {
  readonly root = null;
  readonly rootMargin = "0px";
  readonly scrollMargin = "0px";
  readonly thresholds: readonly number[] = [0];
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
globalThis.IntersectionObserver ??= IntersectionObserverStub;
// Always replaced: jsdom's own pointer capture only knows pointers that the browser started, so it
// throws for the pointer events that tests dispatch.
Element.prototype.hasPointerCapture = () => false;
Element.prototype.releasePointerCapture = () => {};
Element.prototype.setPointerCapture = () => {};
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
  installMatchMedia({ dark: false });
  // Tests start as someone who used Smart Beat before: both panels open. First-launch tests
  // remove this (#83).
  localStorage.setItem("smart-beat:layout", JSON.stringify({ mixer: true, inspector: true }));
});

afterEach(() => {
  cleanup();
  clearMocks();
  localStorage.clear();
  removeMediaDevices();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("style");
});

// A toast that closes just as a test file ends leaves a 200 ms timer inside sonner (it removes the
// toast after its exit animation). On a slow machine that timer fires after the test environment
// has gone and fails the run with "window is not defined". Files that showed a toast wait for it.
afterAll(async () => {
  if (toast.getHistory().length === 0) return;
  await new Promise((resolve) => setTimeout(resolve, 300));
});
