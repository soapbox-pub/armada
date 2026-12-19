import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { useLinkPreview } from "./useLinkPreview";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useLinkPreview", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["the preview proxy", "https://paste.example/?id=1#decryption-key"],
    ["a provider's oEmbed", "https://youtu.be/dQw4w9WgXcQ#decryption-key"],
  ])("keeps the link's #fragment from %s", async (_name, link) => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useLinkPreview(link), { wrapper });
    await waitFor(() => expect(result.current.isFetched).toBe(true));

    expect(fetchMock).toHaveBeenCalled();
    for (const [requested] of fetchMock.mock.calls as unknown as [string][]) {
      expect(decodeURIComponent(requested)).not.toContain("decryption-key");
    }
  });
});
