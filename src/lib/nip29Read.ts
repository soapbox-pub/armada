import { channelReadKey, nip29ThreadReadKey, type ReadStateMap } from "@/contexts/ReadStateContext";
import { nip29ThreadIdOf, type ThreadTimes } from "@/lib/nip29Threads";

interface ReadableEvent {
  id: string;
  kind: number;
  tags: string[][];
}

/** The stamp of the thread an event is in; by its own id as well, since a chat message opened from the inbox is read as a thread. */
export function nip29ThreadStampKey(event: ReadableEvent): string {
  return nip29ThreadReadKey(nip29ThreadIdOf(event) ?? event.id);
}

/**
 * How far an event's surroundings are read. A channel's stamp covers its threads too, and
 * a thread's covers only itself, so reading one leaves the channel's chat unread.
 */
export function nip29ReadStamp(readState: ReadStateMap, relayUrl: string, groupId: string, event: ReadableEvent): number {
  return Math.max(
    readState[channelReadKey(relayUrl, groupId)] ?? 0,
    readState[nip29ThreadStampKey(event)] ?? 0,
  );
}

/** The stamp that marks an event read: its thread's, or its channel's for chat. */
export function nip29ReadKeyOf(relayUrl: string, groupId: string, event: ReadableEvent): string {
  const thread = nip29ThreadIdOf(event);
  return thread ? nip29ThreadReadKey(thread) : channelReadKey(relayUrl, groupId);
}

/** Whether everything a room's notification shows is read, by the room's own stamp or a thread's. */
export function threadTimesRead(times: ThreadTimes, roomReadKey: string, readState: ReadStateMap): boolean {
  const room = readState[roomReadKey] ?? 0;
  const entries = Object.entries(times);
  return entries.length > 0 && entries.every(([thread, at]) =>
    room >= at || Boolean(thread && (readState[nip29ThreadReadKey(thread)] ?? 0) >= at));
}
