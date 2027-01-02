import { useQueryClient } from "@tanstack/react-query";
import { TimeAgo } from "@/components/TimeAgo";
import { Check, ChevronDown, UserPlus, X } from "lucide-react";
import { useState } from "react";

import { DisplayName } from "@/components/DisplayName";
import { ProfilePreviewCard } from "@/components/chat/ProfilePreviewCard";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/UserAvatar";
import { useGroupModeration } from "@/hooks/useGroupModeration";
import { toast } from "@/hooks/useToast";
import { FormattedMessage, t, useIntl } from "@/i18n";
import { relayRejectionMessage } from "@/lib/nip29";
import { cn } from "@/lib/utils";

import type { JoinRequest } from "@/lib/nip29Channels";

/** People waiting to be let into this channel, for its admins. Approving adds them (9000); declining deletes the request (9005). */
export function JoinRequestsBar({ relayUrl, groupId, requests }: {
  relayUrl: string;
  groupId: string;
  requests: readonly JoinRequest[];
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { putUser, deleteEvent } = useGroupModeration(relayUrl, groupId);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  if (requests.length === 0) return null;

  const answer = async (request: JoinRequest, approve: boolean) => {
    setBusy(request.id);
    try {
      if (approve) await putUser.mutateAsync({ pubkey: request.pubkey });
      else await deleteEvent.mutateAsync({ eventId: request.id });
      queryClient.setQueriesData<JoinRequest[]>(
        { queryKey: ["nip29", "join-requests", relayUrl] },
        (old) => old?.filter((r) => r.id !== request.id),
      );
      void queryClient.invalidateQueries({ queryKey: ["nip29", "membership-log", relayUrl, groupId] });
    } catch (e) {
      toast({
        title: approve
          ? t({ id: "joinRequests.approveFailed", defaultMessage: "Couldn't let them in" })
          : t({ id: "joinRequests.declineFailed", defaultMessage: "Couldn't decline the request" }),
        description: relayRejectionMessage(e),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-gutter mt-stack shrink-0 clip-corner-lg bg-chrome">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-4 py-2.5 touch:py-3 text-left text-sm hover:bg-foreground/5"
      >
        <UserPlus className="size-4 shrink-0 text-primary" />
        <span className="min-w-0 flex-1 truncate">
          <FormattedMessage
            id="joinRequests.waiting"
            defaultMessage="{count, plural, one {# person wants to join} other {# people want to join}}"
            values={{ count: requests.length }}
          />
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ul className="max-h-60 overflow-y-auto px-2 pb-2">
          {requests.map((request) => (
            <li key={request.id} className="flex items-center gap-3 rounded-md px-2 py-1.5">
              <ProfilePreviewCard pubkey={request.pubkey}>
                <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left">
                  <UserAvatar pubkey={request.pubkey} className="size-8 shrink-0" fallbackClassName="text-xs" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">
                      <DisplayName pubkey={request.pubkey} />
                      <span className="font-normal text-xs text-muted-foreground"> · <TimeAgo timestamp={request.createdAt} /></span>
                    </span>
                    {request.reason && (
                      <span className="line-clamp-2 break-words text-xs text-muted-foreground">{request.reason}</span>
                    )}
                  </span>
                </button>
              </ProfilePreviewCard>
              <Button
                variant="ghost"
                size="icon"
                className="size-8 touch:size-11 shrink-0 text-muted-foreground"
                disabled={busy !== null}
                aria-label={intl.formatMessage({ id: "joinRequests.decline", defaultMessage: "Decline" })}
                onClick={() => void answer(request, false)}
              >
                <X className="size-4" />
              </Button>
              <Button
                size="sm"
                className="h-8 touch:h-11 shrink-0 gap-1.5"
                disabled={busy !== null}
                onClick={() => void answer(request, true)}
              >
                <Check className="size-4" />
                <FormattedMessage id="joinRequests.approve" defaultMessage="Let in" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
