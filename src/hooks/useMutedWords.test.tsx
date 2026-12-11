import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";

import { MutedWordExemptProvider } from "@/components/MutedWordExemptProvider";
import { AppContext, defaultConfig, type AppContextType } from "@/contexts/AppContext";
import { useMutedWordFilter } from "@/hooks/useMutedWords";

const FRIEND = "1".repeat(64);
const STRANGER = "2".repeat(64);
const follows = vi.hoisted(() => ({ enabled: [] as boolean[], data: { pubkeys: ["1".repeat(64)] } }));

vi.mock("@/hooks/useFollowList", () => ({
  useFollowList: (enabled: boolean) => {
    follows.enabled.push(enabled);
    return { data: follows.data };
  },
}));

function filterWith(config: Partial<AppContextType["config"]>) {
  const value = { config: { ...defaultConfig, ...config }, updateConfig: () => {} } as unknown as AppContextType;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AppContext.Provider value={value}>
      <MutedWordExemptProvider>{children}</MutedWordExemptProvider>
    </AppContext.Provider>
  );
  return renderHook(() => useMutedWordFilter(), { wrapper }).result.current;
}

describe("useMutedWordFilter", () => {
  const scam = (pubkey: string) => ({ pubkey, content: "see is.gd/x" });

  it("applies to everyone by default, without asking for the follow list", () => {
    follows.enabled.length = 0;
    const filter = filterWith({ mutedWords: ["is.gd"] });
    expect(filter?.(scam(FRIEND))).toBe(true);
    expect(filter?.(scam(STRANGER))).toBe(true);
    expect(follows.enabled).not.toContain(true);
  });

  it("passes over people the user follows with the setting on", () => {
    const filter = filterWith({ mutedWords: ["is.gd"], exemptFollowsFromMutedWords: true });
    expect(filter?.(scam(FRIEND))).toBe(false);
    expect(filter?.(scam(STRANGER))).toBe(true);
  });

  it("is null with no words set", () => {
    expect(filterWith({ exemptFollowsFromMutedWords: true })).toBeNull();
  });
});
