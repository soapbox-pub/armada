import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const writeClipboardText = vi.fn(async (_text: string) => {});

vi.mock("@/lib/clipboard", () => ({ writeClipboardText: (t: string) => writeClipboardText(t) }));
vi.mock("@/lib/downloadFile", () => ({ downloadBinaryFile: vi.fn(), savedDescription: () => "" }));
vi.mock("@/hooks/useToast", () => ({ toast: vi.fn() }));
vi.mock("@/hooks/useBlossomCandidates", async () => {
  const { useMemo } = await import("react");
  return {
    useBlossomCandidates: (url: string) => [url],
    useRoutedCandidates: (url: string) => ({ sources: useMemo(() => [url], [url]) }),
  };
});

import { FileAttachment } from "@/components/chat/FileAttachment";

const URL_ = "https://blossom.test/abc";
const fetchMock = vi.fn();
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

beforeEach(() => {
  fetchMock.mockReset();
  writeClipboardText.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("text attachments", () => {
  it("opens collapsed, shows the first lines on the chevron, and the rest on request", async () => {
    const text = lines(30);
    fetchMock.mockResolvedValue(new Response(text));
    render(<FileAttachment url={URL_} name="notes.txt" size={text.length} />);

    expect(screen.getByText("notes.txt")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    const chevron = screen.getByRole("button", { name: "Show preview" });
    expect(chevron).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(chevron);

    expect(await screen.findByText(/line 12/)).toBeInTheDocument();
    expect(screen.queryByText(/line 13/)).toBeNull();
    expect(screen.getByText("notes.txt")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /copy code/i }));
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith(text));

    fireEvent.click(screen.getByRole("button", { name: "Show all 30 lines" }));
    expect(screen.getByText(/line 30/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.queryByText(/line 30/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Hide preview" }));
    expect(screen.queryByText(/line 1/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show preview" }));
    expect(screen.getByText(/line 12/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stays a download row when the bytes aren't text", async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])));
    render(<FileAttachment url={URL_} name="data.json" />);
    fireEvent.click(screen.getByRole("button", { name: "Show preview" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector("pre")).toBeNull());
    expect(screen.getByText("data.json")).toBeInTheDocument();
  });

  it("fetches nothing for a file declared too large", () => {
    render(<FileAttachment url={URL_} name="big.log" size={10 * 1024 * 1024} />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText("big.log")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show preview" })).toBeNull();
  });

  it("fetches nothing until opened", async () => {
    fetchMock.mockResolvedValue(new Response("hello"));
    render(<FileAttachment url={URL_} name="hi.md" />);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show preview" }));
    expect(await screen.findByText("hello")).toBeInTheDocument();
  });

  it("leaves other files alone", () => {
    render(<FileAttachment url={URL_} name="doc.pdf" mime="application/pdf" />);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
