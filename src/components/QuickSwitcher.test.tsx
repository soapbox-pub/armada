import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";

const fixture = vi.hoisted(() => {
  const self = "f".repeat(64);
  const alice = "a".repeat(64);
  const aliceConversation = {
    key: alice,
    peers: [alice],
    latest: {
      rumorId: "alice-latest",
      author: alice,
      createdAt: 1_700_000_000,
      kind: 14,
      content: "A message that does not contain her username",
      tags: [],
    },
    mine: true,
  };
  const dm17Conversations = [aliceConversation];
  return {
    self,
    alice,
    aliceConversation,
    dmName: "alice",
    dmSearchText: "alice",
    app: {
      config: { railLayout: [], pinnedDms: [], startedDms: [] },
    },
    currentUser: { user: { pubkey: self } },
    liveServers: [] as string[],
    communities: [],
    legacyDmResult: { conversations: [], isLoading: false },
    dm17Result: { conversations: dm17Conversations, isLoading: false },
    knownDmResult: { isKnown: () => true, isLoading: false, displayLoading: false },
    closedDmResult: { isClosed: () => false, reopen: vi.fn() },
    searchMessages: vi.fn(async (..._args: unknown[]) => []),
    lastChannels: {} as Record<string, string>,
    entries: undefined as unknown,
    buildEntries: vi.fn(async () => fixture.entries ?? fixture.defaultEntries),
    defaultEntries: {
      spaces: [],
      channels: [
        {
          key: "c2:community::town-square",
          spaceKey: "c2:community",
          id: "town-square",
          name: "Town Square",
          spaceName: "Armada Test",
          route: "/c/community/town-square",
          communityIdHex: "community",
        },
      ],
    },
    queryClient: {},
    eventStore: Promise.resolve({ query: vi.fn(async () => []) }),
  };
});

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => fixture.queryClient,
}));

vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => fixture.app,
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => fixture.currentUser,
}));

vi.mock("@/hooks/useEventStore", () => ({
  useEventStore: () => fixture.eventStore,
}));

vi.mock("@/hooks/useNip29Servers", () => ({
  useNip29Servers: () => fixture.liveServers,
}));

vi.mock("@/concord/hooks/useCommunityList", () => ({
  useLiveCommunities: () => fixture.communities,
}));

vi.mock("@/hooks/useDirectMessages", () => ({
  useDMConversations: () => fixture.legacyDmResult,
}));

vi.mock("@/hooks/useDm17", () => ({
  useDm17Conversations: () => fixture.dm17Result,
}));

vi.mock("@/hooks/useKnownDmPeers", () => ({
  useKnownDmPeers: () => fixture.knownDmResult,
}));

vi.mock("@/hooks/useClosedDms", () => ({
  useClosedDms: () => fixture.closedDmResult,
}));

vi.mock("@/hooks/useDmConversationName", async () => {
  const { nip19: bech32 } = await import("nostr-tools");
  return {
  useDmConversationName: (peers: readonly string[]) => {
    const isAlice = peers.includes(fixture.alice);
    const name = isAlice ? fixture.dmName : "Anonymous";
    return {
      name,
      // Like dmConversationSearchText: every peer's hex key and npub ride along.
      searchText: isAlice
        ? fixture.dmSearchText
        : [name, ...peers.flatMap((p) => [p, bech32.npubEncode(p)])].join(" "),
      names: [name],
      metadata: { name },
      emojiTags: [],
    };
  },
  };
});

vi.mock("@/lib/lastChannel", () => ({
  useLastChannels: () => fixture.lastChannels,
}));

vi.mock("@/hooks/useAuthor", () => ({
  useAuthor: (pubkey?: string) => ({
    data: pubkey === fixture.alice ? { metadata: { name: "alice" } } : undefined,
  }),
}));

vi.mock("@/hooks/useScopedDisplayName", () => ({
  useScopedDisplayName: (_pubkey: string | undefined, metadata?: { name?: string }) =>
    metadata?.name ?? "Anonymous",
}));

vi.mock("@/components/DisplayName", () => ({
  DisplayName: ({ name, pubkey }: { name?: string; pubkey?: string }) => (
    <>{name ?? (pubkey === fixture.alice ? "alice" : "Anonymous")}</>
  ),
}));

vi.mock("@/lib/switcher", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/switcher")>()),
  buildSwitcherEntries: fixture.buildEntries,
  nextChannelRoute: vi.fn(async () => null),
  searchSwitcherMessages: fixture.searchMessages,
  switcherLiveKeys: () => [],
}));

