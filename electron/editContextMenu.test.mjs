import { createRequire } from "node:module";

import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { editContextMenuTemplate, installEditContextMenu } = require("./editContextMenu.js");

const allFlags = {
  canUndo: true,
  canRedo: true,
  canCut: true,
  canCopy: true,
  canPaste: true,
  canDelete: true,
  canSelectAll: true,
};

const roles = (template) => template.filter((i) => i.role).map((i) => [i.role, i.enabled]);

describe("edit context menu", () => {
  it("offers the edit actions in a text field, with cut/copy/delete only on a selection", () => {
    const empty = editContextMenuTemplate({ isEditable: true, selectionText: "", editFlags: allFlags });
    expect(roles(empty)).toEqual([
      ["undo", true],
      ["redo", true],
      ["cut", false],
      ["copy", false],
      ["paste", true],
      ["delete", false],
      ["selectAll", true],
    ]);
    const selected = editContextMenuTemplate({ isEditable: true, selectionText: "hi", editFlags: allFlags });
    expect(roles(selected).filter(([, on]) => !on)).toEqual([]);
  });

  it("follows Chromium's edit flags", () => {
    const template = editContextMenuTemplate({
      isEditable: true,
      selectionText: "hi",
      editFlags: { ...allFlags, canPaste: false, canUndo: false },
    });
    expect(roles(template)).toContainEqual(["paste", false]);
    expect(roles(template)).toContainEqual(["undo", false]);
  });

  it("puts spelling suggestions first and replaces the word with the one picked", () => {
    const replaceMisspelling = vi.fn();
    const addToDictionary = vi.fn();
    const template = editContextMenuTemplate(
      {
        isEditable: true,
        selectionText: "",
        misspelledWord: "helo",
        dictionarySuggestions: ["hello", "help", "hell", "halo", "hero", "held"],
        editFlags: allFlags,
      },
      { replaceMisspelling, addToDictionary },
    );
    expect(template.slice(0, 5).map((i) => i.label)).toEqual(["hello", "help", "hell", "halo", "hero"]);
    template[0].click();
    expect(replaceMisspelling).toHaveBeenCalledWith("hello");
    template.find((i) => i.label === "Add to Dictionary").click();
    expect(addToDictionary).toHaveBeenCalledWith("helo");
  });

  it("offers only Copy on selected page text, and nothing on a bare right-click", () => {
    expect(roles(editContextMenuTemplate({ isEditable: false, selectionText: "x", editFlags: allFlags })))
      .toEqual([["copy", true]]);
    expect(editContextMenuTemplate({ isEditable: false, selectionText: "", editFlags: allFlags })).toBeNull();
  });

  it("pops the menu up at the click on the window", () => {
    const listeners = {};
    const webContents = { on: (name, fn) => (listeners[name] = fn) };
    const popup = vi.fn();
    const Menu = { buildFromTemplate: vi.fn(() => ({ popup })) };
    const win = {};
    installEditContextMenu(webContents, { Menu, window: () => win });

    listeners["context-menu"]({}, { isEditable: false, selectionText: "", x: 1, y: 2 });
    expect(Menu.buildFromTemplate).not.toHaveBeenCalled();

    listeners["context-menu"]({}, { isEditable: true, selectionText: "", editFlags: allFlags, x: 10, y: 20 });
    expect(popup).toHaveBeenCalledWith({ window: win, x: 10, y: 20 });
  });
});
