// Wiring test for the rail's drag-to-reorder/fold gesture: mounts the real
// ServerRail (data hooks mocked), fakes slot geometry (jsdom has no layout),
// and drives the pointer-event flow to assert drops land in the layout.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { nip19 } from "nostr-tools";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultConfig, type AppConfig } from "@/contexts/AppContext";
import { flattenLayout } from "@/lib/railLayout";

import { ServerRail } from "./ServerRail";

// ─── Mocks: data hooks (the rail's view data, all inert) ─────────────────

vi.mock("@/components/dialogs/AddDialog", () => ({ AddDialog: () => null }));
vi.mock("@/hooks/useCall", () => ({ useCall: () => ({ activeCall: null }) }));
vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: { pubkey: "test-pubkey" } }),
}));
// Per-peer DM unread, settable per test (drives the pinned-DM badge).
const dmUnread = vi.hoisted(() => ({}) as Record<string, boolean>);
vi.mock("@/hooks/useDirectMessages", () => ({
  useHasUnreadDMs: () => false,
  useDmPeerUnread: (peer?: string) => Boolean(peer && dmUnread[peer]),
}));
const recentDmActivity = vi.hoisted(() => ({ items: [] as Array<{
  key: string;
  peers: string[];
  route: string;
  createdAt: number;
  eventId: string;
  author: string;
  unreadCount: number;
  unread: boolean;
}> }));
vi.mock("@/hooks/useDmActivity", () => ({
  useDmActivity: () => ({ items: recentDmActivity.items, isLoading: false }),
}));
vi.mock("@/hooks/useDmConversationName", () => ({
  useDmConversationName: (peers: string[]) => ({
    name: peers.map((peer) => authorNames[peer] ?? peer.slice(0, 8)).join(", "),
    names: [],
    searchText: "",
  }),
}));
// Profile metadata for DMs on the rail, settable per test.
const authorNames = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock("@/hooks/useAuthor", () => ({
  useAuthor: (pubkey?: string) => ({
    data: pubkey && authorNames[pubkey] ? { metadata: { name: authorNames[pubkey] } } : undefined,
  }),
}));
vi.mock("@/hooks/useMeshTransport", () => ({
  useMeshTransport: () => ({ mesh: { available: false } }),
}));
const relayGroups = vi.hoisted(
  () => ({}) as Record<string, Array<{ id: string }>>,
);
vi.mock("@/hooks/useRelayGroups", () => ({
  useRelayGroups: (url?: string) => ({ data: (url && relayGroups[url]) || [] }),
}));
vi.mock("@/hooks/useRelayInfo", () => ({ useRelayInfo: () => ({ data: undefined }) }));
// Per-relay unread state, settable per test (drives badges + folder rollups).
const relayUnread = vi.hoisted(
  () => ({}) as Record<string, {
    byGroup?: Record<string, { latest: number; mention: boolean }>;
    anyUnread: boolean;
    anyMention: boolean;
  }>,
);
vi.mock("@/hooks/useRelayUnread", () => ({
  useRelayUnread: (url?: string) => ({
    byGroup: {},
    anyUnread: false,
    anyMention: false,
    ...((url && relayUnread[url]) || {}),
  }),
}));
const markRead = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useReadState", () => ({
  channelReadKey: (relayUrl: string, groupId: string) => `${relayUrl}::${groupId}`,
  useReadState: () => ({
    readState: {},
    getLastRead: () => 0,
    markRead,
    hydrate: vi.fn(),
  }),
  useReadStateSelect: (select: (map: Record<string, number>) => unknown) => select({}),
  useReadStateActions: () => ({ getLastRead: () => 0, markRead }),
}));
// The kind 10009 write the rail makes to keep relay order in sync. Hoisted so
// a test can assert what did — and didn't — reach the user's server list.
const updateGroupList = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/hooks/useUserGroupList", () => ({
  useUpdateUserGroupList: () => ({ mutateAsync: updateGroupList }),
}));
// The rail's NIP-29 half comes from the kind 10009 list. `extraServers` lets a
// suite add members beyond the three base ones.
vi.mock("@/hooks/useNip29Servers", () => ({
  useNip29Servers: () => [
    "wss://a.example/",
    "wss://b.example/",
    "wss://c.example/",
    ...extraServers,
  ],
}));
vi.mock("@/concord/hooks/useCommunityList", () => ({
  useCommunityList: () => ({ data: { decryptFailed: false } }),
  useCommunity: () => undefined,
  useLiveCommunities: () => [],
  useIsExcluded: () => false,
}));
vi.mock("@/concord/hooks/useControlPlane", () => ({
  useChannels: () => [],
  useControlFold: () => ({ data: undefined }),
}));
vi.mock("@/concord/hooks/useConcordUnread", () => ({
  useConcordUnread: () => ({ byChannel: {} }),
}));
vi.mock("@/concord/hooks/useDirectInvites", () => ({
  useInviteInbox: () => ({ items: [], requests: [], unreadCount: 0 }),
}));
vi.mock("@/concord/hooks/useDecryptedImage", () => ({
  useDecryptedImage: () => undefined,
}));
vi.mock("@/lib/haptics", () => ({ impact: vi.fn() }));

