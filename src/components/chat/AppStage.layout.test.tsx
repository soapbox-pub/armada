import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppStageSlot } from "./AppStage";
import { APP_STAGE_SLOT_ATTR, CALL_STAGE_SLOT_ATTR, CHAT_RESERVE, APP_STAGE_CHROME, DOCKED_FLOOR } from "./callStageLayout";

const scope = { kind: "dm", conversation: "c1" } as never;

vi.mock("@/hooks/useApps", () => ({
  useApps: () => ({ activeApp: { scope: { kind: "dm", conversation: "c1" } }, registerAppStageSlot: () => () => {} }),
}));
vi.mock("@/contexts/AppsContext", () => ({
  appScopeKey: (s: { kind: string; conversation?: string }) => `${s.kind}:${s.conversation ?? ""}`,
}));

function column(height: number) {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: height });
  document.body.appendChild(el);
  return el;
}

describe("AppStageSlot", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("caps the app's content to what its chat column leaves room for", () => {
    const col = column(900);
    render(<AppStageSlot scope={scope} />, { container: col });
    const slot = col.querySelector(`[${APP_STAGE_SLOT_ATTR}]`) as HTMLElement;
    expect(slot.style.getPropertyValue("--app-stage-max")).toBe(`${900 - CHAT_RESERVE - APP_STAGE_CHROME}px`);
  });

  it("leaves a docked call stage its floor once the call stage slot joins the column", async () => {
    const col = column(900);
    render(<AppStageSlot scope={scope} />, { container: col });
    const slot = col.querySelector(`[${APP_STAGE_SLOT_ATTR}]`) as HTMLElement;
    const call = document.createElement("div");
    call.setAttribute(CALL_STAGE_SLOT_ATTR, "");
    col.prepend(call);
    await waitFor(() =>
      expect(slot.style.getPropertyValue("--app-stage-max")).toBe(`${900 - CHAT_RESERVE - APP_STAGE_CHROME - DOCKED_FLOOR}px`),
    );
  });
});
