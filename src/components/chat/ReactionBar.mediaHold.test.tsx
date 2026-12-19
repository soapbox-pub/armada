import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MediaHoldContext, type MediaHold } from "@/components/chat/mediaHold";
import { ReactionBar } from "./ReactionBar";

import type { SealedEmoji } from "@/concord/lib/emojiSet";
import type { ReactInput, ReactionTally } from "@/hooks/useReactions";

/**
 * A custom-emoji pill prefers the image a TRUSTED reactor named — so a stranger
 * can't repaint a shortcode regulars use — else shows a held one's, and joining
 * the pill signs the shown image.
 */

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsTouch: () => false }));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useScopedDisplayName", () => ({ useScopedDisplayName: () => "Ana" }));
vi.mock("@/hooks/useFrequentReactions", () => ({ recordReaction: () => {} }));
vi.mock("@/hooks/useQuickReactionList", () => ({ useQuickReactions: () => [] }));
vi.mock("@/components/DisplayName", () => ({ DisplayName: ({ name }: { name: string }) => <>{name}</> }));
vi.mock("@/components/chat/CustomEmoji", () => ({
  CustomEmojiImg: ({ url }: { url: string }) => <img alt="" data-url={url} />,
}));

const SPAM = "f".repeat(64);
const ANA = "a".repeat(64);
const SPAM_URL = "https://spam.example/x.png";
const ANA_URL = "https://emoji.example/heart.png";

const holdSpam: MediaHold = { mode: "trusted", media: (pk) => pk === SPAM, host: () => false };

function renderPill(tally: ReactionTally, onReact: (i: ReactInput) => void = () => {}) {
  return render(
    <MediaHoldContext.Provider value={holdSpam}>
      <ReactionBar tallies={[tally]} canReact onReact={onReact} />
    </MediaHoldContext.Provider>,
  );
}

describe("ReactionBar media hold", () => {
  it("shows the trusted reactor's image even when a held one reacted first", () => {
    const { container } = renderPill({
      key: ":heart:", url: SPAM_URL, count: 2, pubkeys: [SPAM, ANA], urls: [SPAM_URL, ANA_URL], mine: false,
    });
    expect(container.querySelector("img")?.getAttribute("data-url")).toBe(ANA_URL);
  });

  it("shows a held reactor's image when no trusted reactor named one, and joins with it", () => {
    const onReact = vi.fn();
    const { container } = renderPill(
      { key: ":heart:", url: SPAM_URL, count: 1, pubkeys: [SPAM], urls: [SPAM_URL], mine: false },
      onReact,
    );
    expect(container.querySelector("img")?.getAttribute("data-url")).toBe(SPAM_URL);
    fireEvent.click(screen.getByRole("button", { name: /:heart:/ }));
    expect(onReact).toHaveBeenCalledWith(expect.objectContaining({ key: ":heart:", emojiUrl: SPAM_URL }));
  });

  it("joins a chip with the keys it is drawn with, and one drawn by its URL with none", () => {
    const sealed = { shortcode: "heart", pointer: { url: ANA_URL, key: "a".repeat(64), nonce: "b".repeat(32), hash: "9".repeat(64) }, m: "image/png" } as SealedEmoji;
    const onReact = vi.fn();
    render(
      <MediaHoldContext.Provider value={holdSpam}>
        <ReactionBar
          tallies={[
            { key: ":heart:", id: "community", url: ANA_URL, count: 1, pubkeys: [ANA], urls: [ANA_URL], sealed: [sealed], mine: false },
            { key: ":heart:", id: "plain", url: SPAM_URL, count: 1, pubkeys: [ANA], urls: [SPAM_URL], mine: false },
          ]}
          canReact
          onReact={onReact}
        />
      </MediaHoldContext.Provider>,
    );
    for (const pill of screen.getAllByRole("button", { name: /:heart:/ })) fireEvent.click(pill);
    expect(onReact.mock.calls.map(([input]: [ReactInput]) => [input.emojiUrl, input.sealed])).toEqual([[ANA_URL, sealed], [SPAM_URL, null]]);
  });
});
