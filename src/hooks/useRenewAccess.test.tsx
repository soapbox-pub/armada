import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { useRenewAccess } from "./useRenewAccess";

interface Access {
  url: string;
  token: string;
  identity: string;
}
const access = (n: number): Access => ({ url: "wss://sfu", token: `tok-${n}`, identity: `id-${n}` });
const KEY = ["call", "token"];

function setup(mint: (held: Access) => Promise<Access>) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(
    () => {
      const { data, error } = useQuery<Access>({ queryKey: KEY, queryFn: async () => access(1), staleTime: Infinity, gcTime: 0 });
      return { data, error, renew: useRenewAccess<Access>(KEY, mint) };
    },
    { wrapper },
  );
  return { client, view };
}

describe("useRenewAccess", () => {
  it("replaces the call's access, minted from what it held", async () => {
    const mint = vi.fn(async (_held: Access) => access(2));
    const { view } = setup(mint);
    await waitFor(() => expect(view.result.current.data).toEqual(access(1)));
    await act(async () => expect(await view.result.current.renew()).toEqual(access(2)));
    expect(mint).toHaveBeenCalledWith(access(1));
    await waitFor(() => expect(view.result.current.data).toEqual(access(2)));
  });

  it("leaves the call as it was when minting fails", async () => {
    const { view } = setup(async () => {
      throw new Error("Failed to fetch");
    });
    await waitFor(() => expect(view.result.current.data).toEqual(access(1)));
    await act(async () => void (await expect(view.result.current.renew()).rejects.toThrow("Failed to fetch")));
    // An error here would read as having no voice server, and send the call peer to peer.
    expect(view.result.current).toMatchObject({ data: access(1), error: null });
  });

  it("puts nothing back for a call left meanwhile", async () => {
    let finish = (_a: Access) => {};
    const { client, view } = setup(() => new Promise((resolve) => (finish = resolve)));
    await waitFor(() => expect(view.result.current.data).toEqual(access(1)));
    const renewing = view.result.current.renew();
    view.unmount();
    await waitFor(() => expect(client.getQueryCache().find({ queryKey: KEY })).toBeUndefined());
    finish(access(2));
    await renewing;
    expect(client.getQueryCache().find({ queryKey: KEY })).toBeUndefined();
  });
});
