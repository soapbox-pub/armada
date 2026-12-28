import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useEditMessage } from "@/hooks/useEditMessage";
import { withNip29CommentPointer } from "@/lib/nip29Threads";

import type { ReactNode } from "react";

const publish = vi.fn(async (event: { kind: number; content: string; tags: string[][] }) => event);
vi.mock("@/hooks/useNostrPublish", () => ({ useNostrPublish: () => ({ mutateAsync: publish }) }));

const RELAY = "wss://relay.example/";
const parent = { id: "a".repeat(64), pubkey: "b".repeat(64) };
const original = {
  id: "c".repeat(64), pubkey: "d".repeat(64), kind: 1111, created_at: 100,
  content: withNip29CommentPointer("Tuesday", { id: "e".repeat(64) }, parent, RELAY),
  tags: [["q", parent.id, RELAY, parent.pubkey], ["p", parent.pubkey]],
};

function edit() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useEditMessage(RELAY, "g"), { wrapper }).result.current.mutateAsync;
}

describe("useEditMessage on a reply that opens with a pointer", () => {
  beforeEach(() => publish.mockClear());

  it("keeps the pointer the edited text doesn't show", async () => {
    await edit()({ original, content: "Wednesday" });
    expect(publish.mock.calls.at(-1)![0].content).toBe(original.content.replace("Tuesday", "Wednesday"));
  });

  it("doesn't repeat a pointer still in the text", async () => {
    const content = original.content.replace("Tuesday", "Wednesday");
    await edit()({ original, content });
    expect(publish.mock.calls.at(-1)![0].content).toBe(content);
  });

  it("publishes nothing for an unchanged text", async () => {
    expect(await edit()({ original, content: "Tuesday" })).toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });
});
