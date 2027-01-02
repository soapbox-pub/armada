import { KeyRound, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useStuckDm17Wraps } from "@/hooks/useDm17";
import { useToast } from "@/hooks/useToast";
import { FormattedMessage, t } from "@/i18n";
import { common } from "@/i18n/common";
import { cn } from "@/lib/utils";

/**
 * Messages that arrived but that the signer gave no plaintext for (gone offline, a prompt
 * declined). Their conversation is inside the encryption, so the list says how many.
 */
export function DmStuckDecryptNotice({ className }: { className?: string }) {
  const { count, retrying, retry } = useStuckDm17Wraps();
  const { toast } = useToast();

  if (count === 0) return null;

  const onRetry = () => {
    void retry().then((left) => {
      if (left === 0) return;
      toast({
        title: t({ id: "dmStuckDecryptNotice.stillStuck", defaultMessage: "Your signer still didn't decrypt them" }),
        description: t({
          id: "dmStuckDecryptNotice.stillStuckDetail",
          defaultMessage: "Check that your signer is open and connected, then try again.",
        }),
      });
    });
  };

  return (
    <div
      role="status"
      className={cn(
        "clip-hairline-lg [--fill:var(--muted)/0.4] [--fill-hover:var(--muted)/0.4] px-4 py-3 text-sm",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <KeyRound className="size-4 mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="font-medium">
            <FormattedMessage
              id="dmStuckDecryptNotice.title"
              defaultMessage="{count, plural, one {# message needs decrypting} other {# messages need decrypting}}"
              values={{ count }}
            />
          </p>
          <p className="text-muted-foreground">
            <FormattedMessage
              id="dmStuckDecryptNotice.body"
              defaultMessage="Your signer didn't answer when asked to decrypt {count, plural, one {it} other {them}}. Reconnect it, then try again."
              values={{ count }}
            />
          </p>
          <Button
            size="sm"
            variant="secondary"
            className="clip-corner-lg touch:h-11"
            disabled={retrying}
            onClick={onRetry}
          >
            {retrying ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FormattedMessage {...common.tryAgain} />}
          </Button>
        </div>
      </div>
    </div>
  );
}
