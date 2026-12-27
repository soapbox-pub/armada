import { useNostr } from "@nostrify/react";
import { Phone, PhoneOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { DmAvatar } from "@/components/DmAvatar";
import { DisplayName } from "@/components/DisplayName";
import { Button } from "@/components/ui/button";
import { ChromeDialogContent, Dialog } from "@/components/ui/dialog";
import { useAppContext } from "@/hooks/useAppContext";
import { useAuthor } from "@/hooks/useAuthor";
import { useCall } from "@/hooks/useCall";
import { useVoiceActivityField } from "@/hooks/useVoiceActivity";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDmRelayList } from "@/hooks/useDmRelayList";
import { useKnownDmPeers } from "@/hooks/useKnownDmPeers";
import { useToast } from "@/hooks/useToast";
import { effectiveDmRelays } from "@/contexts/AppContext";
import { DmCallContext, type DmCallState } from "@/contexts/DmCallContext";
import { inviteDeliveryRelays, recipientInboxRelays } from "@/concord/lib/inviteRelays";
import { ownAvServers } from "@/concord/hooks/useVoice";
import { canonicalOrigin, probeAvBroker } from "@/concord/lib/voice";
import { registerBeforeAccountExit } from "@/lib/beforeAccountExit";
import { signerNeedsApproval } from "@/lib/bulkDecryptGate";
import {
  consumeNativeCallAnswer,
  dismissNativeCallRing,
  peekNativeCallRing,
  setNativeCallPeer,
  type NativeCallAnswer,
} from "@/lib/nativeNotifications";
import {
  startIncomingRing,
  startRingback,
  stopIncomingRing,
  stopRingback,
} from "@/lib/callSounds";
import {
  DM_CALL_COLLISION_FALLBACK_MS,
  DM_CALL_RING_MS,
  deliverDmCallRumors,
  dmCallCollisionWinner,
  dmCallKeys,
  dmCallTags,
  isDmOfferFresh,
  mintDmCall,
  subscribeDmCallSignals,
  type DmCallPhase,
  type DmCallSignal,
} from "@/lib/dmCall";
import { getDisplayName } from "@/lib/getDisplayName";
import type { VideoCodec } from "@/concord/lib/irohVideo";
import { dmP2pAvailable, DmP2pCall } from "@/lib/irohVoice/dmCall";
import { decodesOf, nodeAddrOf, VECTOR_OFFER_TTL_SECS, vectorCallId, vectorCallTags, type VectorCallPhase } from "@/lib/vectorCall";
import { getDmCallTransport } from "@/lib/voiceDevices";
import { FormattedMessage, t, useIntl } from "@/i18n";
import {
  buildDmRumor,
  KIND_DM_CALL,
  KIND_DM_WRAP_EPHEMERAL,
  KIND_DM_PEER_SIGNAL,
  sealDmRumor,
  wrapDmSeal,
  wrapDmSealEphemeral,
  type Dm17Signer,
} from "@/lib/nip17/protocol";
import { openDmEphemeral } from "@/lib/nip17/ephemeralInbox";
import { hasNativeNotificationService, RESCUE_RELAYS } from "@/lib/platform";

import type { DmVoiceContext } from "@/contexts/CallContext";
import type { NostrEvent } from "@nostrify/nostrify";
import { clockNowMs, nowSecs } from "@/lib/relayClock";

/** Minimum gap between two receipts to one peer, so a burst of offers can't farm signatures. */
const RECEIPT_PEER_INTERVAL_MS = 3_000;
const RECEIPT_MEMORY = 256;
/** How often a live DM call re-reports its peer to the Android service. */
const CALL_PEER_HEARTBEAT_MS = 20_000;
/** sessionStorage key for the call ids this tab minted (room names, not secrets). */
const OWN_CALL_IDS_KEY = "armada:dm-call-own-ids";
const OWN_CALL_IDS_MEMORY = 32;

function readOwnCallIds(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(OWN_CALL_IDS_KEY) ?? "[]");
    return new Set(
      Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}

function rememberOwnCallId(ids: Set<string>, callId: string): void {
  ids.add(callId);
  while (ids.size > OWN_CALL_IDS_MEMORY) ids.delete(ids.values().next().value!);
  try {
    sessionStorage.setItem(OWN_CALL_IDS_KEY, JSON.stringify([...ids]));
  } catch {
    // Storage unavailable: only a reload forgets.
  }
}

/**
 * DM call signaling (wire scheme in `src/lib/dmCall.ts`).
 *
 * - Incoming offers ring only for KNOWN DM peers (`useKnownDmPeers`, muted
 *   excluded): the author controls name/avatar, so strangers must not be able
 *   to ring the phone. Their offers are dropped silently.
 * - Receipts ("ringing"/"busy") are auto-signed, so only nsec logins send them
 *   (never NIP-07/NIP-46, which may prompt), deduped per call id and rate-limited per peer.
 * - Busy is sent only from a DM call; a voice channel isn't busy, since "busy"
 *   would end the ring on all our other devices.
 * - Collisions (both dialing) settle via `dmCallCollisionWinner`: the loser
 *   joins the winner's room; the winner falls back to the loser's call if no
 *   answer/ringing arrives within {@link DM_CALL_COLLISION_FALLBACK_MS}.
 * - "end" is both cancel and hangup, so a 1:1 call ends when either leaves.
 *
 * - Unless the device chose voice servers only, a call is offered twice: ours with an iroh
 *   address, and Vector's. Whoever answers picks the transport: the voice server where both
 *   reach it, iroh with Vector or without a server. A peer-to-peer connection that fails
 *   between two Armadas goes on over LiveKit. On peer to peer only, there is just Vector's
 *   offer, and one that names no iroh address is a missed call.
 *
 * Must be mounted inside CallProvider and the router (Android's ring deep-links
 * `/dm/<peer>?call=<id>`; the URL names a call and authorizes nothing).
 */
