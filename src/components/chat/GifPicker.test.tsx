import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { GifPicker } from "@/components/chat/GifPicker";

vi.mock("@/hooks/useGifSearch", () => ({
  registerGifShare: vi.fn(),
  useGifSearch: () => ({
    query: "",
    setQuery: vi.fn(),
    clearQuery: vi.fn(),
    results: [],
    isLoading: false,
    isError: false,
    isSearching: false,
    providerName: "KLIPY",
  }),
}));

const favorites = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));

vi.mock("@/hooks/useFavoriteGifs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useFavoriteGifs")>()),
  useFavoriteGifs: () => favorites.current ?? {
    isFavorite: vi.fn(() => false),
    toggleFavorite: vi.fn(),
    favoriteList: vi.fn(() => []),
    count: 0,
    canOrganize: true,
    folders: [],
    unsortedCount: 0,
    folderOf: vi.fn(),
    moveToFolder: vi.fn(),
    renameFolder: vi.fn(),
    deleteFolder: vi.fn(),
  },
}));

vi.mock("@/hooks/useIsMobile", () => ({
  useIsMobile: () => false,
}));

describe("GifPicker", () => {
  it("uses KLIPY's required search attribution", () => {
    render(<GifPicker onSelect={vi.fn()} />);

    expect(screen.getByPlaceholderText("Search KLIPY")).toBeInTheDocument();
    expect(screen.getByText("Powered by KLIPY")).toBeInTheDocument();
  });
});

describe("GifPicker favorite folders", () => {
  const gifs = [
    { id: "a", title: "Party cat", url: "https://media.example/a.gif", width: 320, height: 180 },
    { id: "b", title: "Thumbs up", url: "https://media.example/b.gif", width: 320, height: 180 },
  ];

  it("filters by folder and files a favorite into a new folder", () => {
    const favoriteList = vi.fn((filter?: { kind: string; name?: string }) =>
      filter?.kind === "folder" ? gifs.slice(0, 1) : gifs);
    const moveToFolder = vi.fn();
    favorites.current = {
      isFavorite: () => true,
      toggleFavorite: vi.fn(),
      favoriteList,
      count: 2,
      canOrganize: true,
      folders: ["Cats"],
      unsortedCount: 1,
      folderOf: (id: string) => (id === "a" ? "Cats" : undefined),
      moveToFolder,
      renameFolder: vi.fn(),
      deleteFolder: vi.fn(),
    };
    render(<GifPicker onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));

    fireEvent.click(screen.getByRole("button", { name: "Cats" }));
    expect(favoriteList).toHaveBeenLastCalledWith({ kind: "folder", name: "Cats" });
    expect(screen.getByText("1 favorite")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Move to folder" })[1]!);
    fireEvent.change(screen.getByRole("textbox", { name: "New folder" }), { target: { value: "Reactions" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(moveToFolder).toHaveBeenCalledWith(gifs[1], "Reactions");
    favorites.current = null;
  });
});
