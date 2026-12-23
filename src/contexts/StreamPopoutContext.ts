import { Capacitor } from "@capacitor/core";
import { createContext, useContext } from "react";

/** One stream's own window. `root` is null until its page has loaded. */
export interface StreamPopoutWindow {
  win: Window;
  root: HTMLElement | null;
}

export interface StreamPopouts {
  windows: ReadonlyMap<string, StreamPopoutWindow>;
  /** Must run inside the click: browsers block a window opened any later. */
  open: (key: string) => void;
  close: (key: string) => void;
}

/** Null outside a call. */
export const StreamPopoutContext = createContext<StreamPopouts | null>(null);

export function useStreamPopouts(): StreamPopouts | null {
  return useContext(StreamPopoutContext);
}

/** Windows of their own exist on the web and desktop builds, not in the mobile apps or on a phone's browser. */
export function supportsStreamPopout(): boolean {
  return Capacitor.getPlatform() === "web" && !window.matchMedia("(pointer: coarse)").matches;
}

/** The key of a stream reached peer to peer; a LiveKit one uses its tile's. */
export function p2pStreamKey(pubkey: string): string {
  return `p2p:${pubkey}:screen`;
}
