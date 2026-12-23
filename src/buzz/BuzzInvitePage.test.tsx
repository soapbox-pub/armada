// Opening a Buzz invite link must not join on its own. The link is a plain URL any
// site can send someone to, so a join signs, sends and publishes only on a click.
import { NSecSigner } from "@nostrify/nostrify";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { generateSecretKey, getPublicKey, verifyEvent, type NostrEvent } from "nostr-tools";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface SeenRequest {
  method: string;
  path: string;
  /** Whose key signed the request's NIP-98 `Authorization`, if it carried one. */
  signedBy?: "the user" | "someone else" | "invalid";
}

const h = vi.hoisted(() => ({
  user: undefined as { pubkey: string; signer: unknown } | undefined,
  updateList: undefined as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: h.user }) }));
vi.mock("@/hooks/useUserGroupList", () => ({ useUpdateUserGroupList: () => ({ mutateAsync: h.updateList }) }));
vi.mock("@/components/layout/ServerRail", () => ({ ServerRail: () => null }));
vi.mock("@/components/auth/JoinButton", () => ({ JoinButton: () => null }));
vi.mock("@/hooks/useToast", () => ({ toast: vi.fn() }));

import { BuzzInvitePage } from "@/buzz/BuzzInvitePage";

const sk = generateSecretKey();
const pubkey = getPublicKey(sk);
let requests: SeenRequest[] = [];

function signerOf(auth: string | null): SeenRequest["signedBy"] {
  if (!auth?.startsWith("Nostr ")) return undefined;
  try {
    const event = JSON.parse(atob(auth.slice("Nostr ".length))) as NostrEvent;
    if (!verifyEvent(event)) return "invalid";
    return event.pubkey === pubkey ? "the user" : "someone else";
  } catch {
    return "invalid";
  }
}

/** A Buzz relay at team.example.com with its stock config: no join policy. */
function stubRelay(policyRead: "none configured" | "fails") {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push({ method, path: url.pathname, signedBy: signerOf(new Headers(init?.headers).get("Authorization")) });
    if (url.pathname === "/api/join-policy") {
      // `crates/buzz-relay/src/api/invites.rs`: `{}` when the operator configured none.
      if (policyRead === "fails") throw new TypeError("Failed to fetch");
      return Response.json({});
    }
    if (url.pathname === "/" && method === "GET") return Response.json({ name: "Team" });
    if (url.pathname === "/api/invites/claim" && method === "POST") return Response.json({ ok: true });
    return new Response("not found", { status: 404 });
  }));
}

function openInviteLink() {
  render(
    <MemoryRouter initialEntries={["/invite/team-7f3a.4c1e9b?r=team.example.com"]}>
      <Routes>
        <Route path="/invite/:naddr" element={<BuzzInvitePage />} />
        <Route path="/s/:server" element={<p>server page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  requests = [];
  h.user = { pubkey, signer: new NSecSigner(sk) };
  h.updateList = vi.fn(async () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BuzzInvitePage", () => {
  it.each(["none configured", "fails"] as const)(
    "opening the link signs, sends and publishes nothing when the policy read %s",
    async (policyRead) => {
      stubRelay(policyRead);
      openInviteLink();

      await waitFor(() => expect(requests.map((r) => r.path)).toContain("/api/join-policy"));
      // Time enough for the page to have joined by itself, if it is going to.
      await act(() => new Promise((resolve) => setTimeout(resolve, 250)));

      expect.soft(requests.filter((r) => r.method !== "GET"), "requests sent without a click").toEqual([]);
      expect.soft(h.updateList.mock.calls, "server-list writes without a click").toEqual([]);
      expect.soft(screen.queryByText("server page"), "navigated into the server without a click").toBeNull();
    },
  );

  it.each(["none configured", "fails"] as const)(
    "a click on Join claims as the user, adds the server and opens it when the policy read %s",
    async (policyRead) => {
      stubRelay(policyRead);
      openInviteLink();

      fireEvent.click(await screen.findByRole("button", { name: "Join" }));

      expect(await screen.findByText("server page")).toBeInTheDocument();
      expect(requests.filter((r) => r.method !== "GET")).toEqual([
        { method: "POST", path: "/api/invites/claim", signedBy: "the user" },
      ]);
      expect(h.updateList.mock.calls).toEqual([[{ type: "add-server", url: "wss://team.example.com" }]]);
    },
  );
});