beforeEach(() => {
  recentDmActivity.items = [];
});

const RELAY_A = "wss://a.example/";
const RELAY_B = "wss://b.example/";
const RELAY_C = "wss://c.example/";

vi.mock("@/lib/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform")>();
  return {
    ...actual,
    normalizeRelayUrl: (u: string) => u,
    relayToRouteParam: (u: string) => encodeURIComponent(u),
  };
});

// Mutable config store backing the mocked AppContext.
let config: AppConfig;
// Servers beyond the three base ones, as if they were in the 10009 list.
let extraServers: string[] = [];
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({
    config,
    updateConfig: (updater: (c: AppConfig) => AppConfig) => {
      config = updater(config);
    },
  }),
}));

// ─── Fake geometry: sequential 48px slots at a 68px pitch ────────────────
//
// jsdom computes no layout, so getBoundingClientRect is patched to give every
// [data-rail-anchor] element a viewport rect derived from its DOM order.
const SLOT_TOP = 100;
const PITCH = 68;
const SIZE = 48;

// A folder's open grid: three tiles to a row, beside the rail.
const GRID_LEFT = 120;
const GRID_TOP = 140;
const GRID_GAP = 12;

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    top,
    height,
    bottom: top + height,
    left,
    right: left + width,
    width,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function installGeometry() {
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const el = this as HTMLElement;
    const grid = el.closest("[data-rail-grid]");
    if (grid && el.hasAttribute("data-rail-anchor")) {
      const idx = Array.from(grid.querySelectorAll("[data-rail-anchor]")).indexOf(el);
      return rect(gridCellLeft(idx % 3), GRID_TOP + Math.floor(idx / 3) * (SIZE + GRID_GAP), SIZE, SIZE);
    }
    // The popover around the grid.
    if (el.getAttribute("role") === "dialog" && el.querySelector("[data-rail-grid]")) {
      return rect(GRID_LEFT - 16, GRID_TOP - 40, 3 * SIZE + 2 * GRID_GAP + 32, 400);
    }
    const anchored = Array.from(document.querySelectorAll("[data-rail-anchor]")).filter(
      (a) => !a.closest("[data-rail-grid]"),
    );
    const idx = anchored.indexOf(el);
    const top = idx === -1 ? 0 : SLOT_TOP + idx * PITCH;
    return rect(0, top, 72, idx === -1 ? 800 : SIZE);
  };
  return () => {
    Element.prototype.getBoundingClientRect = original;
  };
}

/** Viewport Y of the center of the nth anchored slot (DOM order). */
const slotCenter = (idx: number) => SLOT_TOP + idx * PITCH + SIZE / 2;

/** Viewport X of the left edge of the grid's nth column. */
const gridCellLeft = (col: number) => GRID_LEFT + col * (SIZE + GRID_GAP);

// ─── Pointer-event helpers (jsdom has no PointerEvent) ──────────────────

function firePointer(
  target: EventTarget,
  type: string,
  opts: { x: number; y: number; pointerId?: number; pointerType?: string; button?: number },
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: opts.x,
    clientY: opts.y,
    button: opts.button ?? 0,
  });
  Object.defineProperty(ev, "pointerId", { value: opts.pointerId ?? 1 });
  Object.defineProperty(ev, "pointerType", { value: opts.pointerType ?? "mouse" });
  act(() => {
    target.dispatchEvent(ev);
  });
}

/** Mouse-drag the element at anchor `from` and drop at viewport y `toY`. */
async function mouseDrag(fromAnchor: string, toY: number) {
  const el = document.querySelector(`[data-rail-anchor="${fromAnchor}"]`);
  expect(el, `element with anchor ${fromAnchor}`).toBeTruthy();
  const anchored = Array.from(document.querySelectorAll("[data-rail-anchor]"));
  const startY = slotCenter(anchored.indexOf(el!));
  firePointer(el!, "pointerdown", { x: 36, y: startY });
  // Hold through the long-press threshold (~300ms) to pick up…
  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });
  // …drag to the target…
  firePointer(window, "pointermove", { x: 36, y: toY });
  // …and drop.
  firePointer(window, "pointerup", { x: 36, y: toY });
}

