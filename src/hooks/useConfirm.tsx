import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button-variants";
import { common, FormattedMessage } from "@/i18n";

export interface ConfirmOptions {
  /** Shown as the heading; without one the heading is screen-reader only. */
  title?: ReactNode;
  /** The affirmative button's label (default "Continue"). */
  confirmLabel?: ReactNode;
  destructive?: boolean;
}

interface Asking extends ConfirmOptions {
  message: string;
  resolve: (ok: boolean) => void;
}

/**
 * An in-app stand-in for `window.confirm`, which a host may suppress (it then
 * answers "no" without asking). Render `dialog` once; `confirm` is stable.
 */
export function useConfirm(): { confirm: (message: string, options?: ConfirmOptions) => Promise<boolean>; dialog: ReactNode } {
  const [asking, setAsking] = useState<Asking | null>(null);
  const askingRef = useRef<Asking | null>(null);

  const settle = useCallback((ok: boolean) => {
    const current = askingRef.current;
    askingRef.current = null;
    setAsking(null);
    current?.resolve(ok);
  }, []);

  const confirm = useCallback(
    (message: string, options?: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        askingRef.current?.resolve(false);
        const next = { ...options, message, resolve };
        askingRef.current = next;
        setAsking(next);
      }),
    [],
  );

  // An unmount mid-question answers no rather than leaving the caller hanging.
  useEffect(() => () => askingRef.current?.resolve(false), []);

  const dialog = (
    <AlertDialog open={asking !== null} onOpenChange={(open) => !open && settle(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className={asking?.title ? undefined : "sr-only"}>
            {asking?.title ?? <FormattedMessage {...common.confirm} />}
          </AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-line">{asking?.message}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => settle(false)}>
            <FormattedMessage {...common.cancel} />
          </AlertDialogCancel>
          <AlertDialogAction
            className={asking?.destructive ? buttonVariants({ variant: "destructive" }) : undefined}
            onClick={() => settle(true)}
          >
            {asking?.confirmLabel ?? <FormattedMessage {...common.continue} />}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { confirm, dialog };
}
