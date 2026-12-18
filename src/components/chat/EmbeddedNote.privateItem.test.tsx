import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EmbeddedNaddr } from "@/components/chat/EmbeddedNote";

import type { NostrRumor } from "@/lib/nostrRumor";

const h = vi.hoisted(() => ({ useAddrEvent: vi.fn(() => ({ data: null, isLoading: false, isFetching: false, refetch: vi.fn() })) }));

vi.mock("@/hooks/useEvent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useEvent")>()),
  useAddrEvent: h.useAddrEvent,
}));
vi.mock("@/components/chat/EmojiPackCard", () => ({
  EmojiPackCard: ({ event, privateCopy }: { event: NostrRumor; privateCopy?: boolean }) => (
    <div data-testid="pack">{`${event.tags.find(([n]) => n === "title")?.[1]} private=${String(privateCopy)}`}</div>
  ),
}));

const AUTHOR = "a".repeat(64);
const pack: NostrRumor = {
  id: "b".repeat(64),
  pubkey: AUTHOR,
  kind: 30030,
  tags: [["d", "cats"], ["title", "Cats"], ["emoji", "cat", "https://cdn.example/cat.png"]],
  content: "",
  created_at: 1,
};

describe("EmbeddedNaddr with a privately sent copy", () => {
  it("renders the carried copy as a private card without fetching", () => {
    render(<EmbeddedNaddr addr={{ kind: 30030, pubkey: AUTHOR, identifier: "cats" }} inline={pack} />);

    expect(screen.getByTestId("pack")).toHaveTextContent("Cats private=true");
    expect(h.useAddrEvent).not.toHaveBeenCalled();
  });

  it("fetches when the message carries no copy", () => {
    render(<EmbeddedNaddr addr={{ kind: 30030, pubkey: AUTHOR, identifier: "cats" }} />);

    expect(h.useAddrEvent).toHaveBeenCalled();
  });
});
