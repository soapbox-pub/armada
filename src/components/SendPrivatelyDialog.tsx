import { Check, Loader2, Lock } from "lucide-react";
import { useMemo, useState } from "react";

import { DisplayName } from "@/components/DisplayName";
import { UserAvatar } from "@/components/UserAvatar";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { ChromeDialogContent, ChromeDialogHeader, Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useAuthor } from "@/hooks/useAuthor";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDm17Conversations } from "@/hooks/useDm17";
import { usePinnedDms } from "@/hooks/usePinnedDms";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { useSendPrivateItem } from "@/hooks/useSendPrivateItem";
import { toast } from "@/hooks/useToast";
import { FormattedMessage, t, useIntl } from "@/i18n";
import { privateItemFits, recipientFromInput } from "@/lib/privateItem";
import { cn } from "@/lib/utils";

import type { NostrRumor } from "@/lib/nostrRumor";

interface SendPrivatelyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The theme (36767) or sticker pack (30030) to send. */
  item: NostrRumor;
  /** What is being sent, for the heading. */
  noun: "theme" | "emojiPack";
  /** After every recipient got it. */
  onSent?: () => void;
}

/**
 * Pick people and send them a theme or sticker pack as an encrypted direct
 * message (`useSendPrivateItem`), instead of publishing it.
 */
export function SendPrivatelyDialog({ open, onOpenChange, item, noun, onSent }: SendPrivatelyDialogProps) {
  const intl = useIntl();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ChromeDialogContent
        title={intl.formatMessage(
          { id: "sendPrivatelyDialog.title", defaultMessage: "{noun, select, theme {Send theme privately} other {Send sticker pack privately}}" },
          { noun },
        )}
      >
        {open && <SendPrivatelyForm item={item} noun={noun} onDone={() => { onOpenChange(false); onSent?.(); }} />}
      </ChromeDialogContent>
    </Dialog>
  );
}

