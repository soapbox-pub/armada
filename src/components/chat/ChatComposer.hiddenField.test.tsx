import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const recording = vi.hoisted(() => ({ value: false }));
const palette = vi.hoisted(() => ({ value: [] as Array<{ shortcode: string; url: string; sealed?: unknown }> }));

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
vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: palette.value, isLoading: false }) }));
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
vi.mock("@/hooks/useSearchProfiles", () => ({ useSearchProfiles: () => ({ data: [] }), useMemberProfiles: () => [] }));
vi.mock("@/hooks/useVoiceRecorder", () => ({
  useVoiceRecorder: () => ({
    isRecording: recording.value,
    isSupported: true,
    liveWaveform: [],
    recordingDuration: 0,
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
    cancelRecording: vi.fn(),
  }),
}));
// A command with two arguments opens the fields form in place of the text field.
vi.mock("@/hooks/useBotManifests", () => {
  const arg = (name: string) => ({ name, type: "string", description: "", required: true, choices: [] });
  const bot = "e0".repeat(32);
  const manifests = {
    entries: [{ bot, command: { name: "remind", description: "Set a reminder", args: [arg("when"), arg("what")] } }],
    bots: [bot],
    profiles: new Map(),
    isLoading: false,
  };
  return { useBotManifests: () => manifests };
});
vi.mock("@/components/chat/EmojiPicker", () => ({
  EmojiPicker: ({ onSelect }: { onSelect: (selection: { type: "native"; emoji: string }) => void }) => (
    <button type="button" onClick={() => onSelect({ type: "native", emoji: "😀" })}>pick 😀</button>
  ),
}));
vi.mock("@/components/chat/mentionRoster", async (orig) => ({
  ...(await orig<typeof import("@/components/chat/mentionRoster")>()),
  useMentionRoster: () => ["a".repeat(64)],
}));

import { ChatComposer } from "@/components/chat/ChatComposer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { requestMention } from "@/hooks/useMentionBus";

const queryClient = new QueryClient();
const sendOverride = vi.fn();

function composer(shareLabel = "") {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TooltipProvider>
          <ChatComposer relayUrl="dm" groupId={"c".repeat(64)} messages={[]} sendOverride={sendOverride} placeholder="Message" shareLabel={shareLabel} botCommands />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

// The composer's own field, not the bot form's.
const field = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');

afterEach(() => {
  cleanup();
  recording.value = false;
  palette.value = [];
});

describe("inserting while the text field is unmounted", () => {
  it("keeps a mention requested during a voice recording", () => {
    const { rerender } = render(composer("a"));
    recording.value = true;
    rerender(composer("b"));
    expect(field()).toBeNull();

    act(() => {
      expect(requestMention("b".repeat(64))).toBe(true);
    });

    recording.value = false;
    rerender(composer("c"));
    expect(field()!.value).toMatch(/^@npub1\S+ $/);
  });

  it("keeps a mention and a picked emoji while a bot command form is open", async () => {
    render(composer());
    fireEvent.click(screen.getByRole("button", { name: "Emoji / Stickers" }));
    await screen.findByRole("button", { name: "pick 😀" });

    const box = field()!;
    box.setSelectionRange(0, 0);
    fireEvent.change(box, { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });
    const row = [...document.querySelectorAll<HTMLElement>("[data-slash-item]")].find((el) => el.textContent?.includes("/remind"));
    fireEvent.pointerDown(row!, { pointerType: "mouse", button: 0 });
    expect(field()).toBeNull();

    act(() => {
      requestMention("b".repeat(64));
    });
    fireEvent.click(screen.getByRole("button", { name: "pick 😀" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel command" }));

    expect(field()!.value).toMatch(/^@npub1\S+ 😀$/);
  });
});

describe("the Stickers tab", () => {
  const community = {
    shortcode: "party",
    url: "https://blossom.example/party",
    sealed: { shortcode: "party", pointer: { url: "https://blossom.example/party", key: "a".repeat(64), nonce: "b".repeat(32), hash: "c".repeat(64) }, m: "image/png" },
  };
  const own = { shortcode: "wave", url: "https://example.com/wave.png" };
  const openPicker = async () => {
    render(composer());
    fireEvent.click(screen.getByRole("button", { name: "Emoji / Stickers" }));
    await screen.findByRole("button", { name: "pick 😀" });
  };

  it("is offered only for emoji that can be sent as a sticker, which a Community's can't", async () => {
    palette.value = [community];
    await openPicker();
    expect(screen.queryByRole("button", { name: "Stickers" })).toBeNull();
    cleanup();

    palette.value = [community, own];
    await openPicker();
    expect(screen.getByRole("button", { name: "Stickers" })).toBeTruthy();
  });
});
