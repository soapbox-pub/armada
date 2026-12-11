import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DesktopTitleBar, installDesktopTitleBar } from "@/components/DesktopTitleBar";
import { syncDesktopTitleBarColors } from "@/lib/desktop";

function shell(titleBar: unknown) {
  const setTitleBarColors = vi.fn();
  window.armadaDesktop = { isDesktop: true, titleBar, setTitleBarColors } as unknown as Window["armadaDesktop"];
  return { setTitleBarColors };
}

afterEach(() => {
  delete window.armadaDesktop;
  document.documentElement.classList.remove("desktop-title-bar-on");
  document.documentElement.style.removeProperty("--desktop-title-bar-height");
});

describe("DesktopTitleBar", () => {
  it("draws nothing on the web, on an older shell, or with the system frame", () => {
    expect(render(<DesktopTitleBar />).container.innerHTML).toBe("");
    shell(undefined);
    expect(render(<DesktopTitleBar />).container.innerHTML).toBe("");
    shell(null);
    installDesktopTitleBar();
    expect(render(<DesktopTitleBar />).container.innerHTML).toBe("");
    expect(document.documentElement.classList.contains("desktop-title-bar-on")).toBe(false);
  });

  it("draws a draggable bar at the shell's height and insets the app below it", () => {
    shell({ height: 32, controls: "right" });
    installDesktopTitleBar();
    const { container } = render(<DesktopTitleBar />);
    const bar = container.querySelector<HTMLElement>("[data-desktop-title-bar]");
    expect(bar?.className).toContain("desktop-title-bar");
    expect(bar?.style.height).toBe("32px");
    expect(bar?.textContent).toContain("Armada");
    expect(document.documentElement.classList.contains("desktop-title-bar-on")).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--desktop-title-bar-height")).toBe("32px");
  });

  it("sends the theme to the window controls only when the shell draws them", () => {
    const off = shell(null);
    syncDesktopTitleBarColors("#100b15", "#efe9dc");
    expect(off.setTitleBarColors).not.toHaveBeenCalled();
    const on = shell({ height: 32, controls: "right" });
    syncDesktopTitleBarColors("#100b15", "#efe9dc");
    expect(on.setTitleBarColors).toHaveBeenCalledWith({ background: "#100b15", foreground: "#efe9dc" });
  });
});
