import { describe, expect, it } from "vitest";
import { acceptsPastedImage, pastedImageTarget, resolveLocalImage } from "./pasteImage";

describe("pasteImage", () => {
  it("accepts markdown only", () => {
    expect(acceptsPastedImage("/a/b.md")).toBe(true);
    expect(acceptsPastedImage("/a/b.ts")).toBe(false);
  });
  it("saves next to the document under assets/", () => {
    const t = pastedImageTarget("/p/docs/guia.md", "image/png", new Date(2026, 11, 14, 9, 5, 7));
    expect(t.relPath).toBe("assets/guia-20261214-090507.png");
    expect(t.absPath).toBe("/p/docs/assets/guia-20261214-090507.png");
  });
  it("resolves relative image sources against the document", () => {
    expect(resolveLocalImage("/p/docs/a.md", "assets/x.png")).toBe("/p/docs/assets/x.png");
    expect(resolveLocalImage("/p/docs/a.md", "../img/y%20z.png")).toBe("/p/img/y z.png");
    expect(resolveLocalImage("/p/docs/a.md", "https://x/y.png")).toBeNull();
    expect(resolveLocalImage("/p/docs/a.md", "data:image/png;base64,AA")).toBeNull();
  });
});