function renderRail(initialEntries: string[] = ["/"]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <TooltipProvider>
        {/* jsdom's matchMedia reports matches:false, so the layout reads as the
            desktop side-by-side one — the shell variant is the live rail there. */}
        <ServerRail variant="shell" />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

/** The active-route blade (left bar) inside an anchored rail entry, if lit. */
function bladeIsLit(anchor: string): boolean {
  const el = document.querySelector(`[data-rail-anchor="${anchor}"]`);
  expect(el, `element with anchor ${anchor}`).toBeTruthy();
  const blade = Array.from(el!.querySelectorAll("span")).find((s) =>
    s.className.includes("w-[3px]"),
  );
  return blade !== undefined && blade.className.includes("h-12");
}

describe("ServerRail drag wiring", () => {
  let restoreGeometry: () => void;

  beforeEach(() => {
    extraServers = [];
    config = { ...defaultConfig, railLayout: [] };
    restoreGeometry = installGeometry();
    // Fake timers so the ~300ms long-press pickup is crossed on the virtual
    // clock rather than by really sleeping 350ms in each of these tests.
    vi.useFakeTimers();
    return () => {
      vi.useRealTimers();
      restoreGeometry();
    };
  });

  it("drops one server onto another to create a folder", async () => {
    renderRail();
    // Slots (DOM order): 0=A, 1=B, 2=C.
    await mouseDrag(`item:${RELAY_A}`, slotCenter(1)); // middle of B → combine
    expect(config.railLayout).toEqual([
      { type: "folder", id: expect.any(String), name: "", keys: [RELAY_B, RELAY_A] },
      { type: "item", key: RELAY_C },
    ]);
  });

  it("drops a server onto a collapsed folder to move it inside", async () => {
    config.railLayout = [
      { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B] },
      { type: "item", key: RELAY_C },
    ];
    renderRail();
    // Slots (DOM order): 0=folder f (collapsed), 1=C.
    await mouseDrag(`item:${RELAY_C}`, slotCenter(0)); // middle of the folder → into it
    expect(config.railLayout).toEqual([
      { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B, RELAY_C] },
    ]);
  });

  it("accepts a drop near the folder's edge, not just its center", async () => {
    config.railLayout = [
      { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B] },
      { type: "item", key: RELAY_C },
    ];
    renderRail();
    await mouseDrag(`item:${RELAY_C}`, SLOT_TOP + 2); // 2px into the folder's rect
    expect(config.railLayout).toEqual([
      { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B, RELAY_C] },
    ]);
  });

  it("drops between entries to reorder", async () => {
    renderRail();
    // Drop A into the gap just above C (below B's center, above C's top).
    await mouseDrag(`item:${RELAY_A}`, SLOT_TOP + 2 * PITCH - 6);
    expect(flattenLayout(config.railLayout)).toEqual([RELAY_B, RELAY_A, RELAY_C]);
  });

  it("drags an item out of the open folder's grid to dissolve a 2-item folder", async () => {
    config.railLayout = [
      { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B] },
      { type: "item", key: RELAY_C },
    ];
    renderRail();
    fireEvent.click(screen.getByRole("button", { name: "Folder" }));
    const grid = screen.getByRole("dialog", { name: "Folder" });
    // The grid's tiles aren't rail slots: the rail is 0=folder f, 1=C.
    const el = grid.querySelector(`[data-rail-anchor="item:${RELAY_A}"]`)!;
    firePointer(el, "pointerdown", { x: gridCellLeft(0) + SIZE / 2, y: GRID_TOP + SIZE / 2 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    firePointer(window, "pointermove", { x: 36, y: SLOT_TOP + 4 * PITCH }); // over the rail, below everything → end
    firePointer(window, "pointerup", { x: 36, y: SLOT_TOP + 4 * PITCH });
    expect(config.railLayout).toEqual([
      { type: "item", key: RELAY_B },
      { type: "item", key: RELAY_C },
      { type: "item", key: RELAY_A },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("within the open grid", () => {
    beforeEach(() => {
      config.railLayout = [
        { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B, RELAY_C] },
      ];
    });

    /** Drag a member of the open grid by mouse, from its cell to (x, y). */
    function dragInGrid(relay: string, x: number, y: number, between?: () => void) {
      const grid = screen.getByRole("dialog", { name: "Folder" });
      const el = grid.querySelector(`[data-rail-anchor="item:${relay}"]`)!;
      const r = el.getBoundingClientRect();
      firePointer(el, "pointerdown", { x: r.left + SIZE / 2, y: r.top + SIZE / 2 });
      firePointer(window, "pointermove", { x, y });
      between?.();
      firePointer(window, "pointerup", { x, y });
    }

    const row0 = GRID_TOP + SIZE / 2;

    it("drops before the member it's released ahead of, and stays open on the new order", () => {
      renderRail();
      fireEvent.click(screen.getByRole("button", { name: "Folder" }));
      // Left of C's center: before C.
      dragInGrid(RELAY_A, gridCellLeft(2) + 4, row0, () => {
        const marker = document.querySelector<HTMLElement>("[data-rail-grid-marker]");
        expect(marker).toBeTruthy();
        expect(marker!.style.left).toBe(`${gridCellLeft(2) - GRID_GAP / 2}px`);
      });
      expect(config.railLayout).toEqual([
        { type: "folder", id: "f", name: "", keys: [RELAY_B, RELAY_A, RELAY_C] },
      ]);
      expect(document.querySelector("[data-rail-grid-marker]")).toBeNull();
      expect(screen.getByRole("dialog", { name: "Folder" })).toBeTruthy();
    });

    it("drops past the last member to the end", () => {
      renderRail();
      fireEvent.click(screen.getByRole("button", { name: "Folder" }));
      dragInGrid(RELAY_A, gridCellLeft(2) + SIZE - 2, row0);
      expect(config.railLayout).toEqual([
        { type: "folder", id: "f", name: "", keys: [RELAY_B, RELAY_C, RELAY_A] },
      ]);
    });

    it("a drop on the member's own place changes nothing", () => {
      renderRail();
      fireEvent.click(screen.getByRole("button", { name: "Folder" }));
      // Still ahead of C: where B already is.
      dragInGrid(RELAY_B, gridCellLeft(1) + SIZE - 2, row0);
      expect(config.railLayout).toEqual([
        { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B, RELAY_C] },
      ]);
      expect(screen.getByRole("dialog", { name: "Folder" })).toBeTruthy();
    });
  });

  it("mouse press-and-hold picks up: cursor flips to grabbing, drop applies", async () => {
    renderRail();
    const el = document.querySelector(`[data-rail-anchor="item:${RELAY_A}"]`)!;
    firePointer(el, "pointerdown", { x: 36, y: slotCenter(0) });
    // No movement — the long-press threshold (~300ms) alone fires the pickup…
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    // …and the entry reads as held: the global grabbing cursor plus the
    // full-viewport cursor overlay (what actually flips the cursor in
    // Chromium while the button is down).
    expect(document.body.style.cursor).toBe("grabbing");
    expect(document.querySelector("[data-rail-drag-overlay]")).toBeTruthy();
    firePointer(window, "pointermove", { x: 36, y: slotCenter(1) });
    firePointer(window, "pointerup", { x: 36, y: slotCenter(1) });
    expect(document.body.style.cursor).toBe("");
    expect(document.querySelector("[data-rail-drag-overlay]")).toBeNull();
    expect(config.railLayout).toEqual([
      { type: "folder", id: expect.any(String), name: "", keys: [RELAY_B, RELAY_A] },
      { type: "item", key: RELAY_C },
    ]);
  });

  it("a mouse picks up as soon as it moves, without waiting for the hold", () => {
    renderRail();
    const el = document.querySelector(`[data-rail-anchor="item:${RELAY_A}"]`)!;
    firePointer(el, "pointerdown", { x: 36, y: slotCenter(0) });
    firePointer(window, "pointermove", { x: 36, y: slotCenter(2) });
    expect(document.body.style.cursor).toBe("grabbing");
    firePointer(window, "pointerup", { x: 36, y: slotCenter(2) });
    expect(config.railLayout).toEqual([
      { type: "item", key: RELAY_B },
      { type: "folder", id: expect.any(String), name: "", keys: [RELAY_C, RELAY_A] },
    ]);
  });

  it("a drag dropped back into its own place persists nothing", () => {
    renderRail();
    const el = document.querySelector(`[data-rail-anchor="item:${RELAY_A}"]`)!;
    firePointer(el, "pointerdown", { x: 36, y: slotCenter(0) });
    firePointer(window, "pointermove", { x: 36, y: slotCenter(0) + 8 });
    firePointer(window, "pointerup", { x: 36, y: slotCenter(0) + 8 });
    expect(config.railLayout).toEqual([]);
  });

  it("mouse press-and-hold released in place aborts, so the tap still navigates", async () => {
    renderRail();
    const el = document.querySelector(`[data-rail-anchor="item:${RELAY_A}"]`)!;
    firePointer(el, "pointerdown", { x: 36, y: slotCenter(0) });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    firePointer(window, "pointerup", { x: 36, y: slotCenter(0) });
    expect(document.body.style.cursor).toBe("");
    // A pickup that never travelled is a long-held TAP, not a reorder: it must
    // NOT apply a (no-op) drop or suppress the navigation click. Nothing is
    // persisted (no fold, no materialised order) and the click navigates.
    expect(config.railLayout).toEqual([]);
  });

  it("touch long-press picks up, claims touchmove from the browser, and drops", async () => {
    renderRail();
    const el = document.querySelector(`[data-rail-anchor="item:${RELAY_A}"]`)!;
    firePointer(el, "pointerdown", { x: 36, y: slotCenter(0), pointerType: "touch" });
    // Long-press threshold (~300ms) fires the pickup.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    // With the drag live, raw touchmove must be canceled — otherwise the
    // browser pans the rail (touch-action was resolved at gesture start)
    // and kills the drag with pointercancel. The canceller lives permanently
    // on the nav (Chrome ignores blocking listeners attached mid-gesture),
    // and touch events keep targeting the touchstart element, so dispatch
    // there and let it bubble through the rail.
    const touchMove = new Event("touchmove", { bubbles: true, cancelable: true });
    act(() => {
      el.dispatchEvent(touchMove);
    });
    expect(touchMove.defaultPrevented).toBe(true);
    firePointer(window, "pointermove", { x: 36, y: slotCenter(1), pointerType: "touch" });
    firePointer(window, "pointerup", { x: 36, y: slotCenter(1), pointerType: "touch" });
    expect(config.railLayout).toEqual([
      { type: "folder", id: expect.any(String), name: "", keys: [RELAY_B, RELAY_A] },
      { type: "item", key: RELAY_C },
    ]);
  });

  it("pointercancel aborts the drag without applying a drop", async () => {
    renderRail();
    const el = document.querySelector(`[data-rail-anchor="item:${RELAY_A}"]`)!;
    firePointer(el, "pointerdown", { x: 36, y: slotCenter(0), pointerType: "touch" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    firePointer(window, "pointermove", { x: 36, y: slotCenter(2), pointerType: "touch" });
    firePointer(window, "pointercancel", { x: 36, y: slotCenter(2), pointerType: "touch" });
    expect(config.railLayout).toEqual([]); // nothing persisted
  });
});

describe("ServerRail active-route blade", () => {
  let restoreGeometry: () => void;

  beforeEach(() => {
    extraServers = [];
    config = { ...defaultConfig, railLayout: [] };
    restoreGeometry = installGeometry();
    return () => restoreGeometry();
  });

  const ROOM_ROUTE = `/s/${encodeURIComponent(RELAY_A)}/room1`;

  it("lights the collapsed folder's blade when the open room's server is inside", () => {
    config.railLayout = [
      { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B] },
      { type: "item", key: RELAY_C },
    ];
    renderRail([ROOM_ROUTE]);
    expect(bladeIsLit("folder:f")).toBe(true);
    expect(bladeIsLit(`item:${RELAY_C}`)).toBe(false);
  });

  it("lights the child's blade in the open grid, not the folder's", () => {
    config.railLayout = [
      { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B] },
      { type: "item", key: RELAY_C },
    ];
    renderRail([ROOM_ROUTE]);
    fireEvent.click(screen.getByRole("button", { name: "Folder" }));
    expect(bladeIsLit(`item:${RELAY_A}`)).toBe(true);
    expect(bladeIsLit(`item:${RELAY_B}`)).toBe(false);
    expect(bladeIsLit("folder:f")).toBe(false);
  });
});

describe("ServerRail folder grid", () => {
  let restoreGeometry: () => void;

  beforeEach(() => {
    extraServers = [];
    config = {
      ...defaultConfig,
      railLayout: [
        { type: "folder", id: "f", name: "Games", keys: [RELAY_A, RELAY_B] },
        { type: "item", key: RELAY_C },
      ],
    };
    restoreGeometry = installGeometry();
    return () => restoreGeometry();
  });

  const rail = () => document.querySelector("[data-rail-scroller]")!;
  const tile = (root: ParentNode, relay: string) => root.querySelector(`[data-rail-anchor="item:${relay}"]`);

  it("opens the folder's members beside the rail, which stays as it was", () => {
    renderRail();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Games" }));
    const grid = screen.getByRole("dialog", { name: "Games" });
    for (const relay of [RELAY_A, RELAY_B]) {
      expect(tile(grid, relay)).toBeTruthy();
      expect(tile(rail(), relay)).toBeNull();
    }
  });

  /** Radix hands focus back a task after the content unmounts. */
  const focusSettled = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  it("closes once a member is chosen, without handing focus back to the folder", async () => {
    renderRail();
    const folder = screen.getByRole("button", { name: "Games" });
    fireEvent.click(folder);
    fireEvent.click(tile(screen.getByRole("dialog", { name: "Games" }), RELAY_B)!);
    expect(screen.queryByRole("dialog")).toBeNull();
    await focusSettled();
    // Focus there would open the folder's tooltip beside the room just opened.
    expect(document.activeElement).not.toBe(folder);
  });

  it("closes on Escape, back to the folder, and the folder toggles it", async () => {
    renderRail();
    const folder = screen.getByRole("button", { name: "Games" });
    fireEvent.click(folder);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await focusSettled();
    expect(document.activeElement).toBe(folder);
    fireEvent.click(folder);
    expect(screen.getByRole("dialog", { name: "Games" })).toBeTruthy();
    fireEvent.click(folder);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("ServerRail community context controls", () => {
  let restoreGeometry: () => void;

  beforeEach(() => {
    extraServers = [];
    config = { ...defaultConfig, railLayout: [] };
    for (const key of Object.keys(relayGroups)) delete relayGroups[key];
    for (const key of Object.keys(relayUnread)) delete relayUnread[key];
    markRead.mockClear();
    restoreGeometry = installGeometry();
    return () => restoreGeometry();
  });

  it("marks every unread server channel read from the rail menu", async () => {
    relayGroups[RELAY_A] = [{ id: "general" }, { id: "random" }];
    relayUnread[RELAY_A] = {
      byGroup: {
        general: { latest: 41, mention: false },
        random: { latest: 73, mention: true },
      },
      anyUnread: true,
      anyMention: true,
    };
    renderRail();

    fireEvent.contextMenu(document.querySelector(`[data-rail-anchor="item:${RELAY_A}"]`)!);
    expect(await screen.findByText("Server notifications")).toBeTruthy();
    fireEvent.click(screen.getByText("Mark as read"));

    expect(markRead).toHaveBeenCalledTimes(2);
    expect(markRead).toHaveBeenCalledWith(`${RELAY_A}::general`, 41);
    expect(markRead).toHaveBeenCalledWith(`${RELAY_A}::random`, 73);
  });
});

describe("ServerRail folder notification rollup", () => {
  let restoreGeometry: () => void;

  // Five members: D and E come from the user's kind 10009 list; the collapsed
  // mini grid only shows the first four, so activity on E must surface via the
  // folder badge.
  const RELAY_D = "wss://d.example/";
  const RELAY_E = "wss://e.example/";

  beforeEach(() => {
    extraServers = [RELAY_D, RELAY_E];
    config = {
      ...defaultConfig,
      railLayout: [
        { type: "folder", id: "f", name: "", keys: [RELAY_A, RELAY_B, RELAY_C, RELAY_D, RELAY_E] },
      ],
    };
    for (const key of Object.keys(relayUnread)) delete relayUnread[key];
    restoreGeometry = installGeometry();
    return () => restoreGeometry();
  });

  const folderBtn = () => document.querySelector('[data-rail-anchor="folder:f"]')!;

  it("shows a mention badge on the collapsed folder for a member beyond the grid", () => {
    relayUnread[RELAY_E] = { anyUnread: true, anyMention: true };
    renderRail();
    expect(folderBtn().querySelector('[aria-label="You were mentioned"]')).toBeTruthy();
  });

  it("shows an unread dot on the collapsed folder for plain unread", () => {
    relayUnread[RELAY_E] = { anyUnread: true, anyMention: false };
    renderRail();
    expect(folderBtn().querySelector('[aria-label="Unread messages"]')).toBeTruthy();
    expect(folderBtn().querySelector('[aria-label="You were mentioned"]')).toBeNull();
  });

  it("shows nothing when no member has activity", () => {
    renderRail();
    expect(folderBtn().querySelector('[aria-label="Unread messages"]')).toBeNull();
    expect(folderBtn().querySelector('[aria-label="You were mentioned"]')).toBeNull();
  });
});

// ─── DMs pinned to the rail ─────────────────────────────────────────────
//
// A DM is on the rail because the user put it there and nowhere else records
// that, so the arrangement is its whole source of truth: a `dm:` key IS the
// item. These assert it renders from the layout alone, points at the peer's
// thread, and is otherwise an ordinary rail item.

describe("ServerRail DMs", () => {
  const PEER = "a".repeat(64);
  const DM_KEY = `dm:${PEER}`;
  const DM_ANCHOR = `item:${DM_KEY}`;
  const dmHref = `/dm/${nip19.npubEncode(PEER)}`;

  let restoreGeometry: () => void;

  beforeEach(() => {
    extraServers = [];
    // The DM is the only thing STORED; the three servers are appended live, so
    // this also covers a key arriving from another device's arrangement.
    config = {
      ...defaultConfig,
      railLayout: [{ type: "item", key: DM_KEY }],
    };
    for (const key of Object.keys(dmUnread)) delete dmUnread[key];
    for (const key of Object.keys(authorNames)) delete authorNames[key];
    updateGroupList.mockClear();
    restoreGeometry = installGeometry();
    // Fake timers so the two drag cases here cross the long-press pickup on the
    // virtual clock rather than really sleeping; the render-only cases are
    // unaffected by it.
    vi.useFakeTimers();
    return () => {
      vi.useRealTimers();
      restoreGeometry();
    };
  });

  const dmBtn = () => document.querySelector(`[data-rail-anchor="${DM_ANCHOR}"]`)!;

  it("renders an icon for a DM key and links to the peer's thread", () => {
    authorNames[PEER] = "Sam";
    renderRail();
    expect(dmBtn()).toBeTruthy();
    // The thread, not `/dm` — on mobile the list is the same route's other
    // state, which is exactly what the icon exists to skip.
    expect(dmBtn().getAttribute("href")).toBe(dmHref);
    expect(dmBtn().getAttribute("aria-label")).toBe("Sam");
  });

  it("lights the active blade when that thread is open", () => {
    renderRail([dmHref]);
    expect(bladeIsLit(DM_ANCHOR)).toBe(true);
    expect(bladeIsLit(`item:${RELAY_A}`)).toBe(false);
  });

  it("stays lit inside the thread's permalink route", () => {
    renderRail([`${dmHref}/m/abc123`]);
    expect(bladeIsLit(DM_ANCHOR)).toBe(true);
  });

  it("badges unread messages, and drops the badge while the thread is open", () => {
    dmUnread[PEER] = true;
    const { unmount } = renderRail();
    expect(dmBtn().querySelector('[aria-label="1 unread message"]')?.textContent).toBe("1");
    unmount();
    renderRail([dmHref]);
    expect(dmBtn().querySelector('[aria-label="1 unread message"]')).toBeNull();
  });

  it("folders with a community like any other item", async () => {
    renderRail();
    // Slots (DOM order): 0=DM, 1=A, 2=B, 3=C.
    await mouseDrag(DM_ANCHOR, slotCenter(1)); // middle of A → combine
    expect(config.railLayout).toEqual([
      { type: "folder", id: expect.any(String), name: "", keys: [RELAY_A, DM_KEY] },
      { type: "item", key: RELAY_B },
      { type: "item", key: RELAY_C },
    ]);
  });

  it("never sends the DM key to the kind 10009 server list", async () => {
    renderRail();
    await mouseDrag(DM_ANCHOR, slotCenter(1));
    expect(updateGroupList).toHaveBeenCalledWith({
      type: "reorder-servers",
      urls: [RELAY_A, RELAY_B, RELAY_C],
    });
  });
});

describe("ServerRail recent DMs", () => {
  let restoreGeometry: () => void;

  beforeEach(() => {
    extraServers = [];
    config = { ...defaultConfig, railLayout: [] };
    restoreGeometry = installGeometry();
    return () => restoreGeometry();
  });

  it("shows the three newest unread conversations with counts and drops read ones", () => {
    recentDmActivity.items = ["a", "b", "c", "d", "e"].map((key, index) => ({
      key,
      peers: [key.repeat(64)],
      route: `/dm/${key}`,
      createdAt: 40 - index,
      eventId: `event-${key}`,
      author: key.repeat(64),
      unreadCount: key === "a" ? 12 : key === "b" ? 0 : 1,
      unread: key !== "b",
    }));

    renderRail();

    const recent = Array.from(document.querySelectorAll<HTMLElement>("[data-recent-dm]"));
    expect(recent.map((item) => item.dataset.recentDm)).toEqual(["a", "c", "d"]);
    expect(recent.map((item) => item.getAttribute("href"))).toEqual(["/dm/a", "/dm/c", "/dm/d"]);
    expect(recent[0].querySelector('[aria-label="12 unread messages"]')?.textContent).toBe("12");
    expect(document.querySelector('[data-recent-dm="b"]')).toBeNull();
    const separator = document.querySelector("[data-rail-account-separator]");
    expect(separator).toBeTruthy();
    expect(separator!.compareDocumentPosition(document.querySelector(`[data-rail-anchor="item:${RELAY_A}"]`)!))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  const row = (letter: string, createdAt: number, unreadCount = 0) => ({
    key: letter.repeat(64), peers: [letter.repeat(64)], route: `/dm/${letter}`,
    createdAt, unreadCount, unread: unreadCount > 0, eventId: `event-${letter}`, author: letter.repeat(64),
  });
  const recentKeys = () => Array.from(document.querySelectorAll<HTMLElement>("[data-recent-dm]"))
    .map((element) => element.dataset.recentDm);
  const refresh = (view: ReturnType<typeof renderRail>) => view.rerender(
    <MemoryRouter><TooltipProvider><ServerRail variant="shell" /></TooltipProvider></MemoryRouter>,
  );

  it("shows all known conversations beyond the unread limit, keeping read ones", () => {
    config = { ...config, recentRailDmsMode: "all" };
    recentDmActivity.items = [row("a", 10), row("b", 30, 2), row("c", 20), row("d", 50), row("e", 40)];
    renderRail();
    expect(recentKeys()).toEqual(["d", "e", "b", "c", "a"].map((key) => key.repeat(64)));
    expect(document.querySelector('[aria-label="2 unread messages"]')).toBeTruthy();
  });

  it("moves either an outgoing or incoming message to the top without dropping read conversations", () => {
    config = { ...config, recentRailDmsMode: "all" };
    recentDmActivity.items = [row("a", 30, 1), row("b", 20), row("c", 10)];
    const view = renderRail();
    recentDmActivity.items = [row("a", 30, 1), row("b", 20), { ...row("c", 40), author: "test-pubkey" }];
    refresh(view);
    expect(recentKeys()).toEqual(["c", "a", "b"].map((key) => key.repeat(64)));
    recentDmActivity.items = [row("a", 30), row("b", 50, 1), row("c", 40)];
    refresh(view);
    expect(recentKeys()).toEqual(["b", "c", "a"].map((key) => key.repeat(64)));
  });

  it("deduplicates pinned bubbles and restores their arrangement when all mode is switched off", () => {
    const key = "a".repeat(64);
    const layout = [{ type: "item" as const, key: `dm:${key}` }];
    config = { ...config, recentRailDmsMode: "all", railLayout: layout };
    recentDmActivity.items = [row("a", 30, 2), row("b", 20)];
    const view = renderRail();
    expect(recentKeys()).toEqual([key, "b".repeat(64)]);
    expect(document.querySelector(`[data-rail-anchor="item:dm:${key}"]`)).toBeNull();
    config = { ...config, recentRailDmsMode: "unread" };
    refresh(view);
    expect(recentKeys()).toEqual([]);
    expect(document.querySelector(`[data-rail-anchor="item:dm:${key}"]`)).toBeTruthy();
    expect(config.railLayout).toEqual(layout);
  });

  it("respects closed conversations and reopens them when a new message arrives", () => {
    const first = row("a", 30);
    config = { ...config, recentRailDmsMode: "all", railLayout: [{ type: "item", key: `dm:${first.key}` }], closedDms: { [first.key]: { createdAt: 30, eventId: first.eventId } } };
    recentDmActivity.items = [first, row("b", 20)];
    const view = renderRail();
    expect(recentKeys()).toEqual(["b".repeat(64)]);
    expect(document.querySelector(`[data-rail-anchor="item:dm:${first.key}"]`)).toBeNull();
    recentDmActivity.items = [{ ...first, eventId: "new-message" }, row("b", 20)];
    refresh(view);
    expect(recentKeys()).toEqual([first.key, "b".repeat(64)]);
  });

  it("supports group bubbles and hides all automatic bubbles when disabled", () => {
    const group = { ...row("a", 30), key: `${"a".repeat(64)},${"b".repeat(64)}`, peers: ["a".repeat(64), "b".repeat(64)] };
    config = { ...config, recentRailDmsMode: "all" };
    recentDmActivity.items = [group, row("c", 20)];
    const view = renderRail();
    expect(recentKeys()).toEqual([group.key, "c".repeat(64)]);
    config = { ...config, showRecentRailDms: false };
    refresh(view);
    expect(recentKeys()).toEqual([]);
    config = { ...config, showRecentRailDms: true, dmsDisabled: true };
    refresh(view);
    expect(recentKeys()).toEqual([]);
  });
});
