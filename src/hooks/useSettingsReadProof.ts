import { useNostr } from "@nostrify/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { selfStateRelays } from "@/contexts/AppContext";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useEventStore } from "@/hooks/useEventStore";
import { useSettingsKeys } from "@/hooks/useSettingsKeys";
import {
  markSettingsReadComplete,
  settingsReadComplete,
  useSettingsReadComplete,
} from "@/lib/settingsReadAuthority";
import { proveSettingsRead } from "@/lib/settingsReadProof";

/** Delays between attempts; the first leaves a fresh login's own reads room to land. */
const RETRY_MS = [10_000, 60_000, 5 * 60_000, 15 * 60_000];
const ATTEMPT_TIMEOUT_MS = 30_000;

/**
 * Prove what this account's settings documents are on every account relay
 * (`proveSettingsRead`), so one it never had can be published from this device.
 * Until then a document is published only once its own copy has been applied
 * (`useConfigDocSync`, `ReadStateProvider`). Once per account: logout's purge
 * clears the proof.
 */
export function useSettingsReadProof(): void {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const eventStore = useEventStore();
  const queryClient = useQueryClient();
  const complete = useSettingsReadComplete(user?.pubkey);
  const automaticSettingsSync = config.automaticSettingsSync !== false;
  const configRef = useRef(config);
  configRef.current = config;
  const { keys } = useSettingsKeys();
  const keyringRef = useRef(keys.keyring);
  keyringRef.current = keys.keyring;
  // A root opened later is read under at once, not at the next retry.
  const keyringId = keys.keyring?.id;

  const pubkey = user?.pubkey;
  useEffect(() => {
    if (!pubkey || complete || !automaticSettingsSync) return;
    let cancelled = false;
    let running = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      if (cancelled) return;
      clearTimeout(timer);
      timer = setTimeout(run, RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)]);
    };

    async function run() {
      if (cancelled || running || settingsReadComplete(pubkey)) return;
      // `online` re-runs it; no point burning an attempt.
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      running = true;
      try {
        const verdict = await proveSettingsRead(
          nostr,
          await eventStore,
          pubkey!,
          selfStateRelays(configRef.current, pubkey),
          keyringRef.current,
          AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
        );
        if (cancelled) return;
        if (verdict === "complete") {
          // What the read stored is applied before the proof can let a publish replace it.
          await queryClient.refetchQueries({ queryKey: ["settings-doc"] });
          if (!cancelled) markSettingsReadComplete(pubkey);
          return;
        }
      } catch {
        // An unanswered read is "unknown": retry below.
      } finally {
        running = false;
      }
      schedule();
    }

    const onOnline = () => void run();
    window.addEventListener("online", onOnline);
    schedule();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [nostr, pubkey, complete, automaticSettingsSync, eventStore, queryClient, keyringId]);
}
