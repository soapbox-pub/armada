import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@nostrify/react", async (orig) => ({
  ...(await orig<typeof import("@nostrify/react")>()),
  useNostr: () => ({ nostr: { query: async () => [] } }),
}));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsTouch: () => false, useIsMobile: () => false }));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useNostrPublish", () => ({ useNostrPublish: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock("@/hooks/useUploadFile", () => ({ useUploadFile: () => ({ mutateAsync: vi.fn() }), useUploadPreflight: () => vi.fn() }));
vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: [], isLoading: false }) }));
vi.mock("@/hooks/useMentionLabels", () => ({ useMentionLabels: () => () => undefined }));
vi.mock("@/hooks/useApps", () => ({ useApps: () => ({ launchApp: vi.fn() }) }));
vi.mock("@/hooks/useMediaPolicy", () => {
  const policy = { proxy: "" };
  return {
    useMediaPolicy: () => policy,
    useMediaPolicyConfig: () => ({}),
    useMediaProxyRotation: () => policy,
    useMediaSrc: (url: string | undefined) => url,
  };
});
vi.mock("@/hooks/useMuteList", () => ({ useMutedPubkeys: () => ({ mutedPubkeys: new Set<string>(), ready: true }) }));
vi.mock("@/hooks/useVoiceRecorder", () => ({
  useVoiceRecorder: () => ({
    isRecording: false,
    isSupported: true,
    liveWaveform: [],
    recordingDuration: 0,
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
    cancelRecording: vi.fn(),
  }),
}));

vi.mock("@/hooks/useBotManifests", () => {
  const manifests = { entries: [], bots: [], profiles: new Map(), isLoading: false };
  return { useBotManifests: () => manifests };
});
vi.mock("@/components/chat/mentionRoster", async (orig) => ({
  ...(await orig<typeof import("@/components/chat/mentionRoster")>()),
  useMentionRoster: () => undefined,
}));

import { ChatComposer } from "@/components/chat/ChatComposer";
import { TooltipProvider } from "@/components/ui/tooltip";

// jsdom has no PointerEvent; a MouseEvent carries the button and coordinates.
globalThis.PointerEvent ??= class extends MouseEvent {} as unknown as typeof PointerEvent;

const queryClient = new QueryClient();

function composer(groupId: string) {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TooltipProvider>
          <ChatComposer key={groupId} relayUrl="dm" groupId={groupId} messages={[]} sendOverride={vi.fn()} placeholder="Message" />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const field = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
const handle = () => {
  const el = document.querySelector<HTMLElement>('[data-resize-handle="top"]')!;
  el.setPointerCapture = vi.fn();
  el.hasPointerCapture = () => true;
  el.releasePointerCapture = vi.fn();
  return el;
};

afterEach(cleanup);

describe("resizing the composer", () => {
  it("grows by dragging its top edge up, keeps the height across a channel switch, and resets on double-click", () => {
    const { rerender } = render(composer("c".repeat(64)));
    fireEvent.pointerDown(handle(), { button: 0, pointerId: 1, clientY: 500 });
    fireEvent.pointerMove(handle(), { pointerId: 1, clientY: 200 });
    fireEvent.pointerUp(handle(), { pointerId: 1, clientY: 200 });
    expect(field().style.height).toBe("300px");
    expect(field().style.maxHeight).toBe("none");

    // The composer remounts on a channel switch.
    rerender(composer("d".repeat(64)));
    expect(field().style.height).toBe("300px");

    fireEvent.doubleClick(handle());
    expect(field().style.maxHeight).toBe("");
    expect(field().style.height).not.toBe("300px");
  });
});