export function DmCallProvider({ children }: { children: React.ReactNode }) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { relays: publishedRelays } = useDmRelayList();
  const { knownPeers } = useKnownDmPeers();
  const { activeCall, joinDmCall, leaveCall } = useCall();
  const voiceRoomPubkeys = useVoiceActivityField("voiceRoomPubkeys");
  const { toast } = useToast();
  const location = useLocation();
  const navigate = useNavigate();

  const [incoming, setIncoming] = useState<DmCallSignal | null>(null);
  /**
   * The outgoing attempt, set when its call id is minted (BEFORE the offer is
   * out, so a crossing peer offer is recognised). `reached`: a peer device
   * reported ringing/answer. `collided`: the peer's losing offer, held for the
   * fallback. `sent`: our offer reached a relay (starts the fallback clock).
   */
  const outgoingRef = useRef<
    {
      callId: string;
      peer: string;
      answered: boolean;
      reached: boolean;
      sent: boolean;
      collided?: DmCallSignal;
      /** Offered peer to peer too, until a LiveKit answer or a failed connection settles it. */
      p2p?: DmP2pCall;
    } | null
  >(null);
  const ringTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collisionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [dialingPeer, setDialingPeer] = useState<string | null>(null);
  /** Call ids this device minted, so our offer's self copy isn't read as a sibling's. Persisted across reloads. */
  const ownCallIdsRef = useRef<Set<string> | null>(null);
  ownCallIdsRef.current ??= readOwnCallIds();
  const dismissedCallIdsRef = useRef(new Set<string>());
  const dismissedAtRef = useRef(new Map<string, number>());
  /** An offer another device of ours just placed: it owns any collision with that peer, so we don't ring. */
  const siblingDialRef = useRef<{ peer: string; callId: string; createdAtMs: number } | null>(null);
  const receiptCallIdsRef = useRef(new Set<string>());
  const receiptAtRef = useRef(new Map<string, number>());
  /** Vector calls withdrawn before their offer got here: gift wraps arrive in any order. */
  const overVectorIdsRef = useRef(new Set<string>());
  /** The one peer-to-peer call open, dialing included, so an account change can close it. */
  const p2pRef = useRef<DmP2pCall | null>(null);
  const incomingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Live refs so the lifetime signal subscription reads current state.
  const incomingRef = useRef(incoming);
  incomingRef.current = incoming;
  const activeCallRef = useRef(activeCall);
  activeCallRef.current = activeCall;
  const userRef = useRef(user);
  userRef.current = user;
  // Same known-peer set as the inbox/request split, so the ring gate agrees with
  // where the conversation lands. Android mirrors it (`dmKnownPeers`).
  const knownPeersRef = useRef<readonly string[]>([]);
  knownPeersRef.current = knownPeers;

  // `dmsDisabled` collapses this to empty, so no call-signal subscription is held.
  const myRelays = useMemo(
    () =>
      config.dmsDisabled
        ? []
        : [...new Set([...effectiveDmRelays(config), ...publishedRelays])],
    [config, publishedRelays],
  );
  const myRelaysRef = useRef(myRelays);
  myRelaysRef.current = myRelays;

  // STOCK floor (mirrors inviteRelays.ts): a user with app relays off AND no
  // kind-10050 inbox has no rendezvous, so both caller and scanner fall back to
  // the stock set. Tightly gated so private-floor users never REQ their `#p` publicly.
  const scanRelays = useMemo(() => {
    if (myRelays.length === 0) return [];
    const stockFloor = !config.useAppRelays && publishedRelays.length === 0 ? RESCUE_RELAYS : [];
    return [...new Set([...myRelays, ...stockFloor])];
  }, [myRelays, config.useAppRelays, publishedRelays]);
  const scanRelaysRef = useRef(scanRelays);
  scanRelaysRef.current = scanRelays;

  const clearIncoming = useCallback(() => {
    if (incomingTimeoutRef.current) {
      clearTimeout(incomingTimeoutRef.current);
      incomingTimeoutRef.current = null;
    }
    stopIncomingRing();
    setIncoming(null);
  }, []);

  /** Show the incoming-call overlay for a vetted offer until its ring window closes. */
  const ringIncoming = useCallback(
    (signal: DmCallSignal) => {
      // Set ahead of the render so a second delivery of the same call sees it.
      incomingRef.current = signal;
      setIncoming(signal);
      if (incomingTimeoutRef.current) clearTimeout(incomingTimeoutRef.current);
      incomingTimeoutRef.current = setTimeout(() => {
        clearIncoming();
      }, Math.max(0, signal.createdAtMs + DM_CALL_RING_MS - clockNowMs()));
    },
    [clearIncoming],
  );

  // Hidden on Android, the tray rings alone: a ring here would outlast a decline
  // or end there. On screen, this ring takes over.
  const incomingCallId = incoming?.callId;
  useEffect(() => {
    if (!incomingCallId) return;
    let ours = false;
    const sync = () => {
      if (ours) return;
      if (document.visibilityState === "visible") {
        dismissNativeCallRing(incomingCallId);
      } else if (hasNativeNotificationService()) {
        return;
      }
      ours = true;
      startIncomingRing();
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stopIncomingRing();
    };
  }, [incomingCallId]);

  /**
   * Seal + publish a call rumor in an EPHEMERAL (21059) wrap to the peer's
   * inbox (or STOCK floor) ∪ our DM relays, plus a best-effort self copy for our
   * other devices. Receipts skip the self copy; `selfOnly` skips the peer.
   * Resolves true when a relay accepted the peer's copy.
   */
  const sendSignal = useCallback(
    async (
      phase: DmCallPhase,
      peer: string,
      callId: string,
      extras?: { secretHex?: string; broker?: string; nodeAddr?: string; decodes?: VideoCodec[]; selfOnly?: boolean },
    ): Promise<boolean> => {
      const selfCopy = phase !== "ringing" && phase !== "busy";
      if (!user?.signer.nip44) return false;
      const signer = user.signer as unknown as Dm17Signer;
      const rumor = buildDmRumor({
        kind: KIND_DM_CALL,
        content: phase,
        tags: dmCallTags(peer, callId, extras),
        pubkey: user.pubkey,
      });
      let delivered = true;
      if (!extras?.selfOnly) {
        // A failed lookup (`null`) is NOT "no inbox"; only `[]` falls back to the stock set.
        const inbox = await recipientInboxRelays(nostr, peer).catch(() => null);
        const floor = inbox === null ? [] : inviteDeliveryRelays(inbox);
        const targets = [...new Set([...floor, ...myRelaysRef.current])];
        if (targets.length === 0) return false;
        const wrap = await wrapDmSealEphemeral(await sealDmRumor(rumor, peer, signer), peer);
        const results = await Promise.allSettled(
          targets.map((url) => nostr.relay(url).event(wrap, { signal: AbortSignal.timeout(8000) })),
        );
        delivered = results.some((r) => r.status === "fulfilled");
      }
      // Self copy goes to our SCAN set. "answer"/"decline" stop other devices'
      // rings and an ephemeral broadcast is lost on a socket blip, so re-send them
      // a few times verbatim (siblings dedupe by rumor id).
      if (selfCopy) void (async () => {
        try {
          const selfWrap = await wrapDmSealEphemeral(
            await sealDmRumor(rumor, user.pubkey, signer),
            user.pubkey,
          );
          const broadcastSelf = () =>
            Promise.allSettled(
              scanRelaysRef.current.map((url) =>
                nostr.relay(url).event(selfWrap, { signal: AbortSignal.timeout(8000) }),
              ),
            );
          await broadcastSelf();
          if (phase === "answer" || phase === "decline") {
            for (const delay of [1500, 4000]) {
              await new Promise((resolve) => setTimeout(resolve, delay));
              await broadcastSelf();
            }
          }
        } catch { /* ignore */ }
      })();
      return delivered;
    },
    [nostr, user],
  );

  /**
   * The same call's signal as Vector reads it: a kind-30078 rumor in a stored gift wrap, the
   * only kind it subscribes to, expiring with the ring. No self copy: Vector takes none.
   */
  const sendVectorSignal = useCallback(
    async (
      phase: VectorCallPhase,
      peer: string,
      callId: string,
      extras?: { nodeAddr?: string; decodes?: VideoCodec[]; armadaCall?: string; armada?: boolean },
    ): Promise<boolean> => {
      if (!user?.signer.nip44) return false;
      const signer = user.signer as unknown as Dm17Signer;
      const expiresAt = nowSecs() + VECTOR_OFFER_TTL_SECS;
      const rumor = buildDmRumor({
        kind: KIND_DM_PEER_SIGNAL,
        content: "call",
        tags: vectorCallTags(peer, callId, phase, { ...extras, expiresAt }),
        pubkey: user.pubkey,
      });
      const inbox = await recipientInboxRelays(nostr, peer).catch(() => null);
      const floor = inbox === null ? [] : inviteDeliveryRelays(inbox);
      const targets = [...new Set([...floor, ...myRelaysRef.current])];
      if (targets.length === 0) return false;
      const wrap = await wrapDmSeal(await sealDmRumor(rumor, peer, signer), peer, { expiresAt });
      const results = await Promise.allSettled(
        targets.map((url) => nostr.relay(url).event(wrap, { signal: AbortSignal.timeout(8000) })),
      );
      return results.some((r) => r.status === "fulfilled");
    },
    [nostr, user],
  );

  /** Our call was answered over LiveKit: their Vector devices stand down, and iroh goes. */
  const settleOnServer = useCallback(
    (out: NonNullable<(typeof outgoingRef)["current"]>) => {
      const p2p = out.p2p;
      if (!p2p) return;
      out.p2p = undefined;
      void sendVectorSignal("taken", out.peer, out.callId).catch(() => false);
      const active = activeCallRef.current?.dm;
      if (active?.p2p === p2p) joinDmCall({ ...active, p2p: undefined });
      p2p.close();
    },
    [sendVectorSignal, joinDmCall],
  );

  // Call rumors ride ephemeral wraps, so nothing arrives via inbox sync: hold a
  // standing 21059 subscription. Typing signals share the filter and are discarded,
  // opened once with the typing listener (`openDmEphemeral`).
  const scanRelaysKey = scanRelays.join(",");
  useEffect(() => {
    const self = user?.pubkey;
    if (!self || !user?.signer.nip44 || scanRelays.length === 0) return;
    const controller = new AbortController();
    const signer = user.signer as unknown as Dm17Signer;
    for (const url of scanRelays) {
      void (async () => {
        try {
          for await (const msg of nostr.relay(url).req(
            [{ kinds: [KIND_DM_WRAP_EPHEMERAL], "#p": [self], since: nowSecs() }],
            { signal: controller.signal },
          )) {
            if (msg[0] !== "EVENT") continue;
            void (async () => {
              const opened = await openDmEphemeral(msg[2] as NostrEvent, signer, self);
              if (opened && opened.kind === KIND_DM_CALL) deliverDmCallRumors([opened]);
            })();
          }
        } catch (err) {
          if (!controller.signal.aborted) {
            console.warn(`[dm-call] subscription to ${url} ended:`, err);
          }
        }
      })();
    }
    return () => controller.abort();
    // Keyed on the pubkey (the signer is stable per login), like useDmTyping.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nostr, user?.pubkey, scanRelaysKey]);

  /**
   * Follow a peer-to-peer call to its end. One that never connected goes on over LiveKit
   * when the other side will too (`fallback`), keeping its call id.
   */
  const followP2p = useCallback(
    (p2p: DmP2pCall, ctx: Omit<DmVoiceContext, "p2p">, fallback: () => boolean) => {
      p2pRef.current = p2p;
      p2p.onEnd = (reason) => {
        const out = outgoingRef.current;
        const dialing = out?.callId === ctx.callId;
        if (dialing) out!.p2p = undefined;
        const current = activeCallRef.current?.dm;
        if (reason === "failed" && ctx.broker && fallback()) {
          if (current?.p2p === p2p) joinDmCall(ctx);
          return;
        }
        if (reason === "failed") {
          toast({
            title: t({ id: "dmCallProvider.p2pFailed", defaultMessage: "Couldn't connect the call" }),
            description: t({ id: "dmCallProvider.p2pFailedDescription", defaultMessage: "The peer-to-peer connection didn't come up. Try again." }),
            variant: "destructive",
          });
        }
        if (current?.p2p === p2p) leaveCall();
      };
    },
    [joinDmCall, leaveCall, toast],
  );

  // Logout and account switches unmount the room without a leave.
  useEffect(
    () => () => {
      p2pRef.current?.close();
      p2pRef.current = null;
    },
    [user?.pubkey],
  );

  const clearOutgoing = useCallback(() => {
    if (ringTimeoutRef.current) {
      clearTimeout(ringTimeoutRef.current);
      ringTimeoutRef.current = null;
    }
    if (collisionTimerRef.current) {
      clearTimeout(collisionTimerRef.current);
      collisionTimerRef.current = null;
    }
    stopRingback();
    // A dial that never reached its room; one that did is closed as the room is left.
    const p2p = outgoingRef.current?.p2p;
    if (p2p && activeCallRef.current?.dm?.p2p !== p2p) p2p.close();
    outgoingRef.current = null;
    setDialingPeer(null);
  }, []);

  /** End our attempt in favour of the peer's colliding offer if still live. True when it did. */
  const yieldToCollided = useCallback((): boolean => {
    const theirs = outgoingRef.current?.collided;
    if (!theirs || !isDmOfferFresh(theirs)) return false;
    clearOutgoing();
    joinOfferRef.current(theirs);
    return true;
  }, [clearOutgoing]);

  /**
   * Start the collision fallback clock once BOTH our offer is delivered and the
   * loser's offer is in hand. Starting earlier could have the loser land in our
   * room just as we left for theirs, each "end" hanging up the other.
   */
  const armCollisionFallback = useCallback(
    (callId: string) => {
      const out = outgoingRef.current;
      if (!out || out.callId !== callId || !out.sent || !out.collided) return;
      if (collisionTimerRef.current) return;
      collisionTimerRef.current = setTimeout(() => {
        collisionTimerRef.current = null;
        const now = outgoingRef.current;
        if (!now || now.callId !== callId || now.answered || now.reached) return;
        yieldToCollided();
      }, DM_CALL_COLLISION_FALLBACK_MS);
    },
    [yieldToCollided],
  );

  const cancelCollisionFallback = useCallback(() => {
    if (collisionTimerRef.current) {
      clearTimeout(collisionTimerRef.current);
      collisionTimerRef.current = null;
    }
  }, []);

  /** Our outgoing call whose answer came from an Armada, which goes on over LiveKit if iroh fails. */
  const fallbackRef = useRef<string | null>(null);
  const startCall = useCallback(
    async (peer: string) => {
      if (!user?.signer.nip44) {
        toast({
          title: t({ id: "dmCallProvider.unavailable", defaultMessage: "Calls unavailable" }),
          description: t({ id: "dmCallProvider.unavailableDescription", defaultMessage: "This login can't make encrypted calls (NIP-44 unsupported)." }),
          variant: "destructive",
        });
        return;
      }
      // The peer is ringing US: calling back is answering.
      if (incomingRef.current?.author === peer) {
        acceptRef.current();
        return;
      }
      if (activeCallRef.current) {
        toast({
          title: t({ id: "dmCallProvider.alreadyInCall", defaultMessage: "Already in a call" }),
          description: t({ id: "dmCallProvider.leaveFirst", defaultMessage: "Leave the current call first." }),
        });
        return;
      }
      if (outgoingRef.current) return;
      const { secretHex, callId } = mintDmCall();
      outgoingRef.current = { callId, peer, answered: false, reached: false, sent: false };
      rememberOwnCallId(ownCallIdsRef.current!, callId);
      setDialingPeer(peer);
      // False once the peer's call won a collision while we were resolving/sending.
      const stillOurs = () => outgoingRef.current?.callId === callId;
      const transport = getDmCallTransport();
      const p2p = transport === "server" ? undefined : new DmP2pCall();
      if (p2p) {
        outgoingRef.current.p2p = p2p;
        p2pRef.current = p2p;
      }
      const opening = p2p?.open();
      // The offer carries our broker as the rendezvous hint.
      let broker: string | null = null;
      // On peer to peer only, no voice server is so much as asked.
      for (const origin of transport === "p2p" ? [] : ownAvServers()) {
        if (await probeAvBroker(origin)) {
          broker = origin;
          break;
        }
      }
      // Where the voice server will do, a slow bind doesn't hold the ring back.
      const bound =
        transport === "auto" && broker
          ? await Promise.race([opening, new Promise<"late">((r) => setTimeout(() => r("late"), DM_P2P_AUTO_WAIT_MS))])
          : await opening;
      if (!stillOurs()) return;
      const late = bound === "late";
      const address = late ? undefined : bound;
      if (!address && !late) outgoingRef.current!.p2p = undefined;
      if (!broker && !address) {
        if (yieldToCollided()) return;
        clearOutgoing();
        toast({
          title: t({ id: "dmCallProvider.startFailed", defaultMessage: "Could not start the call" }),
          description:
            transport === "p2p"
              ? t({ id: "dmCallProvider.p2pUnavailable", defaultMessage: "Peer-to-peer calling couldn't start here, and your settings don't allow a voice server." })
              : t({ id: "dmCallProvider.noServer", defaultMessage: "No voice server is reachable." }),
          variant: "destructive",
        });
        return;
      }
      const ctx: Omit<DmVoiceContext, "p2p"> = { peer, callId, secretHex: broker ? secretHex : "", broker: broker ?? "", ...(p2p ? { mic: { muted: false } } : {}) };
      if (p2p) followP2p(p2p, ctx, () => outgoingRef.current?.callId === callId && fallbackRef.current === callId);
      const offerVector = (at: { nodeAddr: string; decodes: VideoCodec[] }) =>
        sendVectorSignal("offer", peer, callId, { ...at, ...(broker ? { armadaCall: callId } : { armada: true }) }).catch(() => false);
      if (late) {
        void opening?.then((at) => {
          const out = outgoingRef.current;
          if (out?.callId !== callId || out.answered) return;
          if (at) void offerVector(at);
          else out.p2p = undefined;
        });
      }
      const delivered = await Promise.all([
        broker ? sendSignal("offer", peer, callId, { secretHex, broker, ...address }).catch(() => false) : false,
        address ? offerVector(address) : false,
      ]);
      const sent = delivered.some(Boolean);
      if (!stillOurs()) {
        if (sent && broker) void sendSignal("end", peer, callId).catch(() => undefined);
        if (sent && address) void sendVectorSignal("hangup", peer, callId).catch(() => undefined);
        return;
      }
      if (!sent) {
        // Our offer reached no relay; if theirs is in hand, that's the call.
        if (yieldToCollided()) return;
        clearOutgoing();
        toast({
          title: t({ id: "dmCallProvider.startFailed", defaultMessage: "Could not start the call" }),
          description: t({ id: "dmCallProvider.notDelivered", defaultMessage: "The call invite could not be delivered to any relay." }),
          variant: "destructive",
        });
        return;
      }
      outgoingRef.current!.sent = true;
      armCollisionFallback(callId);
      // Read now: an answer that beat our slowest relay may have settled the transport already.
      const { p2p: live, answered } = outgoingRef.current!;
      // Waits in the voice server's room, as in a voice Channel, unless iroh is all there is.
      joinDmCall(live && (!broker || answered) ? { ...ctx, p2p: live } : ctx);
      // The answer can beat our own offer's slowest relay; nothing stops a ringback started after it.
      if (!outgoingRef.current!.answered) startRingback();
      ringTimeoutRef.current = setTimeout(() => {
        const out = outgoingRef.current;
        if (!out || out.callId !== callId || out.answered) return;
        // The leave effect below sends "end" so the peer's ring stops.
        clearOutgoing();
        leaveCall();
        if (out.reached) {
          toast({ title: t({ id: "dmCallProvider.noAnswer", defaultMessage: "No answer" }) });
        } else {
          // No "ringing" receipt: it may be offline, lack receipts, or have silently
          // refused us at the ring gate.
          toast({
            title: t({ id: "dmCallProvider.noAnswer", defaultMessage: "No answer" }),
            description: t({
              id: "dmCallProvider.noAnswerDescription",
              defaultMessage:
                "The call may not have rung for them. Calls only ring for people who follow you or have messaged you, and only while Armada is running for them.",
            }),
          });
        }
      }, DM_CALL_RING_MS);
    },
    [user, toast, sendSignal, sendVectorSignal, followP2p, joinDmCall, leaveCall, clearOutgoing, yieldToCollided, armCollisionFallback],
  );

  /** The call we joined on the voice server and haven't answered yet; null once left. */
  const answeringRef = useRef<string | null>(null);
  const joinOffer = useCallback(
    (offer: DmCallSignal) => {
      if (!canJoinOffer(offer)) return;
      const peer = offer.author;
      const transport = getDmCallTransport();
      const direct = Boolean(offer.nodeAddr) && transport !== "server";
      if (transport === "p2p" ? !direct : !direct && !offer.broker) return;
      // Peer to peer only: the voice server isn't there to fall back to, and our answer says so.
      const server = transport !== "p2p" && offer.secretHex && offer.broker;
      const ctx: Omit<DmVoiceContext, "p2p"> = {
        peer,
        callId: offer.callId,
        secretHex: server ? offer.secretHex! : "",
        broker: server ? offer.broker! : "",
        ...(direct ? { mic: { muted: false } } : {}),
      };
      const answerLiveKit = () => void sendSignal("answer", peer, offer.callId).catch(() => undefined);
      const answerP2p = () => {
        const p2p = new DmP2pCall();
        followP2p(p2p, ctx, () => true);
        joinDmCall({ ...ctx, p2p });
        void p2p.open().then((address) => {
          if (p2p.getState().phase === "ended") return;
          if (!address) {
            // Not possible here after all: LiveKit where the caller offered it, else decline.
            if (ctx.broker) {
              answerLiveKit();
              joinDmCall(ctx);
              p2p.close();
            } else {
              p2p.onEnd?.("failed");
            }
            return;
          }
          p2p.expect(vectorCallId(offer.callId), offer.decodes ?? []);
          void sendVectorSignal("answer", peer, offer.callId, { ...address, ...(ctx.broker ? { armadaCall: offer.callId } : {}) })
            .catch(() => false);
          // Our other devices still ringing for the same offer.
          if (offer.broker) void sendSignal("answer", peer, offer.callId, { selfOnly: true }).catch(() => undefined);
        });
      };
      if (!direct) {
        answerLiveKit();
        joinDmCall(ctx);
        return;
      }
      if (ctx.broker) {
        answeringRef.current = offer.callId;
        joinDmCall(ctx);
        // Answered once we know the server is there for us too; else iroh still is.
        void probeAvBroker(ctx.broker).then((up) => {
          if (answeringRef.current !== offer.callId) return;
          answeringRef.current = null;
          if (up) answerLiveKit();
          else answerP2p();
        });
        return;
      }
      answerP2p();
    },
    [sendSignal, sendVectorSignal, followP2p, joinDmCall],
  );
  const joinOfferRef = useRef(joinOffer);
  joinOfferRef.current = joinOffer;
  const sendSignalRef = useRef(sendSignal);
  sendSignalRef.current = sendSignal;
  const sendVectorSignalRef = useRef(sendVectorSignal);
  sendVectorSignalRef.current = sendVectorSignal;

  const acceptCall = useCallback(() => {
    const offer = incomingRef.current;
    if (!offer || !canJoinOffer(offer)) return;
    clearIncoming();
    dismissNativeCallRing(offer.callId);
    joinOffer(offer);
  }, [clearIncoming, joinOffer]);

  const declineCall = useCallback(() => {
    const offer = incomingRef.current;
    if (!offer) return;
    clearIncoming();
    dismissNativeCallRing(offer.callId);
    if (offer.vector) void sendVectorSignal("reject", offer.author, offer.callId).catch(() => undefined);
    else void sendSignal("decline", offer.author, offer.callId).catch(() => undefined);
  }, [clearIncoming, sendSignal, sendVectorSignal]);

  const acceptRef = useRef(acceptCall);
  acceptRef.current = acceptCall;

  /** Send a "ringing"/"busy" receipt only if this login signs silently (not NIP-07/46); rate-limited. */
  const sendReceipt = useCallback((phase: "ringing" | "busy", { author: peer, callId, vector }: DmCallSignal) => {
    // Vector has no "ringing".
    if (vector && phase === "ringing") return;
    if (signerNeedsApproval(userRef.current?.method)) return;
    const sentIds = receiptCallIdsRef.current;
    if (sentIds.has(callId)) return;
    const now = Date.now();
    const last = receiptAtRef.current.get(peer);
    if (last !== undefined && now - last < RECEIPT_PEER_INTERVAL_MS) return;
    sentIds.add(callId);
    if (sentIds.size > RECEIPT_MEMORY) sentIds.delete(sentIds.values().next().value!);
    receiptAtRef.current.set(peer, now);
    if (vector) void sendVectorSignalRef.current("busy", peer, callId).catch(() => undefined);
    else void sendSignalRef.current(phase, peer, callId).catch(() => undefined);
  }, []);

  /**
   * Tell our other devices a dropped colliding offer is settled (self-only
   * "answer", so no "Missed call"). Gated like a receipt since the peer's offer triggers it.
   */
  const dismissOnSiblings = useCallback((offer: DmCallSignal) => {
    // Only an Armada offer rings on them under an id our signals can name.
    if (offer.vector) return;
    if (signerNeedsApproval(userRef.current?.method)) return;
    const ids = dismissedCallIdsRef.current;
    if (ids.has(offer.callId)) return;
    const now = Date.now();
    const last = dismissedAtRef.current.get(offer.author);
    if (last !== undefined && now - last < RECEIPT_PEER_INTERVAL_MS) return;
    ids.add(offer.callId);
    if (ids.size > RECEIPT_MEMORY) ids.delete(ids.values().next().value!);
    dismissedAtRef.current.set(offer.author, now);
    void sendSignalRef.current("answer", offer.author, offer.callId, { selfOnly: true }).catch(
      () => undefined,
    );
  }, []);

  useEffect(() => {
    const self = user?.pubkey;
    if (!self) return;
    const onSignal = (signal: DmCallSignal) => {
      if (signal.vector && signal.author === self) return;
      if (signal.author === self) {
        // Own copy from another device: answer/decline stops our ring; a sibling's
        // offer means that device owns any collision with that peer.
        if (!ownCallIdsRef.current!.has(signal.callId)) {
          if (signal.phase === "offer" && isDmOfferFresh(signal)) {
            // Bounded by the offer's own ring window, not arrival time.
            siblingDialRef.current = {
              peer: signal.peer,
              callId: signal.callId,
              createdAtMs: signal.createdAtMs,
            };
            const ringingNow = incomingRef.current;
            if (ringingNow && ringingNow.author === signal.peer) clearIncoming();
          } else if (signal.phase === "end" && siblingDialRef.current?.callId === signal.callId) {
            siblingDialRef.current = null;
          }
        }
        const ringing = incomingRef.current;
        if (
          ringing &&
          signal.callId === ringing.callId &&
          (signal.phase === "answer" || signal.phase === "decline")
        ) {
          clearIncoming();
        }
        return;
      }
      switch (signal.phase) {
        case "offer": {
          if (!isDmOfferFresh(signal)) return;
          if (incomingRef.current?.callId === signal.callId) return;
          if (signal.vector && overVectorIdsRef.current.has(signal.callId)) return;
          const out = outgoingRef.current;
          if (out && out.peer === signal.author && !out.answered) {
            // Vector answers our offer "busy" while it dials us, so its call is the one left.
            if (signal.vector && !signal.armada) {
              clearOutgoing();
              joinOfferRef.current(signal);
              return;
            }
            // Dialing each other: both apply the same tie-break so one call survives.
            // Ahead of the ring gate on purpose — dialing them is consent.
            if (dmCallCollisionWinner(self, signal.author) === "ours") {
              dismissOnSiblings(signal);
              // Held for the fallback if the loser never answers ours.
              if (!out.collided) {
                out.collided = signal;
                armCollisionFallback(out.callId);
              }
              return;
            }
            // We lost: yield to the winner's room.
            clearOutgoing();
            joinOfferRef.current(signal);
            return;
          }
          // The other half of a call we already own with this peer: glare, not a second caller.
          if (out?.peer === signal.author || activeCallRef.current?.dm?.peer === signal.author) {
            dismissOnSiblings(signal);
            return;
          }
          // A sibling device is dialing this peer and owns the collision.
          const sibling = siblingDialRef.current;
          if (
            sibling &&
            sibling.peer === signal.author &&
            clockNowMs() - sibling.createdAtMs <= DM_CALL_RING_MS
          ) {
            return;
          }
          // Ring only for known DM peers; strangers are dropped silently, no receipt.
          if (!knownPeersRef.current.includes(signal.author)) return;
          if (activeCallRef.current) {
            // From a DM call, reply busy so their attempt ends now. A voice channel isn't
            // busy: it would end the attempt for all our free devices.
            if (activeCallRef.current.dm) {
              sendReceipt("busy", signal);
              toast({
                title: t({ id: "dmCallProvider.missed", defaultMessage: "Missed call" }),
                description: t({ id: "dmCallProvider.missedBusy", defaultMessage: "You were already in a call." }),
              });
            } else {
              toast({
                title: t({ id: "dmCallProvider.missed", defaultMessage: "Missed call" }),
                description: t({ id: "dmCallProvider.missedVoice", defaultMessage: "You were in a voice channel." }),
              });
            }
            return;
          }
          ringIncoming(signal);
          sendReceipt("ringing", signal);
          return;
        }
        case "answer": {
          const out = outgoingRef.current;
          if (out && out.callId === signal.callId && signal.author === out.peer) {
            const p2p = out.p2p;
            // Settled by another device of theirs.
            if (p2p && out.answered) return;
            if (signal.vector && !p2p) return;
            out.answered = true;
            out.reached = true;
            cancelCollisionFallback();
            stopRingback();
            if (!p2p) return;
            if (signal.vector) {
              // Their Vector devices still ringing stand down.
              void sendVectorSignalRef.current("taken", out.peer, out.callId, { nodeAddr: signal.nodeAddr }).catch(() => false);
              fallbackRef.current = signal.armadaCall === out.callId ? out.callId : null;
              const waiting = activeCallRef.current?.dm;
              if (waiting?.callId === out.callId && waiting.p2p !== p2p) joinDmCall({ ...waiting, p2p });
              void p2p.dial(signal.nodeAddr!, vectorCallId(out.callId), signal.decodes ?? []);
              return;
            }
            // Answered over LiveKit: an older Armada, or one that can't run iroh.
            settleOnServer(out);
          }
          return;
        }
        case "taken": {
          const ringing = incomingRef.current;
          if (ringing && ringing.callId === signal.callId && ringing.author === signal.author) {
            clearIncoming();
            dismissNativeCallRing(ringing.callId);
          }
          return;
        }
        case "ringing": {
          const out = outgoingRef.current;
          if (out && out.callId === signal.callId && signal.author === out.peer) {
            out.reached = true;
            // Our offer is ringing there, so it's no longer ours to abandon for theirs.
            cancelCollisionFallback();
          }
          return;
        }
        case "busy": {
          const out = outgoingRef.current;
          if (out && out.callId === signal.callId && signal.author === out.peer && !out.answered) {
            clearOutgoing();
            if (activeCallRef.current?.dm?.callId === signal.callId) leaveCall();
            toast({
              title: t({ id: "dmCallProvider.peerBusy", defaultMessage: "On another call" }),
              description: t({ id: "dmCallProvider.peerBusyDescription", defaultMessage: "They're already in a call. Try again later." }),
            });
          }
          return;
        }
        case "decline": {
          const out = outgoingRef.current;
          if (out && out.callId === signal.callId && signal.author === out.peer) {
            clearOutgoing();
            if (activeCallRef.current?.dm?.callId === signal.callId) leaveCall();
            toast({ title: t({ id: "dmCallProvider.declined", defaultMessage: "Call declined" }) });
          }
          return;
        }
        case "end": {
          // The collision loser withdrew: it's joining ours.
          const pending = outgoingRef.current;
          if (pending?.collided?.callId === signal.callId && signal.author === pending.peer) {
            pending.collided = undefined;
            cancelCollisionFallback();
          }
          const ringing = incomingRef.current;
          if (ringing && ringing.callId === signal.callId) {
            clearIncoming();
            toast({ title: t({ id: "dmCallProvider.missed", defaultMessage: "Missed call" }) });
          }
          if (activeCallRef.current?.dm?.callId === signal.callId) {
            // A 1:1 room with one person is over.
            clearOutgoing();
            leaveCall();
          }
          return;
        }
      }
    };
    return subscribeDmCallSignals((signal) => {
      if (!signal.vector) {
        // An offer of a voice server alone can't be taken on peer to peer only.
        if (signal.phase === "offer" && signal.author !== self && !signal.nodeAddr && getDmCallTransport() === "p2p") {
          if (isDmOfferFresh(signal) && knownPeersRef.current.includes(signal.author)) {
            toast({
              title: t({ id: "dmCallProvider.missed", defaultMessage: "Missed call" }),
              description: t({ id: "dmCallProvider.missedServerOnly", defaultMessage: "They called through a voice server, and your settings allow peer-to-peer calls only." }),
            });
          }
          return;
        }
        return onSignal(signal);
      }
      if (signal.phase === "offer") {
        // An Armada's own offer rings for it, and carries the same address.
        if (signal.armadaCall) return;
        if (getDmCallTransport() === "server") return;
        // Only iroh can take it, so it doesn't ring where that can't run.
        void dmP2pAvailable().then((ok) => {
          if (ok && userRef.current?.pubkey === self) onSignal(signal);
        });
        return;
      }
      if (signal.phase === "end" || signal.phase === "taken") {
        const over = overVectorIdsRef.current;
        over.add(signal.callId);
        if (over.size > RECEIPT_MEMORY) over.delete(over.values().next().value!);
      }
      // Under the id we hold the call by.
      const held = [outgoingRef.current?.callId, incomingRef.current?.callId, activeCallRef.current?.dm?.callId]
        .find((id) => id && vectorCallId(id) === signal.callId);
      if (held) onSignal({ ...signal, callId: held });
    });
  }, [
    user?.pubkey,
    clearIncoming,
    ringIncoming,
    clearOutgoing,
    leaveCall,
    joinDmCall,
    settleOnServer,
    toast,
    sendReceipt,
    dismissOnSiblings,
    armCollisionFallback,
    cancelCollisionFallback,
  ]);

  useEffect(() => {
    const out = outgoingRef.current;
    if (!out || out.answered || !voiceRoomPubkeys) return;
    if (voiceRoomPubkeys.includes(out.peer)) {
      out.answered = true;
      cancelCollisionFallback();
      stopRingback();
      settleOnServer(out);
    }
  }, [voiceRoomPubkeys, cancelCollisionFallback, settleOnServer]);

  // The Android service rings from its own sockets, so tell it which peer we're
  // dialing/talking to so it doesn't ring or post a missed call for them.
  // Heartbeat-bound so a dead WebView can't silence that peer for long.
  const callPeer = activeCall?.dm?.peer ?? dialingPeer;
  useEffect(() => {
    setNativeCallPeer(callPeer);
    if (!callPeer) return;
    const beat = setInterval(() => setNativeCallPeer(callPeer), CALL_PEER_HEARTBEAT_MS);
    // Logout/account switch skip this cleanup, which would leave the peer muted until the heartbeat lapses.
    const unregisterExit = registerBeforeAccountExit(async () => {
      clearInterval(beat);
      setNativeCallPeer(null);
    });
    return () => {
      unregisterExit();
      clearInterval(beat);
      setNativeCallPeer(null);
    };
  }, [callPeer]);

  // Watching the activeCall transition catches every leave path to send "end".
  const prevDmRef = useRef<DmVoiceContext | null>(null);
  useEffect(() => {
    const dm = activeCall?.dm ?? null;
    const prev = prevDmRef.current;
    prevDmRef.current = dm;
    if (prev && (!dm || dm.callId !== prev.callId)) {
      if (answeringRef.current === prev.callId) answeringRef.current = null;
      const out = outgoingRef.current;
      const vectorRings = !prev.p2p && out?.callId === prev.callId && out.p2p !== undefined && !out.answered;
      clearOutgoing();
      if (vectorRings) void sendVectorSignal("hangup", prev.peer, prev.callId).catch(() => undefined);
      if (prev.p2p) {
        const reached = prev.p2p.reached;
        prev.p2p.close();
        // Said on the connection itself; before there was one, only a signal says it.
        if (reached) return;
        void sendVectorSignal("hangup", prev.peer, prev.callId).catch(() => undefined);
        // An Armada at the other end hears its own kind too.
        if (!prev.broker) return;
      }
      void sendSignal("end", prev.peer, prev.callId).catch(() => undefined);
    }
  }, [activeCall, sendSignal, sendVectorSignal, clearOutgoing]);

  // Android's ring deep-links `/dm/<peer>?call=<id>`, plus `&answer=<token>` from
  // the Answer action. The URL names a call and authorizes nothing: parameters
  // come from the service's ticket, and only the token claims it to join.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const wanted = params.get("call");
    if (!wanted || !/^[A-Za-z0-9-]{1,64}$/.test(wanted)) return;
    const token = params.get("answer");
    // Strip the params first so a later navigation can't re-answer an ended call.
    navigate(location.pathname, { replace: true });
    const self = userRef.current?.pubkey;
    if (!self) return;

    if (token && HEX64.test(token)) {
      void consumeNativeCallAnswer(wanted, token).then((ticket) => {
        const offer = ticket && ticketOffer(ticket, wanted, self, clockNowMs());
        // Busy check: joining would drop the active call.
        if (!offer || activeCallRef.current) return;
        clearIncoming();
        dismissNativeCallRing(wanted);
        joinOfferRef.current(offer);
      });
      return;
    }

    void peekNativeCallRing(wanted).then((ticket) => {
      const offer = ticket && ticketOffer(ticket, wanted, self, ticket.createdAtMs);
      if (!offer || !isDmOfferFresh(offer) || activeCallRef.current) return;
      if (incomingRef.current?.callId === wanted) return;
      ringIncoming(offer);
    });
  }, [location.search, location.pathname, navigate, clearIncoming, ringIncoming]);

  useEffect(
    () => () => {
      stopIncomingRing();
      stopRingback();
      if (ringTimeoutRef.current) clearTimeout(ringTimeoutRef.current);
      if (collisionTimerRef.current) clearTimeout(collisionTimerRef.current);
      if (incomingTimeoutRef.current) clearTimeout(incomingTimeoutRef.current);
    },
    [],
  );

  const value = useMemo<DmCallState>(
    () => ({
      incoming,
      startCall,
      acceptCall,
      declineCall,
      canCall: Boolean(user?.signer.nip44),
    }),
    [incoming, startCall, acceptCall, declineCall, user],
  );

  return (
    <DmCallContext.Provider value={value}>
      {children}
      {incoming && user && (
        <IncomingCallOverlay
          signal={incoming}
          selfPubkey={user.pubkey}
          onAccept={acceptCall}
          onDecline={declineCall}
        />
      )}
    </DmCallContext.Provider>
  );
}

