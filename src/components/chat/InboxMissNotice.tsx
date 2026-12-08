import { AlertTriangle } from "lucide-react";

import { DisplayName } from "@/components/DisplayName";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { common, FormattedMessage } from "@/i18n";

import type { InboxMiss, RecipientMiss } from "@/lib/nip17/inboxDelivery";

function hostOf(url: string): string {
  return url.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");
}

function RecipientDetail({ miss, named }: { miss: RecipientMiss; named: boolean }) {
  return (
    <div className="space-y-1.5">
      {named && (
        <p className="font-semibold">
          <DisplayName pubkey={miss.pubkey} ultra={false} />
        </p>
      )}
      {miss.cause === "no-inbox" ? (
        <p>
          <FormattedMessage id="inboxMissNotice.noInbox" defaultMessage="No messaging inbox found." />
        </p>
      ) : (
        <ul className="space-y-1.5">
          {miss.refusals.map(({ url, reason }) => (
            <li key={url} className="min-w-0">
              <span className="block font-mono break-all">{hostOf(url)}</span>
              <span className="block text-muted-foreground break-words">
                {reason ?? <FormattedMessage id="inboxMissNotice.noAnswer" defaultMessage="No answer" />}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Under a sent NIP-17 message that some recipient's inbox (their kind-10050 relays) has no
 * copy of: it is on the sender's relays, which their app doesn't read.
 */
export function InboxMissNotice({ miss, onRetry }: { miss: InboxMiss; onRetry?: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 touch:gap-x-4 mt-1 text-2xs text-warning">
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
      <span>
        {miss.group ? (
          <FormattedMessage
            id="inboxMissNotice.group"
            defaultMessage="Didn't reach {count, plural, one {# member's messaging inbox} other {# members' messaging inboxes}}."
            values={{ count: miss.recipients.length }}
          />
        ) : (
          <FormattedMessage id="inboxMissNotice.single" defaultMessage="Didn't reach their messaging inbox." />
        )}
      </span>
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" className="font-semibold underline hover:no-underline touch:py-2">
            <FormattedMessage id="inboxMissNotice.details" defaultMessage="Details" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 space-y-3 text-xs">
          <p className="text-muted-foreground">
            <FormattedMessage
              id="inboxMissNotice.explainer"
              defaultMessage="It's saved on your relays, but apps look for messages only on the relays in the recipient's messaging inbox."
            />
          </p>
          {miss.recipients.map((recipient) => (
            <RecipientDetail key={recipient.pubkey} miss={recipient} named={miss.group} />
          ))}
        </PopoverContent>
      </Popover>
      {miss.retrying ? (
        <span className="text-muted-foreground">
          <FormattedMessage id="inboxMissNotice.retrying" defaultMessage="Retrying…" />
        </span>
      ) : (
        onRetry && (
          <button type="button" className="font-semibold underline hover:no-underline touch:py-2" onClick={onRetry}>
            <FormattedMessage {...common.retry} />
          </button>
        )
      )}
    </div>
  );
}
