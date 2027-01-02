import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Saving a message's video, audio or image names the file after the sender's
 * imeta `name`, as a file card does, and after the URL when there is none.
 */

vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useApps", () => ({
  useApps: () => ({ activeApp: null, launchApp: () => {} }),
}));
vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedDisplayName: (pubkey?: string) => (pubkey ?? "").slice(0, 8),
  useScopedIdentity: (pubkey?: string) => ({ displayName: (pubkey ?? "").slice(0, 8) }),
}));
vi.mock("@/hooks/useMentionNameMap", () => ({
  useMentionNameMap: () => ({ byName: new Map(), regex: null }),
}));
vi.mock("@/hooks/useCustomEmojis", () => ({
  useCustomEmojis: () => ({ emojis: [], isLoading: false }),
}));

// The Android save path: the filename it is handed is the one the user sees.
const saved: string[] = [];
vi.mock("@/lib/mediaGallery", () => ({
  hasMediaGallery: () => true,
  saveToDevice: async (filename: string) => {
    saved.push(filename);
    return "Download/Armada";
  },
}));

import { ChatContent } from "@/components/chat/ChatContent";

const VIDEO = "https://blossom.example.com/" + "a".repeat(64) + ".mp4";
const AUDIO = "https://blossom.example.com/" + "b".repeat(64) + ".mp3";
const IMAGE = "https://blossom.example.com/" + "c".repeat(64) + ".jpg";

beforeAll(() => {
  // jsdom has no media stack.
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
});

beforeEach(() => {
  saved.length = 0;
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array([0, 0, 0, 0]) as BlobPart));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let seq = 0;
function renderMessage(url: string, imeta: string[]) {
  // Distinct ids: ChatContent memoizes its parse per event.
  const id = String(++seq).padStart(64, "0");
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ChatContent
          event={{ id, pubkey: "d".repeat(64), created_at: 1700000000, kind: 9, tags: [["imeta", `url ${url}`, ...imeta]], content: url }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("saving a message's media", () => {
  it("names a video after the sender's file, with the extension of what was uploaded", async () => {
    // Armada sends a transcoded video as MP4 under the name of the file picked.
    renderMessage(VIDEO, ["m video/mp4", "name Holiday clip.mov"]);
    fireEvent.click(await screen.findByLabelText("Download video"));
    await waitFor(() => expect(saved).toEqual(["Holiday clip.mp4"]));
  });

  it("keeps the URL's name for a video sent without one", async () => {
    renderMessage(VIDEO, ["m video/mp4"]);
    fireEvent.click(await screen.findByLabelText("Download video"));
    await waitFor(() => expect(saved).toEqual(["a".repeat(64) + ".mp4"]));
  });

  it("names audio after the sender's file", async () => {
    renderMessage(AUDIO, ["m audio/mpeg", "name Demo take 3.mp3"]);
    fireEvent.click(await screen.findByLabelText("Download audio"));
    await waitFor(() => expect(saved).toEqual(["Demo take 3.mp3"]));
  });

  it("names an image saved from the lightbox after the sender's file", async () => {
    const { container } = renderMessage(IMAGE, ["m image/jpeg", "name Beach.jpeg"]);
    fireEvent.click(container.querySelector("button")!);
    fireEvent.click(await screen.findByLabelText("Download image"));
    await waitFor(() => expect(saved).toEqual(["Beach.jpg"]));
  });

  it("gives an encrypted upload's .bin URL the extension of the image in it", async () => {
    // Ciphertext is uploaded as application/octet-stream, which Blossom servers name `.bin`.
    const { container } = renderMessage("https://blossom.example.com/" + "e".repeat(64) + ".bin", ["m image/png"]);
    fireEvent.click(container.querySelector("button")!);
    fireEvent.click(await screen.findByLabelText("Download image"));
    await waitFor(() => expect(saved).toEqual(["e".repeat(64) + ".png"]));
  });
});
