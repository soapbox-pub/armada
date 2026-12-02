import { UserAvatar } from "@/components/UserAvatar";
import { useAuthor } from "@/hooks/useAuthor";
import { useMutedPubkeys } from "@/hooks/useMuteList";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { useIntl } from "@/i18n";

/** Cap the avatar stack so an unbounded typer list doesn't resolve unbounded profiles. */
const MAX_AVATARS = 3;

function TypingAvatar({ pubkey }: { pubkey: string }) {
  const author = useAuthor(pubkey);
  const metadata = author.data?.metadata;
  const name = useScopedDisplayName(pubkey, metadata);
  return (
    <span className="flex shrink-0" title={name}>
      <UserAvatar
        pubkey={pubkey}
        metadata={metadata}
        imeta={author.data?.imeta?.picture}
        name={name}
        className="size-5 ring-2 ring-background"
        fallbackClassName="bg-primary/25 text-monogram font-semibold"
        frame={false}
      />
    </span>
  );
}

/** Signal-style typing indicator: avatar stack (capped, then "+N") beside pulsing dots. */
export function TypingIndicator({ pubkeys: allPubkeys }: { pubkeys: string[] }) {
  // Filtered here, the one component all three typing producers render through.
  const intl = useIntl();
  const { mutedPubkeys } = useMutedPubkeys();
  const pubkeys = mutedPubkeys.size === 0
    ? allPubkeys
    : allPubkeys.filter((pk) => !mutedPubkeys.has(pk));
  if (pubkeys.length === 0) return null;
  const shown = pubkeys.slice(0, MAX_AVATARS);
  const overflow = pubkeys.length - shown.length;
  return (
    // On the composer's grid: the avatars in its "+" column, the dots on the draft's text line.
    <div className="mx-gutter flex items-center gap-2 touch:gap-1.5 px-2 touch:px-1 pb-1" role="status" aria-label={intl.formatMessage({ id: "typingIndicator.someoneTyping", defaultMessage: "Someone is typing" })}>
      <div className="flex w-8 touch:w-11 shrink-0 justify-center -space-x-1.5">
        {shown.map((pk) => (
          <TypingAvatar key={pk} pubkey={pk} />
        ))}
        {overflow > 0 && (
          <div className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-monogram font-semibold text-muted-foreground ring-2 ring-background">
            +{overflow}
          </div>
        )}
      </div>
      <div className="ml-3 flex items-center gap-1 rounded-full bg-muted px-2.5 py-2">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="size-1.5 rounded-full bg-muted-foreground animate-typing-dot"
            style={{ animationDelay: `${i * 160}ms` }}
          />
        ))}
      </div>
    </div>
  );
}
