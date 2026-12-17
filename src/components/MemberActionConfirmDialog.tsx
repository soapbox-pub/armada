import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { common, FormattedMessage } from "@/i18n";
import { cn } from "@/lib/utils";

import type { MemberActionConfirm } from "@/contexts/MemberActionsContext";

/** Asks before a member action runs, listing what it changes and who can undo it. */
export function MemberActionConfirmDialog({
  confirm,
  destructive,
  onConfirm,
  onCancel,
}: {
  confirm: MemberActionConfirm;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent className="gap-0">
        <div className="mb-4 flex flex-col items-center gap-2 text-center">
          <div
            className={cn(
              "flex size-12 items-center justify-center clip-corner-lg",
              destructive ? "bg-destructive/15 text-destructive" : "bg-primary/15 text-primary",
            )}
          >
            <confirm.icon className="size-6" />
          </div>
          <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <ul className="mt-1 space-y-1.5 text-left">
              {confirm.consequences.map((line) => (
                <li key={line} className="flex gap-2">
                  <span aria-hidden className="mt-2 size-1 shrink-0 bg-muted-foreground/60" />
                  {line}
                </li>
              ))}
            </ul>
          </AlertDialogDescription>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel><FormattedMessage {...common.cancel} /></AlertDialogCancel>
          <AlertDialogAction
            className={cn(destructive && "bg-destructive text-destructive-foreground hover:bg-destructive/90")}
            onClick={onConfirm}
          >
            {confirm.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
