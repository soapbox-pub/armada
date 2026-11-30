import { act, render } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { useHostedHook } from "@/hooks/useHostedHook";

/** A hook with its own state, whose result only depends on part of it. */
let bump: (n: number) => void = () => undefined;
function useCounter(): { even: boolean } {
  const [n, setN] = useState(0);
  bump = setN;
  return { even: n % 2 === 0 };
}

describe("useHostedHook", () => {
  it("re-renders its caller only when the hook's result changes", () => {
    let renders = 0;
    let seen: { even: boolean } | undefined;
    function Caller() {
      renders += 1;
      const [value, host] = useHostedHook(useCounter, { even: false });
      seen = value;
      return <>{host}</>;
    }
    render(<Caller />);
    const settled = renders;
    expect(seen).toEqual({ even: true });

    // Internal updates whose result is the same: only the host renders.
    act(() => bump(2));
    act(() => bump(4));
    expect(renders).toBe(settled);

    act(() => bump(5));
    expect(seen).toEqual({ even: false });
    expect(renders).toBe(settled + 1);
  });

  it("renders the hook's value, not the initial one, once mounted", () => {
    function Caller() {
      const [value, host] = useHostedHook(useCounter, { even: false });
      return <>{host}{String(value.even)}</>;
    }
    const { container } = render(<Caller />);
    expect(container.textContent).toBe("true");
  });
});
