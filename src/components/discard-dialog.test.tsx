import { screen } from "@testing-library/react";

import { DiscardDialog } from "@/components/discard-dialog";
import { expectNoA11yViolations } from "@/test/axe";
import { renderWithProviders } from "@/test/render";

function renderDialog() {
  const onSave = vi.fn();
  const onDiscard = vi.fn();
  const onCancel = vi.fn();
  const utils = renderWithProviders(
    <DiscardDialog
      songName="Riff"
      open
      onSave={onSave}
      onDiscard={onDiscard}
      onCancel={onCancel}
    />,
  );
  return { ...utils, onSave, onDiscard, onCancel };
}

describe("DiscardDialog", () => {
  it("names the tab, says audio tracks count, and focuses Save", async () => {
    renderDialog();
    const dialog = screen.getByRole("alertdialog", { name: "Save your changes to “Riff”?" });
    expect(dialog).toHaveTextContent("The tab has unsaved changes, audio tracks included.");
    expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
    // Cancel, Discard, Save in reading order.
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Cancel",
      "Discard",
      "Save",
    ]);
    await expectNoA11yViolations();
  });

  it("Save calls only onSave", async () => {
    const { user, onSave, onDiscard, onCancel } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledOnce();
    expect(onDiscard).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("Discard calls only onDiscard", async () => {
    const { user, onSave, onDiscard, onCancel } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDiscard).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("Cancel and Escape call only onCancel", async () => {
    const { user, onSave, onDiscard, onCancel } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledOnce();
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onSave).not.toHaveBeenCalled();
    expect(onDiscard).not.toHaveBeenCalled();
  });
});
