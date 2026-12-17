import { Inbox, X } from "lucide-react";
import { Children, type ReactNode } from "react";

import { DisplayName } from "@/components/DisplayName";
import { Button } from "@/components/ui/button";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { FormattedMessage, useIntl } from "@/i18n";

const NO_INBOX_NAMES_SHOWN = 5;

/** Who {@link DmNoInboxNotice}'s count is about, so the sender knows whom to follow up with. */
function NoInboxNames({ peers }: { peers: string[] }) {
  const intl = useIntl();
  const head = peers.length > NO_INBOX_NAMES_SHOWN + 1 ? peers.slice(0, NO_INBOX_NAMES_SHOWN) : peers;
  const items: ReactNode[] = head.map((pk) => <DisplayName key={pk} pubkey={pk} ultra={false} />);
  const rest = peers.length - head.length;
  if (rest > 0) {
    items.push(intl.formatMessage(
      { id: "dmsPage.noInbox.others", defaultMessage: "{count, plural, one {# other} other {# others}}" },
      { count: rest },
    ));
  }
  return <>{Children.toArray(intl.formatList(items, { type: "conjunction" }))}</>;
}

/**
 * Above the composer when the lookup confirmed a recipient has no NIP-17 inbox list and they
 * haven't answered one of our messages. Not a failed delivery, so never on the message rows.
 * Only informs: sending is never held back. Dismissing it is for good, for the people it named.
 * Not shown while the chat sends kind 4 (pinned to legacy encryption).
 */
export function DmNoInboxNotice({ selfPubkey, peers, name, group }: {
  selfPubkey: string;
  peers: string[];
  name: string;
  group: boolean;
}) {
  const intl = useIntl();
  const [dismissed, setDismissed] = useLocalStorage<string[]>(`armada:dm-no-inbox-dismissed-peers:${selfPubkey}`, []);
  const shown = peers.filter((pk) => !dismissed.includes(pk));
  if (shown.length === 0) return null;
  return (
    <div
      className="mx-gutter mb-2 flex items-center gap-2 pl-3 text-xs text-muted-foreground"
      role="status"
    >
      <Inbox className="size-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 break-words">
        {group ? (
          <>
            <FormattedMessage
              id="dmsPage.noInbox.group"
              defaultMessage="No messaging inbox found for {count, plural, one {# member} other {# members}}, so your messages go to their other relays and yours. They may not see them."
              values={{ count: shown.length }}
            />
            <span className="block font-medium text-foreground">
              <NoInboxNames peers={shown} />
            </span>
          </>
        ) : (
          <FormattedMessage
            id="dmsPage.noInbox.single"
            defaultMessage="No messaging inbox found for {name}, so your messages go to their other relays and yours. They may not see them."
            values={{
              name: (
                <span className="font-medium text-foreground">
                  <DisplayName pubkey={shown[0]} name={name} />
                </span>
              ),
            }}
          />
        )}
      </p>
      <Button
        variant="ghost"
        size="icon"
        aria-label={intl.formatMessage({ id: "dmsPage.noInbox.dismiss", defaultMessage: "Dismiss" })}
        className="size-7 touch:size-11 shrink-0 text-muted-foreground"
        onClick={() => setDismissed((prev) => [...new Set([...prev, ...shown])])}
      >
        <X className="size-4" />
      </Button>
    </div>
  );
}
