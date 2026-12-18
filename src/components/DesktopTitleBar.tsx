import { CARET, SAIL, WAVES } from "@/components/brand/ArmadaCrest";
import { desktopTitleBar } from "@/lib/desktop";
import { APP_NAME } from "@/lib/platform";

/**
 * The desktop window's title bar, drawn in the theme when the shell hid the OS
 * frame (electron/titleBar.js). The shell keeps the window controls native and
 * paints them from the theme (`syncDesktopTitleBarColors`); this bar is the
 * drag handle, and a double-click on it maximizes as on the OS's own.
 * `titlebar-area-*` place it beside the controls on every platform.
 */
export function DesktopTitleBar() {
  const bar = desktopTitleBar();
  if (!bar) return null;
  return (
    <div
      data-desktop-title-bar=""
      className="desktop-title-bar fixed inset-x-0 top-0 z-[1000] select-none bg-background text-muted-foreground"
      style={{ height: bar.height }}
    >
      <div className="desktop-title-bar-area flex h-full items-center gap-2 px-3">
        <svg viewBox="0 0 128 128" className="size-4 shrink-0 text-primary" aria-hidden>
          <path d={SAIL} fill="currentColor" />
          <path d={CARET} fill="currentColor" />
          {WAVES.map((d) => (
            <path key={d} d={d} fill="hsl(var(--accent2, 180 90% 55%))" />
          ))}
        </svg>
        <span className="truncate text-xs font-medium">{APP_NAME}</span>
      </div>
    </div>
  );
}

/** Before first paint: every pane clears the bar the way it clears a phone's status bar. */
export function installDesktopTitleBar(): void {
  const bar = desktopTitleBar();
  if (!bar) return;
  const root = document.documentElement;
  root.style.setProperty("--desktop-title-bar-height", `${bar.height}px`);
  root.classList.add("desktop-title-bar-on");
}
