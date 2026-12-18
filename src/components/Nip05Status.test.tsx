import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Nip05Status } from "./Nip05Status";

const PK = "a".repeat(64);

const h = vi.hoisted(() => ({ lookupNip05: vi.fn() }));
vi.mock("@/lib/nip05Lookup", () => ({ lookupNip05: h.lookupNip05 }));

function renderStatus(nip05: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Nip05Status pubkey={PK} nip05={nip05} />
    </QueryClientProvider>,
  );
}

const state = (container: HTMLElement) => container.querySelector("[data-nip05-state]")?.getAttribute("data-nip05-state");

describe("Nip05Status", () => {
  beforeEach(() => {
    h.lookupNip05.mockReset();
  });

  it("shows the identifier while checking, without waiting for the lookup", () => {
    h.lookupNip05.mockReturnValue(new Promise(() => {}));
    const { container } = renderStatus("alice@example.com");
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();
    expect(state(container)).toBe("checking");
  });

  it("is verified when the domain maps the name to this pubkey", async () => {
    h.lookupNip05.mockResolvedValue({ status: "found", pubkey: PK });
    const { container } = renderStatus("alice@example.com");
    await waitFor(() => expect(state(container)).toBe("verified"));
    expect(h.lookupNip05).toHaveBeenCalledWith(expect.objectContaining({ address: "alice@example.com" }));
    expect(screen.getByText("alice@example.com is verified by example.com")).toBeInTheDocument();
  });

  it("shows a root identifier as its domain", async () => {
    h.lookupNip05.mockResolvedValue({ status: "found", pubkey: PK });
    const { container } = renderStatus("_@example.com");
    await waitFor(() => expect(state(container)).toBe("verified"));
    expect(screen.getByText("example.com")).toBeInTheDocument();
  });

  it("is not verified when the name maps to another pubkey", async () => {
    h.lookupNip05.mockResolvedValue({ status: "found", pubkey: "b".repeat(64) });
    const { container } = renderStatus("alice@example.com");
    await waitFor(() => expect(state(container)).toBe("unverified"));
    expect(screen.getByText("not verified")).toBeInTheDocument();
  });

  it("is not verified when the domain doesn't list the name", async () => {
    h.lookupNip05.mockResolvedValue({ status: "absent" });
    const { container } = renderStatus("alice@example.com");
    await waitFor(() => expect(state(container)).toBe("unverified"));
  });

  it("says it couldn't check, not that it's unverified, when the domain can't be reached", async () => {
    h.lookupNip05.mockResolvedValue({ status: "unreachable" });
    const { container } = renderStatus("alice@example.com");
    await waitFor(() => expect(state(container)).toBe("unchecked"));
    expect(screen.getByText("couldn't check")).toBeInTheDocument();
    expect(screen.queryByText("not verified")).not.toBeInTheDocument();
  });

  it("renders nothing for an unparseable identifier", () => {
    const { container } = renderStatus("not an address");
    expect(container).toBeEmptyDOMElement();
    expect(h.lookupNip05).not.toHaveBeenCalled();
  });
});
