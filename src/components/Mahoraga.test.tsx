// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ASH_STATES } from "../ash";
import { Mascot, type MascotProps } from "./Mascot";

const draw = (props: Omit<MascotProps, "as">) => renderToStaticMarkup(<Mascot as="mahoraga" {...props} />);

describe("Mahoraga", () => {
  it("draws every state at every size the app uses", () => {
    for (const state of ASH_STATES)
      for (const size of [16, 20, 26, 30, 54, 72]) {
        const svg = draw({ state, size });
        expect(svg).toContain(`mh-${state}`);
        expect(svg).not.toMatch(/NaN|undefined/);
      }
  });

  it("is only the wheel at icon sizes", () => {
    expect(draw({ state: "idle", size: 20 })).not.toContain("mh-body");
    expect(draw({ state: "idle", size: 26 })).toContain("mh-body");
  });

  it("never lets a call for the user look like rest", () => {
    // Callers pass `warn` along with `needs`, and warn is close to the gold.
    expect(draw({ state: "needs", tone: "warn", size: 54 })).toContain("--mh-hot");
    expect(draw({ state: "idle", size: 54 })).toContain("--mh-gold");
  });

  it("keeps an agent's own colour and a lifecycle's tone", () => {
    expect(draw({ state: "needs", hue: "#123456" })).toContain("#123456");
    expect(draw({ state: "sleeping", tone: "warn" })).toContain("var(--warn)");
  });
});