import { _resetSwitcherVisitsForTests, getSwitcherVisits, recordSwitcherVisit } from "@/lib/switcherVisits";

import { QuickSwitcher } from "./QuickSwitcher";

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}</output>;
}

function renderSwitcher() {
  return render(
    <MemoryRouter initialEntries={["/settings"]}>
      <QuickSwitcher />
      <LocationProbe />
    </MemoryRouter>,
  );
}

function openSwitcher() {
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  return screen.getByPlaceholderText("Where would you like to go?");
}

beforeAll(() => {
  // cmdk scrolls its selected option into view; jsdom has no implementation.
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: class {
      observe() {}
      disconnect() {}
    },
  });
});

afterEach(() => {
  cleanup();
  fixture.dm17Result.conversations = [fixture.aliceConversation];
  fixture.legacyDmResult.isLoading = false;
  fixture.dm17Result.isLoading = false;
  fixture.knownDmResult.isLoading = false;
  fixture.knownDmResult.displayLoading = false;
  fixture.dmName = "alice";
  fixture.dmSearchText = "alice";
  fixture.entries = undefined;
  fixture.lastChannels = {};
  localStorage.clear();
  _resetSwitcherVisitsForTests();
  vi.clearAllMocks();
});

describe("QuickSwitcher direct-message destinations", () => {
  it("finds a DM by username and opens its canonical conversation route", async () => {
    renderSwitcher();
    const input = openSwitcher();

    fireEvent.change(input, { target: { value: "alice" } });

    // Message-content search deliberately contributes no result: this option
    // exists because the conversation participant's profile name matched.
    await waitFor(() => expect(fixture.searchMessages).toHaveBeenCalled());
    expect(fixture.searchMessages).toHaveBeenCalledWith(
      "alice",
      expect.any(Array),
      expect.any(Object),
      expect.objectContaining({
        scope: "all",
        allowedDmConversationKeys: expect.any(Set),
      }),
    );
    const searchOpts = fixture.searchMessages.mock.calls.at(-1)?.[3] as
      | { allowedDmConversationKeys?: ReadonlySet<string> }
      | undefined;
    expect(searchOpts?.allowedDmConversationKeys?.has(fixture.alice)).toBe(true);
    const destination = await screen.findByRole("option", { name: /alice/i });
    fireEvent.click(destination);

    expect(fixture.closedDmResult.reopen).toHaveBeenCalledWith(fixture.alice);
    expect(screen.getByTestId("location")).toHaveTextContent(
      `/dm/${nip19.npubEncode(fixture.alice)}`,
    );
    await waitFor(() => {
      expect(
        screen.queryByPlaceholderText("Where would you like to go?"),
      ).not.toBeInTheDocument();
    });
  });

  it.each(["legacy", "nip17", "trust"] as const)(
    "waits for %s DM state before publishing destinations",
    (loading) => {
      if (loading === "legacy") fixture.legacyDmResult.isLoading = true;
      if (loading === "nip17") fixture.dm17Result.isLoading = true;
      if (loading === "trust") fixture.knownDmResult.displayLoading = true;
      renderSwitcher();
      openSwitcher();

      expect(screen.getByText("Loading direct messages…")).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: /alice/i })).not.toBeInTheDocument();
    },
  );

  it("searches hidden aliases beyond the blank launcher's eager rows", async () => {
    fixture.dmName = "Alice Cooper";
    fixture.dmSearchText = "Alice Cooper secret-handle";
    const decoys = Array.from({ length: 12 }, (_, i) => {
      const peer = (i + 1).toString(16).padStart(64, "0");
      return {
        key: peer,
        peers: [peer],
        latest: {
          rumorId: `decoy-${i}`,
          author: peer,
          createdAt: 1_800_000_000 - i,
          kind: 14,
          content: "No matching profile name",
          tags: [],
        },
        mine: true,
      };
    });
    fixture.dm17Result.conversations = [...decoys, fixture.aliceConversation];

    renderSwitcher();
    const input = openSwitcher();
    expect(screen.queryByRole("option", { name: /Alice Cooper/i })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "secret-handle" } });

    expect(await screen.findByRole("option", { name: /Alice Cooper/i })).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "" } });
    await waitFor(() => {
      expect(screen.queryByRole("option", { name: /Alice Cooper/i })).not.toBeInTheDocument();
    });
  });

  it("shows DM destinations only in the All and DMs scopes", async () => {
    renderSwitcher();
    openSwitcher();

    expect(await screen.findByRole("option", { name: /alice/i })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: /Town Square/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "DMs" }));
    expect(screen.getByRole("option", { name: /alice/i })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Town Square/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Channels" }));
    expect(screen.queryByRole("option", { name: /alice/i })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Town Square/i })).toBeInTheDocument();
  });
});