const HEX64 = /^[0-9a-f]{64}$/;

/** How long an offer the voice server can carry waits for its iroh address. */
const DM_P2P_AUTO_WAIT_MS = 2_500;

/** Whether an offer names a way into its call: a LiveKit room, or an iroh address. */
function canJoinOffer(offer: DmCallSignal): boolean {
  return Boolean((offer.secretHex && offer.broker) || offer.nodeAddr);
}

/** The offer a service ticket stands for, or null when it doesn't check out. */
function ticketOffer(
  ticket: NativeCallAnswer,
  callId: string,
  self: string,
  createdAtMs: number,
): DmCallSignal | null {
  // Re-validate across the bridge: the peer becomes a `p` tag we publish.
  if (!HEX64.test(ticket.peer)) return null;
  const nodeAddr = nodeAddrOf(ticket.nodeAddr);
  const base: DmCallSignal = {
    phase: "offer",
    callId,
    author: ticket.peer,
    peer: self,
    createdAtMs,
    rumorId: "",
    ...(nodeAddr ? { nodeAddr, decodes: decodesOf(ticket.decodes) } : {}),
  };
  // A Vector call: an iroh address and nothing else.
  if (!HEX64.test(callId)) return nodeAddr ? { ...base, vector: true } : null;
  if (!HEX64.test(ticket.secretHex)) return null;
  try {
    // Integrity check only; having the ticket is the authorization.
    if (dmCallKeys(ticket.secretHex).room.pk !== callId) return null;
  } catch {
    return null;
  }
  // A broker is a bearer-credential endpoint: refuse http, userinfo and paths.
  const broker = canonicalOrigin(ticket.broker);
  if (!broker) return null;
  return { ...base, secretHex: ticket.secretHex, broker };
}

