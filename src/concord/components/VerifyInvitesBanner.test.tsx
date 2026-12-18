import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ParsedEdition } from "@/concord/lib/edition";
import type { Community } from "@/concord/lib/types";
import { heldCommunity, hexKey, TestCommunity } from "@/test/concordEditions";

const h = vi.hoisted(() => ({
  user: undefined as { pubkey: string; signer: object } | undefined,
  editions: [] as ParsedEdition[],
  verify: vi.fn(async () => undefined),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: h.user }) }));
vi.mock("@/hooks/useToast", () => ({ toast: () => undefined }));
vi.mock("@/lib/platform", async (orig) => ({ ...(await orig<typeof import("@/lib/platform")>()), bridgePortalUrl: () => "https://bridge.test" }));
vi.mock("@/concord/lib/rumorStore", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/rumorStore")>()),
  queryPlane: async () => [],
  planeRevision: () => 0,
}));
vi.mock("@/concord/lib/control", async (orig) => ({ ...(await orig<typeof import("@/concord/lib/control")>()), openControlEditions: () => h.editions }));
vi.mock("@/concord/lib/planeSync", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/planeSync")>()),
  controlSweepQuorum: () => true,
  controlSweepTruncated: () => false,
}));
vi.mock("@/concord/lib/verifyInvites", () => ({ verifyInvites: h.verify }));

import { VerifyInvitesBanner } from "./VerifyInvitesBanner";

function show(community: Community) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <VerifyInvitesBanner community={community} />
    </QueryClientProvider>,
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const metadata = (c: TestCommunity, author: string) => c.edition({ vsk: "0", eid: c.id, author, content: { name: "t" } });

afterEach(() => {
  localStorage.clear();
  h.verify.mockClear();
});

describe("VerifyInvitesBanner", () => {
  it("asks the owner of a community whose details they never signed, and signs once they confirm", async () => {
    const c = new TestCommunity();
    h.user = { pubkey: c.owner, signer: {} };
    h.editions = [metadata(c, hexKey())];
    show(heldCommunity(c));
    fireEvent.click(await screen.findByText("Verify invites"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign" }));
    await waitFor(() => expect(h.verify).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText("Verify invites")).toBeNull());
  });

  it("asks nobody once the owner's details are signed, and nobody but the owner", async () => {
    const c = new TestCommunity();
    h.user = { pubkey: c.owner, signer: {} };
    h.editions = [metadata(c, hexKey()), metadata(c, c.owner)];
    const { unmount } = show(heldCommunity(c));
    await settle();
    expect(screen.queryByText("Verify invites")).toBeNull();
    unmount();

    h.user = { pubkey: hexKey(), signer: {} };
    h.editions = [metadata(c, hexKey())];
    show(heldCommunity(c));
    await settle();
    expect(screen.queryByText("Verify invites")).toBeNull();
  });

  it("stays dismissed for its community", async () => {
    const c = new TestCommunity();
    h.user = { pubkey: c.owner, signer: {} };
    h.editions = [metadata(c, hexKey())];
    const { unmount } = show(heldCommunity(c));
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Verify invites")).toBeNull();
    unmount();
    show(heldCommunity(c));
    await settle();
    expect(screen.queryByText("Verify invites")).toBeNull();
  });
});
