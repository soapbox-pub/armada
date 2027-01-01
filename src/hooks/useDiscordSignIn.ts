import { useCallback, useEffect, useRef, useState } from "react";

import { connectDiscord } from "@/lib/bridgeApi";

/**
 * {@link connectDiscord} for a screen that shows its `code` while it waits and lets it be
 * cancelled, as leaving the screen does. {@link isSignInCancelled} tells that from a failure.
 */
export function useDiscordSignIn(): { code: string | null; signIn: () => Promise<void>; cancel: () => void } {
  const [code, setCode] = useState<string | null>(null);
  const waiting = useRef<AbortController | null>(null);
  const cancel = useCallback(() => waiting.current?.abort(), []);
  useEffect(() => cancel, [cancel]);

  const signIn = useCallback(async () => {
    const controller = new AbortController();
    waiting.current = controller;
    try {
      await connectDiscord({ signal: controller.signal, onCode: setCode });
    } finally {
      setCode(null);
    }
  }, []);

  return { code, signIn, cancel };
}

/** Whether `signIn` was cancelled here, so there is nothing to tell the one who did it. */
export const isSignInCancelled = (error: unknown): boolean => error instanceof DOMException && error.name === "AbortError";
