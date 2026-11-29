import { useRef, useState } from "react";

/**
 * A callback with one identity for the component's life that always runs the
 * latest `fn`.
 *
 * Why not `useCallback`: V8 gives every closure made in one render a single
 * shared context, so a memoized callback keeps its whole render alive. When two
 * memoized callbacks in one component change on different renders, each new one
 * holds a render that holds the other's older one, and the chain reaches back
 * through every render, each with the data it closed over. The closure returned
 * here captures only the ref, so it holds no render at all.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  const [stable] = useState(() => stableCaller(ref));
  return stable;
}

/** Built outside the hook, so the closure can't share a context that holds `fn`. */
function stableCaller<A extends unknown[], R>(ref: { readonly current: (...args: A) => R }): (...args: A) => R {
  return (...args) => ref.current(...args);
}
