import { describe, expect, it } from "vitest";

import { filenameFromUrl, inertFilename, mediaFilename, safeFilename, sniffImageMime } from "./fileBytes";

/** Build a header followed by filler, the way a real file starts. */
const head = (...bytes: number[]) => new Uint8Array([...bytes, ...new Array(16).fill(0)]);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

describe("sniffImageMime", () => {
  it("identifies the formats a chat attachment actually arrives as", () => {
    expect(sniffImageMime(head(0x89, ...ascii("PNG"), 0x0d, 0x0a, 0x1a, 0x0a))).toBe("image/png");
    expect(sniffImageMime(head(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffImageMime(head(...ascii("GIF89a")))).toBe("image/gif");
    expect(sniffImageMime(head(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")))).toBe("image/webp");
    expect(sniffImageMime(head(0, 0, 0, 0x20, ...ascii("ftypavif")))).toBe("image/avif");
    expect(sniffImageMime(head(0, 0, 0, 0x20, ...ascii("ftypheic")))).toBe("image/heic");
  });

  it("returns undefined rather than guessing at something it doesn't know", () => {
    expect(sniffImageMime(head(...ascii("%PDF-1.7")))).toBeUndefined();
    // A RIFF container that isn't WebP (e.g. a .wav) must not read as one.
    expect(sniffImageMime(head(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE")))).toBeUndefined();
    // An ISO-BMFF box with an unrecognized brand.
    expect(sniffImageMime(head(0, 0, 0, 0x20, ...ascii("ftypqt  ")))).toBeUndefined();
  });

  it("does not read past the end of a truncated file", () => {
    expect(sniffImageMime(new Uint8Array([0x89, 0x50]))).toBeUndefined();
    expect(sniffImageMime(new Uint8Array())).toBeUndefined();
  });
});

describe("filenameFromUrl", () => {
  it("appends an extension a sniffed mime supplies when the URL carries none", () => {
    // The Blossom shape: a bare sha256 with nothing to infer a type from.
    expect(filenameFromUrl("https://blossom.test/" + "a".repeat(64), "image/jpeg")).toBe(
      "a".repeat(64) + ".jpg",
    );
  });

  it("falls back to a generic name for a blob: URL", () => {
    expect(filenameFromUrl("blob:https://localhost/1234-5678", "image/png")).toMatch(/\.png$/);
  });

  it("replaces a .bin, a server's name for bytes it can't read, when the MIME says more", () => {
    expect(filenameFromUrl("https://host.test/abc.bin", "image/png")).toBe("abc.png");
    expect(filenameFromUrl("https://host.test/abc.BIN", "video/quicktime")).toBe("abc.mov");
    expect(filenameFromUrl("https://host.test/abc.bin", "audio/mp4")).toBe("abc.m4a");
    // A file that really is opaque keeps it.
    expect(filenameFromUrl("https://host.test/firmware.bin", "application/octet-stream")).toBe("firmware.bin");
    expect(filenameFromUrl("https://host.test/firmware.bin")).toBe("firmware.bin");
  });

  it("keeps an extension the URL already has", () => {
    expect(filenameFromUrl("https://host.test/photo.webp", "image/webp")).toBe("photo.webp");
  });

  // For media the URL-derived name is the ONLY name, and it lands in a
  // `Filesystem.writeFile` path on native — where neither plugin checks
  // containment. WHATWG parsing pops only LITERAL `..` segments, so an encoded
  // one survives in `pathname` and `decodeURIComponent` restores it.
  describe("a sender-chosen URL cannot become a path", () => {
    const cases: Array<[label: string, url: string]> = [
      ["encoded ../", "https://h.test/%2e%2e%2fdatabases%2farmada.sqlite"],
      ["uppercase encoded ..\\", "https://h.test/%2E%2E%5Cshared_prefs%5Cprefs.xml"],
      ["encoded //", "https://h.test/%2f%2f"],
      ["a bare encoded ..", "https://h.test/%2e%2e"],
      ["an embedded NUL", "https://h.test/a%00b.png"],
      // The extension the media tokenizer wants can sit in the QUERY, which
      // `new URL().pathname` discards — so the traversal needs no extension.
      ["a traversal with the extension in the query", "https://h.test/%2e%2e%2fa.xml?x=y.png"],
      ["a 300-character name", `https://h.test/${"a".repeat(300)}.png`],
      ["a malformed percent-escape", "https://h.test/%zz"],
    ];

    it.each(cases)("%s yields a bare filename", (_label, url) => {
      const name = filenameFromUrl(url, "image/png");
      expect(name).not.toMatch(/[/\\]/);
      expect(name.startsWith(".")).toBe(false);
      // eslint-disable-next-line no-control-regex
      expect(name).not.toMatch(/[\u0000-\u001f\u007f]/);
      expect(name.length).toBeGreaterThan(0);
      expect(name.length).toBeLessThanOrEqual(205);
    });

    it("collapses the traversal rather than dropping the name", () => {
      expect(filenameFromUrl("https://h.test/%2e%2e%2fdatabases%2farmada.sqlite")).toBe(
        "_databases_armada.sqlite",
      );
      // Nothing usable survives a bare "..", so the generic name stands in.
      expect(filenameFromUrl("https://h.test/%2e%2e")).toBe("download");
    });

    it("leaves an ordinary name alone (positive control)", () => {
      expect(filenameFromUrl("https://h.test/holiday.png", "image/png")).toBe("holiday.png");
      expect(filenameFromUrl("https://h.test/a%20b.png")).toBe("a b.png");
    });

    it("agrees with safeFilename, so the two sources cannot drift", () => {
      for (const segment of ["../x.png", "..\\x.png", "a/b.png", "...x.png", "x.png"]) {
        expect(filenameFromUrl(`https://h.test/${encodeURIComponent(segment)}`)).toBe(
          safeFilename(segment),
        );
      }
    });
  });
});

describe("mediaFilename", () => {
  const url = "https://blossom.test/" + "a".repeat(64) + ".mp4";

  it("uses the sender's name, with the extension the MIME says", () => {
    expect(mediaFilename(url, "video/mp4", "Holiday clip.mp4")).toBe("Holiday clip.mp4");
    // A transcoded upload keeps the name of the file that was picked.
    expect(mediaFilename(url, "video/mp4", "Holiday clip.mov")).toBe("Holiday clip.mp4");
    expect(mediaFilename(url, "video/mp4", "Holiday clip")).toBe("Holiday clip.mp4");
  });

  it("keeps the name's own extension when the MIME has no known one", () => {
    expect(mediaFilename(url, "video/x-matroska", "clip.mkv")).toBe("clip.mkv");
    expect(mediaFilename(url, undefined, "clip.mkv")).toBe("clip.mkv");
  });

  it("does not let a sender-chosen name become a path", () => {
    expect(mediaFilename(url, "video/mp4", "../../databases/armada.sqlite")).toBe("_.._databases_armada.mp4");
    expect(mediaFilename(url, undefined, "..\\shared_prefs\\prefs.xml")).toBe("_shared_prefs_prefs.xml");
  });

  it("falls back to the URL's name without one", () => {
    expect(mediaFilename(url, "video/mp4")).toBe(filenameFromUrl(url, "video/mp4"));
    expect(mediaFilename(url, "video/mp4", "")).toBe(filenameFromUrl(url, "video/mp4"));
  });
});

describe("inertFilename", () => {
  it("saves a page, an image that runs script, a script or markup as text", () => {
    for (const name of ["page.html", "page.HTM", "a.xhtml", "a.xht", "a.shtml", "a.mhtml", "logo.svg", "logo.svgz", "app.js", "app.mjs", "app.cjs", "feed.xml", "t.xsl", "t.xslt"]) {
      expect(inertFilename(name)).toEqual({ name: name + ".txt", renamed: true });
    }
  });

  it("sees through trailing dots and spaces, and still strips paths", () => {
    expect(inertFilename("page.html.").name).toBe("page.html.txt");
    expect(inertFilename("page.html . ").name).toBe("page.html.txt");
    expect(inertFilename("../../x.svg").name).toBe("_.._x.svg.txt");
  });

  it("leaves every other name as safeFilename makes it", () => {
    for (const name of ["photo.png", "clip.mp4", "notes.txt", "page.html.txt", "archive.xdc", "readme", "html", "data.json"]) {
      expect(inertFilename(name)).toEqual({ name: safeFilename(name), renamed: false });
    }
    expect(inertFilename(undefined).name).toBe("download");
  });
});

describe("safeFilename", () => {
  it("strips separators, control characters and leading dots", () => {
    expect(safeFilename("../../databases/armada.sqlite")).toBe("_.._databases_armada.sqlite");
    expect(safeFilename("a\u0000b\u001fc\u007f.png")).toBe("abc.png");
    expect(safeFilename(".hidden")).toBe("hidden");
    expect(safeFilename("dir\\file.png")).toBe("dir_file.png");
  });

  it("falls back when nothing usable remains", () => {
    expect(safeFilename(undefined)).toBe("download");
    expect(safeFilename("")).toBe("download");
    expect(safeFilename("...")).toBe("download");
    expect(safeFilename("\u0000")).toBe("download");
  });

  it("caps the length", () => {
    expect(safeFilename("a".repeat(500))).toHaveLength(200);
  });
});