function SendPrivatelyForm({ item, noun, onDone }: { item: NostrRumor; noun: "theme" | "emojiPack"; onDone: () => void }) {
  const intl = useIntl();
  const { user } = useCurrentUser();
  const { conversations } = useDm17Conversations({ interactive: true });
  const { pinned } = usePinnedDms();
  const send = useSendPrivateItem();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const fits = useMemo(() => privateItemFits(item), [item]);

  // Pinned first, then newest-first, as the share picker orders them.
  const peers = useMemo(() => {
    const pinnedSet = new Set(pinned);
    const byRecency = conversations.filter((c) => c.peers.length === 1).map((c) => c.peers[0]);
    const ordered = [...byRecency.filter((p) => pinnedSet.has(p)), ...byRecency.filter((p) => !pinnedSet.has(p))];
    // Picked by typed key: kept listed so it can be unticked.
    for (const p of selected) if (!ordered.includes(p)) ordered.unshift(p);
    return ordered.filter((p) => p !== user?.pubkey);
  }, [conversations, pinned, selected, user?.pubkey]);

  const typed = recipientFromInput(search);
  const typedIsNew = !!typed && typed !== user?.pubkey && !peers.includes(typed);

  const toggle = (pubkey: string) => {
    setSelected((prev) => (prev.includes(pubkey) ? prev.filter((p) => p !== pubkey) : [...prev, pubkey]));
  };

  const submit = async () => {
    if (selected.length === 0 || sending) return;
    setSending(true);
    try {
      const failed = await send(item, selected, note);
      if (failed.length === 0) {
        toast({
          title: t(
            { id: "sendPrivatelyDialog.sent", defaultMessage: "Sent privately to {count, plural, one {# person} other {# people}}" },
            { count: selected.length },
          ),
        });
        onDone();
      } else {
        // Keep only the ones that failed ticked, so a retry doesn't send twice.
        setSelected(failed);
        toast({
          title: t(
            { id: "sendPrivatelyDialog.someFailed", defaultMessage: "Couldn't send to {count, plural, one {# person} other {# people}}" },
            { count: failed.length },
          ),
          description: t({ id: "sendPrivatelyDialog.retryHint", defaultMessage: "Check your connection and try again." }),
          variant: "destructive",
        });
      }
    } catch (e) {
      toast({
        title: t({ id: "sendPrivatelyDialog.failed", defaultMessage: "Couldn't send" }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <ChromeDialogHeader
        icon={Lock}
        title={<FormattedMessage id="sendPrivatelyDialog.heading" defaultMessage="send privately" />}
        description={
          <FormattedMessage
            id="sendPrivatelyDialog.description"
            defaultMessage="{noun, select, theme {The theme is sent in an encrypted direct message, not published. Only the people you pick can see it.} other {The sticker pack is sent in an encrypted direct message. Only the people you pick will see you sent it.}}"
            values={{ noun }}
          />
        }
      />

      <Command className="bg-background/40 clip-corner-lg">
        <CommandInput
          value={search}
          onValueChange={setSearch}
          placeholder={intl.formatMessage({ id: "sendPrivatelyDialog.searchPlaceholder", defaultMessage: "Search people, or paste an npub…" })}
        />
        <CommandList className="max-h-60">
          <CommandEmpty>
            <FormattedMessage id="sendPrivatelyDialog.empty" defaultMessage="No one found. Paste their npub to send to someone new." />
          </CommandEmpty>
          {typedIsNew && typed && (
            <CommandGroup>
              <Recipient pubkey={typed} value={search} checked={false} onToggle={() => { toggle(typed); setSearch(""); }} />
            </CommandGroup>
          )}
          {peers.length > 0 && (
            <CommandGroup heading={intl.formatMessage({ id: "sendPrivatelyDialog.directMessages", defaultMessage: "Direct messages" })}>
              {peers.map((peer) => (
                <Recipient key={peer} pubkey={peer} checked={selected.includes(peer)} onToggle={() => toggle(peer)} />
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>

      <Textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={2}
        maxLength={1000}
        placeholder={intl.formatMessage({ id: "sendPrivatelyDialog.notePlaceholder", defaultMessage: "Add a message (optional)" })}
      />

      {!fits && (
        <p className="text-center text-xs text-destructive">
          <FormattedMessage id="sendPrivatelyDialog.tooLarge" defaultMessage="This is too large to send privately." />
        </p>
      )}

      <Button className="w-full clip-corner-lg" onClick={() => void submit()} disabled={!fits || sending || selected.length === 0}>
        {sending ? <Loader2 className="size-4 animate-spin" /> : <Lock className="size-4" />}
        {selected.length === 0 ? (
          <FormattedMessage id="sendPrivatelyDialog.pickSomeone" defaultMessage="Pick who to send it to" />
        ) : (
          <FormattedMessage
            id="sendPrivatelyDialog.send"
            defaultMessage="Send to {count, plural, one {# person} other {# people}}"
            values={{ count: selected.length }}
          />
        )}
      </Button>
    </div>
  );
}

function Recipient({ pubkey, value, checked, onToggle }: { pubkey: string; value?: string; checked: boolean; onToggle: () => void }) {
  const author = useAuthor(pubkey);
  const name = useScopedDisplayName(pubkey, author.data?.metadata);
  return (
    <CommandItem
      value={value ?? `${name} ${pubkey}`}
      onSelect={onToggle}
      aria-checked={checked}
      role="option"
      className="touch:py-3"
    >
      <UserAvatar pubkey={pubkey} metadata={author.data?.metadata} imeta={author.data?.imeta?.picture} name={name} className="mr-2 size-7 shrink-0" fallbackClassName="text-xs" />
      <span className="flex-1 truncate">
        <DisplayName pubkey={pubkey} name={name} />
      </span>
      <span
        className={cn(
          "ml-2 flex size-4 shrink-0 items-center justify-center rounded-sm border",
          checked ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50",
        )}
        aria-hidden
      >
        {checked && <Check className="size-3" />}
      </span>
    </CommandItem>
  );
}
