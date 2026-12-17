import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EmbeddedEventCard } from "@/components/chat/EmbeddedNote";

import type { NostrRumor } from "@/lib/nostrRumor";

const OWNER = "a".repeat(64);

function event(kind: number, tags: string[][], content = ""): NostrRumor {
  return { id: "b".repeat(64), pubkey: OWNER, kind, tags, content, created_at: 1 };
}

vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/components/chat/ProfilePreviewCard", () => ({
  ProfilePreviewCard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/chat/VideoPlayer", () => ({
  VideoPlayer: ({ src, poster, title }: { src: string; poster?: string; title?: string }) => (
    <div data-testid="video" data-src={src} data-poster={poster ?? ""} data-title={title ?? ""} />
  ),
}));

const VIDEO = "https://blossom.example/v.mp4";
const IMAGE = "https://blossom.example/v.jpeg";

describe("EmbeddedEventCard for a NIP-71 video", () => {
  it.each([21, 22, 34235, 34236])("shows kind %i's title, a player posted with its imeta image, and its description", (kind) => {
    render(
      <EmbeddedEventCard
        event={event(kind, [
          ["d", "vid"],
          ["imeta", `url ${VIDEO}`, "m video/mp4", `image ${IMAGE}`],
          ["title", "Concord Protocol"],
        ], "Generated with NotebookLM.")}
      />,
    );

    expect(screen.getByText("Concord Protocol")).toBeInTheDocument();
    const player = screen.getByTestId("video");
    expect(player.dataset.src).toBe(VIDEO);
    expect(player.dataset.poster).toBe(IMAGE);
    expect(player.dataset.title).toBe("Concord Protocol");
    expect(screen.getByText("Generated with NotebookLM.")).toBeInTheDocument();
  });

  it("labels an addressable video as a video", () => {
    render(<EmbeddedEventCard event={event(34235, [["d", "vid"], ["imeta", `url ${VIDEO}`], ["title", "T"]])} />);
    expect(screen.getByText("Video")).toBeInTheDocument();
  });

  it("falls back to a top-level image tag for the poster, and to none so the player draws a frame", () => {
    const { unmount } = render(
      <EmbeddedEventCard event={event(21, [["imeta", `url ${VIDEO}`], ["image", IMAGE]])} />,
    );
    expect(screen.getByTestId("video").dataset.poster).toBe(IMAGE);
    unmount();

    render(<EmbeddedEventCard event={event(21, [["imeta", `url ${VIDEO}`]])} />);
    expect(screen.getByTestId("video").dataset.poster).toBe("");
  });
});
