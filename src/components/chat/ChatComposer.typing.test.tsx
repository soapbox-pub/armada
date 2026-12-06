import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const bodyRenders = vi.hoisted(() => ({ count: 0 }));
const searches = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsTouch: () => true, useIsMobile: () => true }));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useNostrPublish", () => ({ useNostrPublish: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock("@/hooks/useUploadFile", () => ({ useUploadFile: () => ({ mutateAsync: vi.fn() }), useUploadPreflight: () => vi.fn() }));
vi.mock("@/hooks/useCustomEmojis", () => ({ useCustomEmojis: () => ({ emojis: [], isLoading: false }) }));
vi.mock("@/hooks/useMentionLabels", () => ({ useMentionLabels: () => () => undefined }));
vi.mock("@/hooks/useApps", () => ({ useApps: () => ({ launchApp: vi.fn() }) }));
vi.mock("@/hooks/useMediaPolicy", () => ({ useMediaPolicy: () => ({}) }));
vi.mock("@/hooks/useMuteList", () => ({ useMutedPubkeys: () => ({ mutedPubkeys: new Set<string>(), ready: true }) }));
vi.mock("@/hooks/useSearchProfiles", () => ({
  useSearchProfiles: () => {
    searches.count++;
    return { data: [] };
  },
  useMemberProfiles: () => [],
}));
// Called once per render of the composer's body, so it counts them.
vi.mock("@/hooks/useBotManifests", () => ({
  useBotManifests: () => {
    bodyRenders.count++;
    return { entries: [], bots: [], profiles: new Map(), isLoading: false };
  },
}));
vi.mock("@/components/chat/mentionRoster", async (orig) => ({
  ...(await orig<typeof import("@/components/chat/mentionRoster")>()),
  useMentionRoster: () => ["a".repeat(64)],
}));

import { ChatComposer } from "@/components/chat/ChatComposer";
import { TooltipProvider } from "@/components/ui/tooltip";

afterEach(() => {
  cleanup();
  bodyRenders.count = 0;
  searches.count = 0;
});

function composer() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>
          <ChatComposer relayUrl="dm" groupId={"c".repeat(64)} messages={[]} sendOverride={vi.fn()} />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return screen.getByRole("textbox") as HTMLTextAreaElement;
}

function type(box: HTMLTextAreaElement, text: string) {
  for (let i = 1; i <= text.length; i++) {
    box.setSelectionRange(i - 1, i - 1);
    fireEvent.change(box, { target: { value: text.slice(0, i), selectionStart: i, selectionEnd: i } });
  }
}

describe("typing in the composer", () => {
  it("re-renders the field, not the whole composer, per keystroke", () => {
    const box = composer();
    // The first character turns the mic into the send button, a real change.
    type(box, "h");
    expect(box.value).toBe("h");
    const before = bodyRenders.count;
    type(box, "hello there, how is everyone doing");
    expect(box.value).toBe("hello there, how is everyone doing");
    expect(bodyRenders.count).toBe(before);
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("re-renders the composer when the draft empties again", () => {
    const box = composer();
    type(box, "hi");
    const before = bodyRenders.count;
    fireEvent.change(box, { target: { value: "" } });
    expect(bodyRenders.count).toBeGreaterThan(before);
    // No microphone in jsdom, so the send button stays, disabled, where the mic would be.
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  it("searches for mention candidates only while an @query is open", () => {
    const box = composer();
    type(box, "no mention here");
    expect(searches.count).toBe(0);
    type(box, "no mention here @a");
    expect(searches.count).toBeGreaterThan(0);
  });
});