describe("QuickSwitcher ranking", () => {
  const channel = (space: string, spaceName: string, id: string, name: string) => ({
    key: `c2:${space}::${id}`,
    spaceKey: `c2:${space}`,
    id,
    name,
    spaceName,
    route: `/c/${space}/${id}`,
    communityIdHex: space,
  });

  function withManyDms() {
    // Real keys: an npub's 58 characters hold most letters in some order.
    fixture.dm17Result.conversations = [fixture.aliceConversation, ...Array.from({ length: 40 }, (_, i) => {
      const peer = getPublicKey(generateSecretKey());
      return {
        key: peer,
        peers: [peer],
        latest: {
          rumorId: `dm-${i}`,
          author: peer,
          createdAt: 1_800_000_000 - i,
          kind: 14,
          content: "hi",
          tags: [],
        },
        mine: true,
      };
    })];
    fixture.entries = {
      spaces: [
        { key: "c2:soapbox", name: "Soapbox", route: "/c/soapbox" },
        { key: "c2:other", name: "Other", route: "/c/other" },
      ],
      channels: [
        channel("soapbox", "Soapbox", "general", "general"),
        channel("soapbox", "Soapbox", "random", "random"),
        channel("other", "Other", "lobby", "lobby"),
        channel("other", "Other", "armada", "armada"),
      ],
    };
  }

  const optionNames = () => screen.getAllByRole("option").map((o) => o.textContent ?? "");

  it("finds a channel in another community by name, ahead of every DM", async () => {
    withManyDms();
    renderSwitcher();
    const input = openSwitcher();
    await screen.findByRole("option", { name: /lobby/ });

    fireEvent.change(input, { target: { value: "armada" } });

    await waitFor(() => expect(optionNames()[0]).toMatch(/^armada/));
    expect(screen.queryByRole("option", { name: /Anonymous/ })).not.toBeInTheDocument();
  });

  it("offers a server's most recently open channel first when its name is typed", async () => {
    withManyDms();
    fixture.lastChannels = { "c2:soapbox": "random" };
    renderSwitcher();
    const input = openSwitcher();
    await screen.findByRole("option", { name: /lobby/ });

    fireEvent.change(input, { target: { value: "soapbox" } });

    await waitFor(() => expect(optionNames()[0]).toMatch(/^random/));
    expect(optionNames()).toContain("Soapbox");
    expect(optionNames().some((n) => /lobby|armada/.test(n))).toBe(false);
  });

  it("finds a DM by its person's name, ahead of a channel the name only starts", async () => {
    withManyDms();
    (fixture.entries as { channels: unknown[] }).channels.push(channel("other", "Other", "aliceart", "alice-art"));
    renderSwitcher();
    const input = openSwitcher();
    await screen.findByRole("option", { name: /lobby/ });

    fireEvent.change(input, { target: { value: "alice" } });

    await waitFor(() => expect(optionNames()[0]).toMatch(/^alice/));
    expect(optionNames()[0]).toMatch(/Direct message/);
    expect(optionNames()[1]).toMatch(/^alice-art/);
  });

  it("puts the recently visited one first among equally close matches", async () => {
    withManyDms();
    (fixture.entries as { channels: unknown[] }).channels.push(channel("other", "Other", "random", "random"));
    recordSwitcherVisit(["c2:other::random"]);
    renderSwitcher();
    const input = openSwitcher();
    await screen.findByRole("option", { name: /lobby/ });

    fireEvent.change(input, { target: { value: "random" } });

    await waitFor(() => expect(optionNames().slice(0, 2)).toEqual(["randomOther", "randomSoapbox"]));
  });

  it("records the pages it navigates through as visits", () => {
    render(
      <MemoryRouter initialEntries={["/c/comm/chan"]}>
        <QuickSwitcher />
      </MemoryRouter>,
    );
    _resetSwitcherVisitsForTests(); // read back from storage, not the memo
    expect(Object.keys(getSwitcherVisits())).toEqual(["c2:comm", "c2:comm::chan"]);
  });
});
