import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FoldedControl } from "@/concord/lib/control";
import type { ParsedEdition } from "@/concord/lib/edition";
import type { Community } from "@/concord/lib/types";
import { heldCommunity, hexKey, TestCommunity } from "@/test/concordEditions";

const h = vi.hoisted(() => ({
  user: undefined as { pubkey: string; signer: object } | undefined,
  editions: [] as ParsedEdition[],
  verify: vi.fn(async (_community: unknown, _head: unknown, _signer: unknown, _signIn: () => Promise<void>) => undefined as void),
  connect: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: h.user }) }));
vi.mock("@/hooks/useToast", () => ({ toast: h.toast }));
vi.mock("@/lib/bridgeApi", () => ({ connectDiscord: h.connect }));
vi.mock("@/lib/platform", async (orig) => ({ ...(await orig<typeof import("@/lib/platform")>()), bridgePortalUrl: () => "https://bridge.test" }));
vi.mock("@/concord/lib/rumorStore", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/rumorStore")>()),
  queryPlane: async () => [],
  planeRevision: () => 0,
}));
vi.mock("@/concord/lib/control", async (orig) => ({ ...(await orig<typeof import("@/concord/lib/control")>()), openControlEditions: () => h.editions }));
vi.mock("@/concord/lib/planeSync", async (orig) => ({
  ...(await orig<typeof import("@/concord/lib/planeSync")>()),
  controlSweepReadableQuorum: () => true,
  controlSweepTruncated: () => false,
}));
vi.mock("@/concord/lib/verifyInvites", () => ({ verifyInvites: h.verify }));

import { VerifyInvitesBanner } from "./VerifyInvitesBanner";

const HEAD_HASH = new Uint8Array(32).fill(7);
/** The fold the page hands the banner: the metadata head the owner signs a copy of. */
const foldedOf = (community: Community) =>
  ({
    heads: new Map([[community.idHex, { version: 4n, hash: HEAD_HASH }]]),
    headEditions: new Map([[community.idHex, { content: '{"name":"t"}' }]]),
  }) as unknown as FoldedControl;

function show(community: Community, { folded = foldedOf(community) }: { folded?: FoldedControl | null } = {}) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <VerifyInvitesBanner community={community} folded={folded ?? undefined} />
    </QueryClientProvider>,
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const metadata = (c: TestCommunity, author: string) => c.edition({ vsk: "0", eid: c.id, author, content: { name: "t" } });

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.verify.mockReset();
  h.toast.mockClear();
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
    // What the template must extend: the head this client folds, unchanged.
    expect(h.verify).toHaveBeenCalledWith(expect.objectContaining({ idHex: c.idHex }), { version: 4n, hash: HEAD_HASH, content: '{"name":"t"}' }, h.user?.signer, expect.any(Function));
    await waitFor(() => expect(screen.queryByText("Verify invites")).toBeNull());
  });

  it("shows the code to compare while Discord's sign-in is open, and lets it be given up without an error", async () => {
    const c = new TestCommunity();
    h.user = { pubkey: c.owner, signer: {} };
    h.editions = [metadata(c, hexKey())];
    h.verify.mockImplementation((_community, _head, _signer, signIn) => signIn());
    h.connect.mockImplementation(({ signal, onCode }: { signal: AbortSignal; onCode: (code: string) => void }) => {
      onCode("3F7A");
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("", "AbortError"))));
    });
    show(heldCommunity(c));
    fireEvent.click(await screen.findByText("Verify invites"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign" }));
    expect(await screen.findByText("3F7A")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(h.toast).not.toHaveBeenCalled();
    expect(screen.getByText("Verify invites"), "still to be done").toBeInTheDocument();
  });

  it("doesn't ask again on a remount before a sweep reads the signed details", async () => {
    const c = new TestCommunity();
    h.user = { pubkey: c.owner, signer: {} };
    h.editions = [metadata(c, hexKey())];
    const { unmount } = show(heldCommunity(c));
    fireEvent.click(await screen.findByText("Verify invites"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign" }));
    await waitFor(() => expect(h.verify).toHaveBeenCalledOnce());
    unmount();
    show(heldCommunity(c));
    await settle();
    expect(screen.queryByText("Verify invites")).toBeNull();
  });

  it("signs nothing while the community's details haven't loaded", async () => {
    const c = new TestCommunity();
    h.user = { pubkey: c.owner, signer: {} };
    h.editions = [metadata(c, hexKey())];
    show(heldCommunity(c), { folded: null });
    fireEvent.click(await screen.findByText("Verify invites"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign" }));
    await settle();
    expect(h.verify).not.toHaveBeenCalled();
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
