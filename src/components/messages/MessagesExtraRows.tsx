import { Bluetooth, Loader2, Lock } from "lucide-react";
import { memo } from "react";

import type { ChatMsg } from "@/components/chat/transport";
import { MeshPeerAvatar } from "@/components/mesh/MeshPane";
import { CommunityAvatar } from "@/concord/components/CommunityAvatar";
import { useLockedInvites, type InviteInboxItem } from "@/concord/hooks/useDirectInvites";
import { useAuthor } from "@/hooks/useAuthor";
import { useMeshTransport } from "@/hooks/useMeshTransport";
import { FormattedMessage, useIntl } from "@/i18n";
import { getDisplayName } from "@/lib/getDisplayName";
import { meshIdentity } from "@/lib/meshIdentity";
import { cn } from "@/lib/utils";

/** A mesh DM thread, for its list row: who, and the newest message. */
export interface MeshDmEntry {
  peerID: string;
  nickname: string | undefined;
  latest: ChatMsg;
}

/**
 * What Messages lists beside conversations, and opens in the same pane: Concord
 * direct invites (CORD-05 §6) and the Bluetooth mesh.
 */
export interface MessagesExtras {
  invites: InviteInboxItem[];
  /** Invites from strangers, listed only under Requests. */
  inviteRequests: InviteInboxItem[];
  /** Where mesh can run; the Nearby row shows (on or off) only then. */
  showNearby: boolean;
  meshDms: MeshDmEntry[];
  active:
    | { kind: "invite"; wrapId: string }
    | { kind: "nearby"; peerID?: string }
    | undefined;
  openInvite: (wrapId: string) => void;
  openNearby: (peerID?: string) => void;
}

// The conversation row's shape (DMsPage `ConversationRow`): 48px avatars in a 64px
// row, a cut ::before fill so the row's clip can't crop anything around it.
const ROW =
  "relative flex items-center gap-3 w-full px-2 py-2 text-left before:hidden before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:clip-corner";
const rowFill = (active: boolean) =>
  active ? "isolate before:block before:bg-secondary" : "hover:isolate hover:before:block before:bg-secondary/60";

/**
 * One direct invite. Its square community tile and "Invited by" line say what it
 * is; a stranger's (`request`) holds the community's art and never reads unread.
 */
export const InviteListRow = memo(function InviteListRow({
  item,
  request = false,
  active,
  onOpen,
}: {
  item: InviteInboxItem;
  request?: boolean;
  active: boolean;
  onOpen: (wrapId: string) => void;
}) {
  const { invite } = item;
  const unread = item.unread && !request && !active;
  const sender = useAuthor(invite.sender);
  const senderName = getDisplayName(sender.data?.metadata, invite.sender);
  const intl = useIntl();

  return (
    <button type="button" onClick={() => onOpen(invite.wrapId)} className={cn(ROW, rowFill(active))}>
      <CommunityAvatar
        name={invite.name}
        communityId={invite.communityId}
        icon={invite.bundle.icon}
        held={request}
        className="size-12 text-lg"
      />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className={cn("text-chat truncate", unread ? "font-semibold text-foreground" : "font-medium")}>
          {invite.name}
        </div>
        <div className={cn("text-sm truncate", unread ? "text-foreground/80" : "text-muted-foreground")}>
          {invite.catchUp ? (
            <FormattedMessage id="invitesPage.row.keysBy" defaultMessage="Updated keys by {name}" values={{ name: senderName }} />
          ) : (
            <FormattedMessage id="invitesPage.row.invitedBy" defaultMessage="Invited by {name}" values={{ name: senderName }} />
          )}
        </div>
      </div>
      {unread && (
        <span
          className="shrink-0 size-2.5 rounded-full bg-primary"
          aria-label={intl.formatMessage({ id: "invitesPage.row.unread", defaultMessage: "Unread" })}
        />
      )}
    </button>
  );
});

/**
 * Invites that arrived but stay locked: the signer asks before each decrypt and bulk
 * decryption was declined. Nothing else says they exist, so the row does; a tap opens them.
 */
export function LockedInvitesRow() {
  const { count, open, opening } = useLockedInvites();
  if (count === 0) return null;
  return (
    <button
      type="button"
      onClick={() => void open().catch(() => undefined)}
      disabled={opening}
      className={cn(ROW, rowFill(false))}
    >
      <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-muted text-primary">
        {opening ? <Loader2 className="size-5 animate-spin" aria-hidden /> : <Lock className="size-5" aria-hidden />}
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-chat truncate font-medium">
          <FormattedMessage
            id="invitesPage.locked.title"
            defaultMessage="{count, plural, one {# invite waiting} other {# invites waiting}}"
            values={{ count }}
          />
        </div>
        <div className="text-sm truncate text-muted-foreground">
          <FormattedMessage id="invitesPage.locked.action" defaultMessage="Tap to decrypt with your signer" />
        </div>
      </div>
    </button>
  );
}

/** The mesh `#nearby` broadcast: where mesh chat is on, off, or starting. */
export function NearbyRow({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  const { mesh } = useMeshTransport();
  return (
    <button type="button" onClick={onOpen} className={cn(ROW, rowFill(active))}>
      <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-muted text-primary">
        <Bluetooth className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-chat truncate font-medium">
          <FormattedMessage id="meshPage.nearby" defaultMessage="Nearby" />
        </div>
        <div className="text-sm truncate text-muted-foreground">
          {!mesh.enabled ? (
            <FormattedMessage id="meshPage.disabled.title" defaultMessage="Mesh chat is off" />
          ) : !mesh.started ? (
            <FormattedMessage id="meshPage.starting" defaultMessage="Starting Bluetooth mesh…" />
          ) : (
            <FormattedMessage
              id="dmsPage.nearby.devices"
              defaultMessage="{count, plural, =0 {No devices in range} one {# device in range} other {# devices in range}}"
              values={{ count: mesh.peers.length }}
            />
          )}
        </div>
      </div>
    </button>
  );
}

/**
 * A mesh DM thread. The Bluetooth mark tells it from a Nostr DM with the same
 * person: the two are different conversations on different transports.
 */
export const MeshDmRow = memo(function MeshDmRow({
  entry,
  active,
  onOpen,
}: {
  entry: MeshDmEntry;
  active: boolean;
  onOpen: (peerID: string) => void;
}) {
  const identity = meshIdentity(entry.peerID, entry.nickname);
  return (
    <button type="button" onClick={() => onOpen(entry.peerID)} className={cn(ROW, rowFill(active))}>
      <span className="relative shrink-0">
        <MeshPeerAvatar peerID={entry.peerID} nickname={entry.nickname} className="size-12 text-lg" />
        <span className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-chrome">
          <Bluetooth className="size-3" aria-hidden />
        </span>
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-chat truncate font-medium" style={{ color: identity.color }}>
          {identity.name}
        </div>
        <div className="text-sm truncate text-muted-foreground">{entry.latest.content}</div>
      </div>
    </button>
  );
});
