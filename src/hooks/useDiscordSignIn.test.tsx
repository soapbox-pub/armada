import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const connect = vi.hoisted(() => vi.fn());
vi.mock("@/lib/bridgeApi", () => ({ connectDiscord: connect }));

import { isSignInCancelled, useDiscordSignIn } from "./useDiscordSignIn";

/** A sign-in that shows its code and waits until it is told to stop. */
const waits = ({ signal, onCode }: { signal: AbortSignal; onCode: (code: string) => void }) => {
  onCode("3F7A");
  return new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("", "AbortError"))));
};

beforeEach(() => void connect.mockReset());

describe("useDiscordSignIn", () => {
  it("shows the code until the sign-in is over", async () => {
    let finish = () => {};
    connect.mockImplementation(({ onCode }) => {
      onCode("3F7A");
      return new Promise<void>((resolve) => (finish = resolve));
    });
    const { result } = renderHook(() => useDiscordSignIn());
    let done: Promise<void> | undefined;
    act(() => void (done = result.current.signIn()));
    await waitFor(() => expect(result.current.code).toBe("3F7A"));
    await act(async () => {
      finish();
      await done;
    });
    expect(result.current.code).toBeNull();
  });

  it("is cancelled by its caller, and can be started again", async () => {
    connect.mockImplementation(waits);
    const { result } = renderHook(() => useDiscordSignIn());
    for (let i = 0; i < 2; i++) {
      let end: Promise<unknown> | undefined;
      act(() => void (end = result.current.signIn().catch((e: unknown) => e)));
      await waitFor(() => expect(result.current.code).toBe("3F7A"));
      await act(async () => {
        result.current.cancel();
        expect(isSignInCancelled(await end)).toBe(true);
      });
      expect(result.current.code).toBeNull();
    }
  });

  it("is cancelled by leaving the screen", async () => {
    connect.mockImplementation(waits);
    const { result, unmount } = renderHook(() => useDiscordSignIn());
    let end: Promise<unknown> | undefined;
    act(() => void (end = result.current.signIn().catch((e: unknown) => e)));
    unmount();
    expect(isSignInCancelled(await end)).toBe(true);
  });

  it("tells a failure from a cancelled sign-in", () => {
    expect(isSignInCancelled(new Error("Discord sign-in timed out."))).toBe(false);
    expect(isSignInCancelled(new DOMException("", "TimeoutError"))).toBe(false);
  });
});
