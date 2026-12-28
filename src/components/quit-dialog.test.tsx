import { screen, within } from "@testing-library/react";

import { QuitDialog, type UnsavedTab } from "@/components/quit-dialog";
import { expectNoA11yViolations } from "@/test/axe";
import { renderWithProviders } from "@/test/render";

function renderDialog(tabs: UnsavedTab[]) {
  const handlers = {
    onSave: vi.fn(),
    onDiscard: vi.fn(),
    onSaveAll: vi.fn(),
    onDiscardAll: vi.fn(),
    onCancel: vi.fn(),
  };
  const utils = renderWithProviders(<QuitDialog open tabs={tabs} {...handlers} />);
  return { ...utils, ...handlers };
}

const TWO = [
  { id: 1, name: "Riff" },
  { id: 2, name: "Solo" },
];

describe("QuitDialog", () => {
  it("lists every unsaved tab with Save and Discard, and offers Save all and Discard all", async () => {
    renderDialog(TWO);
    const dialog = screen.getByRole("dialog", { name: "Unsaved changes" });
    expect(dialog).toHaveTextContent("2 tabs have changes that are not saved yet");
    const list = within(dialog).getByRole("list", { name: "Tabs with unsaved changes" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Riff"),
      expect.stringContaining("Solo"),
    ]);
    expect(within(rows[0]!).getByRole("button", { name: "Save “Riff”" })).toBeInTheDocument();
    expect(
      within(rows[1]!).getByRole("button", { name: "Discard the changes to “Solo”" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save all" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Discard all" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    await expectNoA11yViolations();
  });

  it("has the dialog look: logo, art and a title for screen readers", () => {
    renderDialog(TWO);
    const logo = screen.getByTestId("unsaved-changes-logo");
    expect(logo).toHaveAttribute("alt", "");
    expect(logo).toHaveAttribute("aria-hidden", "true");
    const hero = document.querySelector('[data-hero="unsaved-changes"]');
    expect(hero).not.toBeNull();
    expect(hero!.closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("says Save and Discard for a single tab", () => {
    renderDialog([{ id: 1, name: "Riff" }]);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("This tab has changes that are not saved yet");
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Discard" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Save all" })).toBeNull();
  });

  it("each button calls its own handler with the tab", async () => {
    const { user, onSave, onDiscard, onSaveAll, onDiscardAll, onCancel } = renderDialog(TWO);
    await user.click(screen.getByRole("button", { name: "Save “Solo”" }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(2);
    await user.click(screen.getByRole("button", { name: "Discard the changes to “Riff”" }));
    expect(onDiscard).toHaveBeenCalledExactlyOnceWith(1);
    await user.click(screen.getByRole("button", { name: "Save all" }));
    expect(onSaveAll).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Discard all" }));
    expect(onDiscardAll).toHaveBeenCalledOnce();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("Cancel and Escape keep the app open", async () => {
    const { user, onCancel, onSaveAll, onDiscardAll } = renderDialog(TWO);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledOnce();
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onSaveAll).not.toHaveBeenCalled();
    expect(onDiscardAll).not.toHaveBeenCalled();
  });
});
