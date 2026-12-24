import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContentBoundary } from "@/components/chat/ContentBoundary";
import { ErrorBoundary } from "@/components/ErrorBoundary";

function Body({ says }: { says: string }) {
  if (says.startsWith("throw ")) throw new Error(says.slice(6));
  return <p>{says}</p>;
}

const app = (...messages: string[]) => (
  <ErrorBoundary>
    {messages.map((says, i) => (
      <ContentBoundary key={i} content={says}>
        <Body says={says} />
      </ContentBoundary>
    ))}
  </ErrorBoundary>
);

describe("ContentBoundary", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The app's boundary has reloaded for a chunk already, and won't again.
    sessionStorage.setItem("armada:chunk-reloaded", "1");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it("keeps a body that throws to its own message", () => {
    render(app("before", "throw Maximum call stack size exceeded", "after"));
    expect(screen.getByText("before")).toBeInTheDocument();
    expect(screen.getByText("This message couldn't be shown.")).toBeInTheDocument();
    expect(screen.getByText("after")).toBeInTheDocument();
  });

  it("draws the message again once it says something else", () => {
    const { rerender } = render(app("throw no"));
    rerender(app("throw no"));
    expect(screen.getByText("This message couldn't be shown.")).toBeInTheDocument();
    rerender(app("edited"));
    expect(screen.getByText("edited")).toBeInTheDocument();
  });

  it("leaves a chunk that a deploy replaced to the app's boundary", () => {
    render(app("before", "throw Failed to fetch dynamically imported module: /a.js"));
    expect(screen.queryByText("before")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to fetch dynamically imported module");
  });
});
