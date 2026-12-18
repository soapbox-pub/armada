import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeDiscoverCard } from "./ThemeDiscoverCard";
import { buildThemeDefinitionEvent, THEME_DEFINITION_KIND } from "@/lib/themeEvent";

import type { NostrRumor } from "@/lib/nostrRumor";

const ME = "a".repeat(64);
const CREATOR = "c".repeat(64);
const KEEPER = "b".repeat(64);

const h = vi.hoisted(() => ({ publishEvent: vi.fn(), toast: vi.fn(), canSend: true }));

vi.mock("@/hooks/useNostrPublish", () => ({
  useNostrPublish: () => ({ mutateAsync: h.publishEvent, isPending: false }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: { pubkey: ME } }) }));
vi.mock("@/hooks/useTheme", () => ({ useTheme: () => ({ theme: "dark", customTheme: undefined }) }));
vi.mock("@/hooks/useUserThemes", () => ({ useUserThemes: () => ({ data: [] }) }));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/components/ui/avatar", () => ({
  Avatar: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  AvatarImage: () => null,
  AvatarFallback: () => null,
}));
vi.mock("@/hooks/useMediaPolicy", () => ({ useMediaSrc: () => undefined }));
vi.mock("@/hooks/useNaddrLink", () => ({ useNaddrLink: () => ({ naddr: undefined, copied: false, copy: vi.fn() }) }));
vi.mock("@/hooks/useToast", () => ({ toast: h.toast }));
vi.mock("@/hooks/useSendPrivateItem", () => ({ useCanSendPrivately: () => h.canSend, useSendPrivateItem: () => vi.fn() }));
vi.mock("@/components/chat/ProfilePreviewCard", () => ({
  ProfilePreviewCard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/DisplayName", () => ({ DisplayName: ({ name }: { name: string }) => <>{name}</> }));

const COLORS = { background: "275 31% 6%", text: "0 0% 100%", primary: "24 100% 50%" };

function rumor(pubkey: string, template: ReturnType<typeof buildThemeDefinitionEvent>): NostrRumor {
  return { ...template, id: `${pubkey}-event`, pubkey, created_at: 1 } as NostrRumor;
}

function renderCard(event: NostrRumor, privateCopy = false) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ThemeDiscoverCard event={event} privateCopy={privateCopy} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function savedTags(): Promise<string[][]> {
  fireEvent.click(screen.getByRole("button", { name: "Save to my themes" }));
  await waitFor(() => expect(h.publishEvent).toHaveBeenCalledTimes(1));
  return h.publishEvent.mock.calls[0][0].tags;
}

describe("ThemeDiscoverCard save", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.publishEvent.mockImplementation(async (t) => ({ ...t, id: "saved", pubkey: ME, created_at: 2, sig: "" }));
  });

  it("credits the theme's author on the saved copy", async () => {
    renderCard(rumor(CREATOR, buildThemeDefinitionEvent("Dusk", COLORS, "dusk", { font: { family: "Lora" } })));
    const tags = await savedTags();
    expect(tags).toContainEqual(["a", `${THEME_DEFINITION_KIND}:${CREATOR}:dusk`]);
    expect(tags).toContainEqual(["p", CREATOR]);
    expect(tags.find(([n]) => n === "f")?.[1]).toBe("Lora");
  });

  it("credits the original creator, not whoever kept the copy it was saved from", async () => {
    renderCard(rumor(KEEPER, buildThemeDefinitionEvent("Dusk", COLORS, "dusk-copy", {
      source: { pubkey: CREATOR, identifier: "dusk" },
    })));
    const tags = await savedTags();
    expect(tags).toContainEqual(["a", `${THEME_DEFINITION_KIND}:${CREATOR}:dusk`]);
    expect(tags).toContainEqual(["p", CREATOR]);
    expect(tags).not.toContainEqual(["p", KEEPER]);
  });
});

describe("ThemeDiscoverCard private copies", () => {
  beforeEach(() => vi.clearAllMocks());

  it("offers sending a published theme privately", () => {
    renderCard(rumor(CREATOR, buildThemeDefinitionEvent("Dusk", COLORS, "dusk")));
    expect(screen.getByRole("button", { name: "Send privately" })).toBeInTheDocument();
  });

  it("offers nothing that would publish or link a privately sent theme", () => {
    renderCard(rumor(CREATOR, buildThemeDefinitionEvent("Dusk", COLORS, "dusk")), true);
    expect(screen.getByText("Private theme")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try this theme" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save to my themes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send privately" })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("hides editing on the sender's own private copy", () => {
    renderCard(rumor(ME, buildThemeDefinitionEvent("Dusk", COLORS, "dusk")), true);
    expect(screen.queryByRole("button", { name: "Edit theme" })).toBeNull();
  });
});
