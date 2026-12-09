import { describe, expect, it } from "vitest";

import { decodeTextPreview, textAttachmentLanguage, textPreviewHead } from "@/lib/textAttachment";

const enc = (s: string) => new TextEncoder().encode(s);

describe("textAttachmentLanguage", () => {
  it("knows text files by name, then by MIME", () => {
    expect(textAttachmentLanguage(undefined, "notes.md")).toBe("markdown");
    expect(textAttachmentLanguage("application/octet-stream", "data.JSON")).toBe("json");
    expect(textAttachmentLanguage(undefined, "Dockerfile")).toBe("dockerfile");
    expect(textAttachmentLanguage(undefined, "readme.txt")).toBe("");
    expect(textAttachmentLanguage("application/json", undefined)).toBe("json");
    expect(textAttachmentLanguage("application/activity+json", undefined)).toBe("json");
    expect(textAttachmentLanguage("text/plain; charset=utf-8", undefined)).toBe("");
    expect(textAttachmentLanguage("text/x-python", undefined)).toBe("python");
  });

  it("leaves other files alone", () => {
    expect(textAttachmentLanguage("application/pdf", "doc.pdf")).toBeNull();
    expect(textAttachmentLanguage("application/zip", undefined)).toBeNull();
    expect(textAttachmentLanguage(undefined, undefined)).toBeNull();
    expect(textAttachmentLanguage(undefined, "x.constructor")).toBeNull();
  });
});

describe("decodeTextPreview", () => {
  it("decodes UTF-8 text, normalizing line endings and trailing newlines", () => {
    expect(decodeTextPreview(enc("﻿a\r\nb\rc\n\n"))).toBe("a\nb\nc");
    expect(decodeTextPreview(enc("tab\there — ünïcode 🎉"))).toBe("tab\there — ünïcode 🎉");
  });

  it("refuses bytes that aren't text", () => {
    expect(decodeTextPreview(new Uint8Array([0xff, 0xfe, 0x00, 0x41]))).toBeNull();
    expect(decodeTextPreview(enc("PK\u0003\u0004"))).toBeNull();
    expect(decodeTextPreview(enc("a\u0000b"))).toBeNull();
  });
});

describe("textPreviewHead", () => {
  it("cuts after the given number of lines", () => {
    expect(textPreviewHead("1\n2\n3", 2)).toEqual({ head: "1\n2", truncated: true });
    expect(textPreviewHead("1\n2", 2)).toEqual({ head: "1\n2", truncated: false });
    expect(textPreviewHead("1", 5)).toEqual({ head: "1", truncated: false });
  });
});
