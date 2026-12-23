import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type { CommunitySettingsTab } from "@/concord/lib/moderationPanes";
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
const client = new QueryClient();

function Page({ tabStrip, onOpenMembers }: { tabStrip: boolean; onOpenMembers?: () => void }) {
  const [tab, setTab] = useState<CommunitySettingsTab>("overview");
  return (
    <QueryClientProvider client={client}>
      <CommunitySettingsView
        community={community}
        metadata={undefined}
        ownerHex={undefined}
        memberCount={1}
        canManageMetadata={false}
        canManageChannels={false}
        tab={tab}
        onTabChange={setTab}
        tabStrip={tabStrip}
        onOpenMembers={onOpenMembers}
      />
    </QueryClientProvider>
  );
}

describe("CommunitySettingsView's tab strip", () => {
  it("switches section, and keeps it when the layout changes to the sidebar's and back", () => {
    const { rerender } = render(<Page tabStrip />);
    expect(screen.queryByText("Discord bridge")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Integrations" }));
    expect(screen.getByRole("button", { name: "Integrations" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Discord bridge")).toBeInTheDocument();

    rerender(<Page tabStrip={false} />);
    expect(screen.queryByRole("button", { name: "Integrations" })).not.toBeInTheDocument();
    expect(screen.getByText("Discord bridge")).toBeInTheDocument();

    rerender(<Page tabStrip />);
    expect(screen.getByRole("button", { name: "Integrations" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("CommunitySettingsView's member count", () => {
  it("opens the member list when the page hands it a way to (phones), and is plain text otherwise", () => {
    const onOpenMembers = vi.fn();
    const { rerender } = render(<Page tabStrip onOpenMembers={onOpenMembers} />);
    fireEvent.click(screen.getByRole("button", { name: /1 member/ }));
    expect(onOpenMembers).toHaveBeenCalledTimes(1);

    rerender(<Page tabStrip />);
    expect(screen.queryByRole("button", { name: /1 member/ })).not.toBeInTheDocument();
    expect(screen.getByText("1 member")).toBeInTheDocument();
  });
});
