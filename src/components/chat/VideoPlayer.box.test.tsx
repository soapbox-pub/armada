import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { VideoPlayer } from "@/components/chat/VideoPlayer";
import { AppContext, type AppContextType } from "@/contexts/AppContext";

const context = {
  config: { blossomServerMetadata: { servers: [] }, mediaProxies: [] },
} as unknown as AppContextType;

function boxOf(props: { dim?: string; gif?: boolean; fill?: boolean }) {
  render(
    <AppContext.Provider value={context}>
      <VideoPlayer src="https://cdn.example/a.mp4" {...props} />
    </AppContext.Provider>,
  );
  const style = document.querySelector("video")!.parentElement!.style;
  return [style.aspectRatio, style.maxWidth];
}

describe("VideoPlayer's inline box", () => {
  it.each([
    ["landscape", { dim: "1920x1080" }, "1920 / 1080", "448px"],
    ["square", { dim: "1000x1000" }, "1000 / 1000", "360px"],
    ["portrait", { dim: "1080x1920" }, "1080 / 1920", "203px"],
    ["very tall", { dim: "500x2000" }, "200 / 360", "200px"],
    ["unknown size", {}, "16 / 9", "448px"],
    ["portrait GIF", { dim: "1080x1920", gif: true }, "1080 / 1920", "180px"],
    ["lightbox", { dim: "1080x1920", fill: true }, "1080 / 1920", ""],
  ])("%s", (_name, props, aspectRatio, maxWidth) => {
    expect(boxOf(props)).toEqual([aspectRatio, maxWidth]);
  });
});
