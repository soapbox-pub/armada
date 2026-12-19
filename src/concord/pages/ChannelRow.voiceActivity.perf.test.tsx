import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createVoiceActivityStore, VoiceActivityContext, VoiceActivityStoreContext, type VoiceActivityContextType } from "@/contexts/VoiceActivityContext";
import type { Channel, Community } from "@/concord/lib/types";

/**
 * A speaker change in the active call re-renders only the call's own `ChannelRow`,
 * not every row in the sidebar (each once read the whole per-frame voice context).
 *
 * Renders are counted at a hook every row calls once per render (`useMutes`): a
 * `<Profiler>` does not report a memoized child re-rendered by context alone.
 */

const reads = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/concord/hooks/useVoice", async (orig) => ({
  ...(await orig<typeof import("@/concord/hooks/useVoice")>()),
  useVoiceBroker: () => ({ data: undefined, isLoading: false }),
  useVoicePresence: () => ({ present: [], claims: [], otherTransport: [] }),
}));
vi.mock("@/hooks/useMutes", async (orig) => ({
  ...(await orig<typeof import("@/hooks/useMutes")>()),
  useMutes: () => { reads.n++; return { isConcordChannelMuted: () => false }; },
}));
vi.mock("@/hooks/useNotifLevels", async (orig) => ({
  ...(await orig<typeof import("@/hooks/useNotifLevels")>()),
  useNotifLevels: () => ({
    chosen: { concordChannelLevel: () => "all" },
    setLevel: () => {},
    muteUntil: () => undefined,
    setMute: () => {},
    unmute: () => {},
  }),
}));
vi.mock("@/concord/hooks/useVoiceActions", async (orig) => ({ ...(await orig<typeof import("@/concord/hooks/useVoiceActions")>()), useVoiceActionsFor: () => undefined }));
vi.mock("@nostrify/react", async (orig) => ({ ...(await orig<typeof import("@nostrify/react")>()), useNostr: () => ({ nostr: {} }) }));

import { ChannelRow } from "@/concord/pages/ConcordPage";
import { TooltipProvider } from "@/components/ui/tooltip";

const community = { idHex: "c0ffee", relays: [], name: "Test" } as unknown as Community;
const channels = Array.from({ length: 40 }, (_, i) => ({ idHex: `chan${i}`, name: `channel-${i}`, isPrivate: false }) as unknown as Channel);
const noop = () => {};
const EMPTY = new Set<string>();
const ROOM = ["a".repeat(64), "b".repeat(64), "c".repeat(64)];

let setSpeaking: (s: ReadonlySet<string>) => void = noop;
function Harness({ children }: { children: ReactNode }) {
  const [speaking, set] = useState<ReadonlySet<string>>(EMPTY);
  setSpeaking = set;
  // As CallProvider: one value object, replaced only when one of its sets changes.
  const [value, setValue] = useState<VoiceActivityContextType>(() => ({
    speakingPubkeys: speaking, mutedPubkeys: EMPTY, streamingPubkeys: EMPTY, watchedStreams: EMPTY, raisedHands: EMPTY, voiceRoomPubkeys: null,
  }));
  if (value.speakingPubkeys !== speaking) setValue({ ...value, speakingPubkeys: speaking });
  const [store] = useState(() => createVoiceActivityStore(value));
  useLayoutEffect(() => store.set(value), [store, value]);
  return (
    <VoiceActivityContext.Provider value={value}>
      <VoiceActivityStoreContext.Provider value={store}>{children}</VoiceActivityStoreContext.Provider>
    </VoiceActivityContext.Provider>
  );
}

afterEach(cleanup);

describe("ChannelRow under voice activity", () => {
  it("[perf] a speaker change re-renders only the call's own row", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
        <Harness>
          {channels.map((c, i) => (
            <ChannelRow key={c.idHex} community={community} channel={c} active={false} inCall={i === 0} onSelect={noop} onJoinVoice={noop} />
          ))}
        </Harness>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const SPEAKER_CHANGES = 20;
    reads.n = 0;
    const t = performance.now();
    for (let i = 0; i < SPEAKER_CHANGES; i++) act(() => setSpeaking(new Set([ROOM[i % ROOM.length]])));
    const ms = performance.now() - t;
    console.log(`[perf] ${SPEAKER_CHANGES} speaker changes × ${channels.length} rows (one in the call): ${reads.n} row renders, ${(ms / SPEAKER_CHANGES).toFixed(1)}ms per change`);
    expect(reads.n).toBe(SPEAKER_CHANGES);
  });
});
