import { describe, expect, it } from "vitest";
import { insertSpoken } from "./useVoiceInput";

describe("placing spoken text", () => {
  it("spaces it from the words on both sides and leaves the caret after it", () => {
    expect(insertSpoken("abre hoje", 4, 4, " o eagle ")).toEqual({ text: "abre o eagle hoje", caret: 12 });
    expect(insertSpoken("abre agora", 5, 5, "o eagle")).toEqual({ text: "abre o eagle agora", caret: 13 });
  });
  it("replaces a selection and adds no stray spaces", () => {
    expect(insertSpoken("", 0, 0, "oi").text).toBe("oi");
    expect(insertSpoken("fecha isso.", 6, 10, "o eagle").text).toBe("fecha o eagle.");
  });
});
