import { Crown, LogOut, UserMinus, UserPlus } from "lucide-react";
import { memo } from "react";

import { DisplayName } from "@/components/DisplayName";
import { useOpenProfile } from "@/hooks/useOpenProfile";
import { FormattedMessage } from "@/i18n";
import { tryNpubEncode } from "@/lib/safeNip19";

import type { MembershipTimelineEntry } from "@/components/chat/channelTimeline";

const ICONS = { joined: UserPlus, left: LogOut, removed: UserMinus, role: Crown } as const;

function Name({ pubkey }: { pubkey: string }) {
  const openProfile = useOpenProfile();
  return (
    <button
      type="button"
      className="font-medium text-foreground/80 hover:underline focus-visible:underline outline-none"
      onClick={() => openProfile(tryNpubEncode(pubkey) ?? pubkey)}
    >
      <DisplayName pubkey={pubkey} ultra={false} />
    </button>
  );
}

/** "Ana joined", from a NIP-29 group's membership events; a folded run names two and counts the rest. */
export const MembershipNotice = memo(function MembershipNotice({ entry }: { entry: MembershipTimelineEntry }) {
  const Icon = ICONS[entry.action];
  const [first, second] = entry.members;
  const values = {
    count: entry.members.length,
    others: entry.members.length - 2,
    a: <Name pubkey={first} />,
    b: second ? <Name pubkey={second} /> : null,
    role: entry.role ?? "",
  };
  return (
    <div className="flex items-center justify-center gap-1.5 px-4 py-1.5 select-none" role="status">
      <Icon className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
      <span className="text-2xs text-muted-foreground/80 text-center">
        {entry.action === "joined" ? (
          <FormattedMessage
            id="membershipNotice.joined"
            defaultMessage="{count, plural, =1 {{a} joined} =2 {{a} and {b} joined} other {{a}, {b} and {others, plural, one {# other} other {# others}} joined}}"
            values={values}
          />
        ) : entry.action === "left" ? (
          <FormattedMessage
            id="membershipNotice.left"
            defaultMessage="{count, plural, =1 {{a} left} =2 {{a} and {b} left} other {{a}, {b} and {others, plural, one {# other} other {# others}} left}}"
            values={values}
          />
        ) : entry.action === "removed" ? (
          <FormattedMessage
            id="membershipNotice.removed"
            defaultMessage="{count, plural, =1 {{a} was removed} =2 {{a} and {b} were removed} other {{a}, {b} and {others, plural, one {# other} other {# others}} were removed}}"
            values={values}
          />
        ) : (
          <FormattedMessage id="membershipNotice.role" defaultMessage="{a} is now {role}" values={values} />
        )}
      </span>
    </div>
  );
});
