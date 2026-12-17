const OVERLAY_SELECTOR = "[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']";

/**
 * A page-level Escape (closing the open channel) yields to anything nearer the
 * user: an open overlay, fullscreen media, or a focused field holding text,
 * where Escape losing the draft's context would surprise.
 */
export function escapeClaimedElsewhere(): boolean {
  if (document.querySelector(OVERLAY_SELECTOR)) return true;
  if (document.fullscreenElement) return true;
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return active.value !== "";
  if (active instanceof HTMLSelectElement) return true;
  if (active.isContentEditable) return (active.textContent ?? "") !== "";
  return false;
}
