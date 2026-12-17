// The right-click menu for text. Electron shows no context menu of its own, so
// without this a text field (the composer included) offers nothing on
// right-click and spellcheck's suggestions are unreachable. A surface with a
// menu of its own calls preventDefault, and Electron then never emits
// `context-menu`, so this only fills the gap Chromium would have filled.

const MAX_SUGGESTIONS = 5;

/**
 * The menu template for a webContents `context-menu` event's params, or null
 * when there is nothing to offer (a right-click on plain, unselected content).
 */
function editContextMenuTemplate(params, { replaceMisspelling, addToDictionary } = {}) {
  const flags = params.editFlags ?? {};
  const selected = (params.selectionText ?? "").trim() !== "";
  const items = [];

  if (params.isEditable) {
    if (params.misspelledWord) {
      const suggestions = (params.dictionarySuggestions ?? []).slice(0, MAX_SUGGESTIONS);
      for (const word of suggestions) {
        items.push({ label: word, click: () => replaceMisspelling?.(word) });
      }
      if (suggestions.length === 0) items.push({ label: "No suggestions", enabled: false });
      if (addToDictionary) {
        items.push({ label: "Add to Dictionary", click: () => addToDictionary(params.misspelledWord) });
      }
      items.push({ type: "separator" });
    }
    items.push(
      { role: "undo", enabled: flags.canUndo !== false },
      { role: "redo", enabled: flags.canRedo !== false },
      { type: "separator" },
      { role: "cut", enabled: flags.canCut !== false && selected },
      { role: "copy", enabled: flags.canCopy !== false && selected },
      { role: "paste", enabled: flags.canPaste !== false },
      { role: "delete", enabled: flags.canDelete !== false && selected },
      { type: "separator" },
      { role: "selectAll", enabled: flags.canSelectAll !== false },
    );
    return items;
  }

  if (selected) return [{ role: "copy", enabled: flags.canCopy !== false }];
  return null;
}

/** Shows {@link editContextMenuTemplate}'s menu on every right-click it applies to. */
function installEditContextMenu(webContents, { Menu, window }) {
  webContents.on("context-menu", (_event, params) => {
    const template = editContextMenuTemplate(params, {
      replaceMisspelling: (word) => webContents.replaceMisspelling(word),
      addToDictionary: (word) => webContents.session.addWordToSpellCheckerDictionary(word),
    });
    if (!template) return;
    Menu.buildFromTemplate(template).popup({ window: window(), x: params.x, y: params.y });
  });
}

module.exports = { editContextMenuTemplate, installEditContextMenu };
