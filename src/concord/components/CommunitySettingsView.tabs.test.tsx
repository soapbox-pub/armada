import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Community } from "@/concord/lib/types";
import { CommunitySettingsView } from "./CommunitySettingsView";

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock("@/concord/hooks/useControlPlane", () => ({
  useChannels: () => [],
  useControlFold: () => ({ data: { channels: new Map(), liveInviteLinks: new Map() } }),
}));
vi.mock("@/concord/hooks/useCommunityActions", () => ({
  useCommunityManagement: () => ({ attachRepository: vi.fn(), detachRepository: vi.fn() }),
}));
vi.mock("@/concord/hooks/useRoles", async (orig) => ({
  ...(await orig<typeof import("@/concord/hooks/useRoles")>()),
  useMetadataActions: () => ({ updateMetadata: vi.fn(), isUpdating: false }),
}));
vi.mock("@/concord/hooks/useDiscoverListings", async (orig) => ({
  ...(await orig<typeof import("@/concord/hooks/useDiscoverListings")>()),
  useCommunityDiscoverListings: () => ({ listings: [] }),
}));
vi.mock("@/hooks/useUploadFile", () => ({ useUploadFile: () => ({ mutateAsync: vi.fn() }) }));
vi.mock("@/hooks/useToast", () => ({ toast: vi.fn() }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock("@/hooks/useAuthor", () => ({ useAuthor: () => ({ data: undefined }) }));
vi.mock("@/components/ImportFromDiscord", () => ({ DiscordBridgeSection: () => <p>Discord bridge</p> }));

const community = { idHex: "community", name: "Test", relays: [] } as unknown as Community;

function mount(props: Partial<React.ComponentProps<typeof CommunitySettingsView>> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <CommunitySettingsView
        community={community}
        metadata={undefined}
        ownerHex={undefined}
        memberCount={1}
        canManageMetadata={false}
        canManageChannels={false}
        {...props}
      />
    </QueryClientProvider>,
  );
}

describe("CommunitySettingsView's tab strip", () => {
  it("switches section when the page listens for the change but leaves the tab to the strip", () => {
    const onTabChange = vi.fn();
    mount({ onTabChange });
    expect(screen.queryByText("Discord bridge")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Integrations" }));

    expect(screen.getByRole("button", { name: "Integrations" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Discord bridge")).toBeInTheDocument();
    expect(onTabChange).toHaveBeenCalledWith("integrations");
  });

  it("follows the page's tab when controlled, without a strip of its own", () => {
    mount({ tab: "integrations", onTabChange: vi.fn() });
    expect(screen.queryByRole("button", { name: "Integrations" })).not.toBeInTheDocument();
    expect(screen.getByText("Discord bridge")).toBeInTheDocument();
  });
});
