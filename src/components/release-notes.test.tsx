import { screen } from "@testing-library/react";

import { ReleaseNotes } from "@/components/release-notes";
import { repositoryLink, safeUrl } from "@/lib/release-notes";
import { expectNoA11yViolations } from "@/test/axe";
import { renderWithProviders } from "@/test/render";

const { openUrl } = vi.hoisted(() => ({ openUrl: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

/** `ExternalLink` only hands links to the opener inside the desktop app. */
function inDesktopApp() {
  const internals = { invoke: vi.fn() };
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: internals, configurable: true });
}

afterEach(() => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  openUrl.mockClear();
});

describe("ReleaseNotes", () => {
  it("renders Markdown: headings, lists, emphasis and code", async () => {
    const { container } = renderWithProviders(
      <ReleaseNotes
        markdown={
          "## Added\n- **Bold** and *italic* with `code`.\n1. First\n#### Detail\nText.\n# Big"
        }
      />,
    );

    expect(screen.getByRole("heading", { level: 3, name: "Added" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Big" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 4, name: "Detail" })).toBeInTheDocument();
    expect(screen.getAllByRole("list")).toHaveLength(2);
    expect(container.querySelector("strong")).toHaveTextContent("Bold");
    expect(container.querySelector("em")).toHaveTextContent("italic");
    expect(container.querySelector("code")).toHaveTextContent("code");
    expect(container.querySelector("h1, h2")).toBeNull();
    await expectNoA11yViolations();
  });

  it("drops raw HTML", () => {
    const { container } = renderWithProviders(
      <ReleaseNotes
        markdown={'Before <b>bold</b> <img src=x onerror="alert(1)">\n\n<script>alert(1)</script>'}
      />,
    );

    expect(container.querySelector("b, img, script")).toBeNull();
    expect(container).not.toHaveTextContent("<b>");
    expect(container).not.toHaveTextContent("alert");
  });

  it("keeps only the text of images, tables and other elements outside the allowed set", () => {
    const { container } = renderWithProviders(
      <ReleaseNotes markdown={"![A picture](https://example.com/x.png)\n\n> Quoted\n\n---"} />,
    );

    expect(container.querySelector("img, blockquote, hr")).toBeNull();
    expect(container).toHaveTextContent("Quoted");
  });

  it("drops a javascript: link and keeps its text", () => {
    const { container } = renderWithProviders(
      <ReleaseNotes markdown="[Click me](javascript:alert(1))" />,
    );

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(container).toHaveTextContent("Click me");
    expect(container.innerHTML).not.toContain("javascript:");
  });

  it("opens a link to the repository in the system browser", async () => {
    inDesktopApp();
    const { user } = renderWithProviders(
      <ReleaseNotes markdown="Fixes [#282](https://github.com/mbalyi/smart-beat/issues/282)." />,
    );

    const link = screen.getByRole("link", { name: "#282" });
    expect(link).toHaveAttribute("href", "https://github.com/mbalyi/smart-beat/issues/282");
    await user.click(link);
    expect(openUrl).toHaveBeenCalledExactlyOnceWith(
      "https://github.com/mbalyi/smart-beat/issues/282",
    );
  });

  it("shows a link to another site as plain text", async () => {
    inDesktopApp();
    const { container } = renderWithProviders(
      <ReleaseNotes markdown="See [the other site](https://example.com/smart-beat) or [a lookalike](https://github.com/mbalyi/smart-beat-evil)." />,
    );

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(container).toHaveTextContent("See the other site or a lookalike.");
    expect(openUrl).not.toHaveBeenCalled();
  });
});

describe("release note links", () => {
  it("lets only https addresses through", () => {
    expect(safeUrl("https://example.com/")).toBe("https://example.com/");
    expect(safeUrl("http://example.com/")).toBe("");
    expect(safeUrl("javascript:alert(1)")).toBe("");
    expect(safeUrl("data:text/html,hi")).toBe("");
    expect(safeUrl("/relative")).toBe("");
  });

  it("opens the repository and pages under it, nothing else", () => {
    expect(repositoryLink("https://github.com/mbalyi/smart-beat")).toBe(
      "https://github.com/mbalyi/smart-beat",
    );
    expect(repositoryLink("https://github.com/mbalyi/smart-beat/pull/12#files")).toBe(
      "https://github.com/mbalyi/smart-beat/pull/12#files",
    );
    expect(repositoryLink("https://github.com/mbalyi/smart-beat-evil")).toBeNull();
    expect(repositoryLink("https://github.com/mbalyi/smart-beat/../other")).toBeNull();
    expect(repositoryLink("https://user@github.com/mbalyi/smart-beat/issues")).toBeNull();
    expect(repositoryLink("https://github.com.evil.example/mbalyi/smart-beat/")).toBeNull();
    expect(repositoryLink("http://github.com/mbalyi/smart-beat/issues")).toBeNull();
  });
});
