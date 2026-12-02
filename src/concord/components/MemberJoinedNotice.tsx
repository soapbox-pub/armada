import { UserPlus } from "lucide-react";
import { memo } from "react";

import { DisplayName } from "@/components/DisplayName";
import { useOpenProfile } from "@/hooks/useOpenProfile";
import { FormattedMessage } from "@/i18n";
import { tryNpubEncode } from "@/lib/safeNip19";

/** Names shown before the rest are counted. */
const NAMED = 3;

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

/** "Ana joined the community", read off the Guestbook; a folded run names the first few. */
export const MemberJoinedNotice = memo(function MemberJoinedNotice({ members }: { members: readonly string[] }) {
  const [a, b, c] = members.slice(0, NAMED).map((pk) => <Name key={pk} pubkey={pk} />);
  const others = members.length - NAMED;
  return (
    <div className="flex items-center justify-center gap-1.5 px-4 py-1.5 select-none" role="status">
      <UserPlus className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
      <span className="text-2xs text-muted-foreground/80 text-center">
        {members.length === 1 ? (
          <FormattedMessage id="memberJoined.one" defaultMessage="{a} joined the community" values={{ a }} />
        ) : members.length === 2 ? (
          <FormattedMessage id="memberJoined.two" defaultMessage="{a} and {b} joined the community" values={{ a, b }} />
        ) : members.length === 3 ? (
          <FormattedMessage id="memberJoined.three" defaultMessage="{a}, {b} and {c} joined the community" values={{ a, b, c }} />
        ) : (
          <FormattedMessage
            id="memberJoined.many"
            defaultMessage="{a}, {b}, {c} and {others, plural, one {# other} other {# others}} joined the community"
            values={{ a, b, c, others }}
          />
        )}
      </span>
    </div>
  );
});
