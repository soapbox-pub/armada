import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedIdentity: () => ({ displayName: "", color: undefined, label: undefined }),
}));

import { MessageRow } from "@/components/chat/MessageRow";
import { UndividedRowsContext } from "@/components/chat/undividedRows";
import { AppContext, type AppContextType } from "@/contexts/AppContext";
import { fullDateTime, shortClockTime } from "@/lib/formatTime";

import type { ReactNode } from "react";

const CREATED_AT = Date.UTC(2024, 2, 5, 15, 7) / 1000;

function shownTime(absoluteTimestamps: boolean, undivided: boolean): string | null | undefined {
  const context = {
    config: { absoluteTimestamps, blossomServerMetadata: { servers: [] }, mediaProxies: [] },
    updateConfig: vi.fn(),
  } as unknown as AppContextType;
  const wrap = (children: ReactNode) => (
    <AppContext.Provider value={context}>
      <UndividedRowsContext.Provider value={undivided}>{children}</UndividedRowsContext.Provider>
    </AppContext.Provider>
  );
  const { container } = render(wrap(
    <MessageRow pubkey={"a".repeat(64)} identityOverride={{ name: "Ana" }} createdAt={CREATED_AT}>
      hello
    </MessageRow>,
  ));
  return container.querySelector("time")?.textContent;
}

describe("MessageRow timestamp", () => {
  afterEach(cleanup);

  it("shows only the clock time in a timeline, where day dividers carry the date", () => {
    expect(shownTime(true, false)).toBe(shortClockTime(CREATED_AT));
  });

  it("shows the date with the time where rows have no day dividers", () => {
    const shown = shownTime(true, true);
    expect(shown).toBe(fullDateTime(CREATED_AT));
    expect(shown).toContain("2024");
  });

  it("keeps the relative time when message times are off", () => {
    expect(shownTime(false, true)).not.toContain("2024");
  });
});