/** Full-screen, modal incoming-call surface (Accept / Decline). */
function IncomingCallOverlay({
  signal,
  selfPubkey,
  onAccept,
  onDecline,
}: {
  signal: DmCallSignal;
  selfPubkey: string;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const intl = useIntl();
  const author = useAuthor(signal.author);
  const name = getDisplayName(author.data?.metadata, signal.author);

  return (
    // Only Accept/Decline end the ring: Escape, outside clicks and back don't dismiss it.
    <Dialog open onOpenChange={() => {}}>
      <ChromeDialogContent
        title={intl.formatMessage({ id: "dmCallProvider.incomingTitle", defaultMessage: "Incoming call" })}
        hideClose
        className="w-80 max-w-[calc(100vw-2rem)]"
        contentClassName="flex flex-col items-center gap-6 px-8 py-10 sm:px-8 sm:py-10"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DmAvatar peers={[signal.author]} selfPubkey={selfPubkey} sizePx={96} className="size-24" />
        <div className="text-center space-y-1 min-w-0 w-full">
          <div className="chrome-dialog-title font-mono font-bold lowercase tracking-tight truncate">
            <DisplayName pubkey={signal.author} name={name} ultra="hero" />
          </div>
          <div className="text-sm text-muted-foreground animate-pulse">
            <FormattedMessage id="dmCallProvider.incoming" defaultMessage="Incoming call…" />
          </div>
        </div>
        <div className="flex items-center gap-10">
          <div className="flex flex-col items-center gap-1.5">
            <Button
              size="icon"
              aria-label={intl.formatMessage({ id: "dmCallProvider.declineCall", defaultMessage: "Decline call" })}
              className="size-14 touch:size-14 rounded-full [clip-path:none] bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={onDecline}
            >
              <PhoneOff className="size-6" />
            </Button>
            <span className="text-xs text-muted-foreground">
              <FormattedMessage id="dmCallProvider.decline" defaultMessage="Decline" />
            </span>
          </div>
          <div className="flex flex-col items-center gap-1.5">
            <Button
              size="icon"
              aria-label={intl.formatMessage({ id: "dmCallProvider.acceptCall", defaultMessage: "Accept call" })}
              className="size-14 touch:size-14 rounded-full [clip-path:none] bg-success text-success-foreground hover:bg-success/90"
              onClick={onAccept}
            >
              <Phone className="size-6" />
            </Button>
            <span className="text-xs text-muted-foreground">
              <FormattedMessage id="dmCallProvider.accept" defaultMessage="Accept" />
            </span>
          </div>
        </div>
      </ChromeDialogContent>
    </Dialog>
  );
}
