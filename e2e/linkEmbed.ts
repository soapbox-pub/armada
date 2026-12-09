// Browser-side harness for the link-embed e2e. It mounts the REAL LinkEmbed,
// under the app's stylesheet and dark theme, because what is in question is
// layout (the box a provider frame reserves, what sits over it and where the
// cut corner clips), which no vitest environment computes.
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import "@/index.css";
import { LinkEmbed } from "@/components/chat/LinkEmbed";
import { buildThemeCssFromCore, builtinThemes } from "@/themes";

interface LinkEmbedHarness {
  mount(url: string): void;
  unmount(): void;
}

declare global {
  interface Window {
    __linkEmbedHarness?: LinkEmbedHarness;
  }
}

const theme = document.createElement("style");
theme.id = "theme-vars";
theme.textContent = buildThemeCssFromCore(builtinThemes.dark);
document.head.append(theme);
document.documentElement.classList.add("dark");
document.body.className = "bg-background text-foreground p-4";

const host = document.createElement("div");
host.style.width = "600px";
document.body.append(host);
let root: Root | undefined;

window.__linkEmbedHarness = {
  mount(url) {
    root?.unmount();
    root = createRoot(host);
    root.render(createElement(LinkEmbed, { url }));
  },
  unmount() {
    root?.unmount();
    root = undefined;
  },
};
