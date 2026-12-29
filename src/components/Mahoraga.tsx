// Mahoraga, drawn: the eight-handled wheel behind a skull with wings where the
// eyes would be. The wheel carries the state — its colour, and how it turns.
// At icon sizes the face would be a smudge, so only the wheel is left.
import { useSyncExternalStore } from "react";
import { ASH_TONE_VARS, ashTone, type AshState } from "../ash";
import { documentVisible, watchVisibility } from "../documentVisibility";
import type { MascotProps } from "./Mascot";

const WHEEL = { cx: 32, cy: 19 };
const EIGHTHS = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4);

const point = (cx: number, cy: number, r: number, a: number) =>
  `${(cx + Math.cos(a) * r).toFixed(2)} ${(cy + Math.sin(a) * r).toFixed(2)}`;
const spokes = (cx: number, cy: number, from: number, to: number) =>
  EIGHTHS.map((a) => `M${point(cx, cy, from, a)}L${point(cx, cy, to, a)}`).join("");
/** Dots as zero-length round-capped strokes, so eight of them are one path. */
const dots = (r: number) =>
  EIGHTHS.map((a) => `M${point(WHEEL.cx, WHEEL.cy, r, a)}h.01`).join("");
const arcs = (r: number, from: number, to: number) =>
  [0, 1, 2]
    .map((k) => (k * 2 * Math.PI) / 3)
    .map((a) => `M${point(WHEEL.cx, WHEEL.cy, r, a + from)}A${r} ${r} 0 0 1 ${point(WHEEL.cx, WHEEL.cy, r, a + to)}`)
    .join("");

const ICON_WHEEL = spokes(21, 21, 0, 18.5);
const SPOKES = spokes(WHEEL.cx, WHEEL.cy, 3.5, 18);
const HANDLES = dots(18.6);
const RIVETS = dots(15.4);
const SPARKS = EIGHTHS.map((a) => a + Math.PI / 8)
  .map((a) => `M${point(WHEEL.cx, WHEEL.cy, 20, a)}L${point(WHEEL.cx, WHEEL.cy, 24, a)}`)
  .join("");
const TRAIL = arcs(22.5, 0, 1.25);
const TRAIL_OUTER = arcs(25.6, 0.7, 1.5);

const WING =
  "M28.5 42.5C25 32 15 24 1.5 17.5C2 21 3.2 23.6 5 25.8C3.6 25.6 2.6 25.3 1.4 24.8C2.4 28.6 4.6 31.2 7.6 33C6.2 33.1 5 33 3.8 32.7C6 36.4 9 38.4 12.6 39.2C11.4 39.8 10.2 40.1 8.8 40.2C14 44.4 21.5 45.4 28.5 42.5Z";
const WING_COVER =
  "M28.5 42.5C26.4 35.6 21.6 30.4 14.6 26.8C15 29 15.8 30.6 17 32C16 32 15.2 31.8 14.4 31.5C15.4 34 17 35.7 19.2 36.8C18.2 37 17.4 37 16.4 36.8C19 40.6 23.4 42.8 28.5 42.5Z";
const WING_LOWER =
  "M28.5 43.5C21 43 14 45 7.5 51.6C10.4 52 12.6 51.6 14.8 50.6C14.2 52.2 13.4 53.4 12.2 54.6C18.6 54.4 25.4 51 28.5 43.5Z";
const WING_VEINS =
  "M14 30.4C10 28.4 7.4 27 5 25.8M16.4 36C13 34.8 10.4 34 7.6 33M18.6 40.2C16.4 39.9 14.6 39.6 12.6 39.2M24 46C20.6 47 17.6 48.6 14.8 50.6";
const SKULL =
  "M32 25.6C25 25.6 21.4 30.5 21.4 37C21.4 41 20.4 44 20.6 48C20.9 54 25.4 59 32 59C38.6 59 43.1 54 43.4 48C43.6 44 42.6 41 42.6 37C42.6 30.5 39 25.6 32 25.6Z";
const SKULL_SHADE =
  "M35 26.4C39.4 28 42 32 42 37C42 41 43 44 42.8 48C42.5 53.4 38.6 57.8 33.4 58.4C38 55 39.6 50 39 44C38.4 38 38.6 31 35 26.4Z";
const SHOULDERS = "M5 63.4C6.4 56 14 54.6 22 51.4H42C50 54.6 57.6 56 59 63.4Z";
const MUSCLES =
  "M14 63C14.4 60.8 15.4 59.2 17 58M50 63C49.6 60.8 48.6 59.2 47 58M22.4 56.2C24 59 27 61.6 30.6 62.4M41.6 56.2C40 59 37 61.6 33.4 62.4";
const TAIL = "M40 31C49 30 58 36 57 44C56.4 48.5 58 51 61.5 50";

/** Gaps between `count` teeth, top to bottom. */
const teeth = (count: number, top: number, bottom: number) =>
  Array.from({ length: count - 1 }, (_, i) => `M${(24 + (16 * (i + 1)) / count).toFixed(1)} ${top}V${bottom}`).join("");

/** The wheel's colour. At rest it is gold, and a call for the user is its own
 *  hot orange: `warn` is close enough to gold to be missed. */
function wheelColour({ state, tone, hue }: Pick<MascotProps, "state" | "tone" | "hue">): string {
  if (hue) return hue;
  if (state === "needs") return "var(--mh-hot)";
  if (state === "idle") return "var(--mh-gold)";
  return ASH_TONE_VARS[tone ?? ashTone(state)];
}

function Mouth({ state, detail, line }: { state: AshState; detail: boolean; line: number }) {
  if (state === "sleeping") {
    return (
      <path d="M25 50.4Q32 52.8 39 50.4" fill="none" stroke="var(--mh-ink)" strokeWidth={line + 0.4} strokeLinecap="round" />
    );
  }
  const count = detail ? 7 : 3;
  const gap = { stroke: "var(--mh-ink)", strokeWidth: detail ? 0.8 : 1.2 };
  if (state === "needs" || state === "celebrating") {
    return (
      <>
        <path d="M22.4 46.4Q32 47.8 41.6 46.4Q41 58 32 58.6Q23 58 22.4 46.4Z" fill="var(--mh-mouth)" stroke="var(--mh-ink)" strokeWidth={line} />
        <path d="M23.4 47Q32 48.2 40.6 47L40 50.4Q32 51.6 24 50.4Z" fill="var(--mh-tooth)" />
        <path d={teeth(count, 47.6, 50.9)} {...gap} />
        <path d="M25 54.4Q32 52.8 39 54.4Q36.6 57.6 32 57.9Q27.4 57.6 25 54.4Z" fill="var(--mh-tooth)" />
        {detail && <path d="M28.6 53.9v3.2M32 53.6v4.1M35.4 53.9v3.2" {...gap} />}
      </>
    );
  }
  return (
    <>
      <path d="M22.8 47.6Q32 48.8 41.2 47.6Q40.2 55.2 32 55.6Q23.8 55.2 22.8 47.6Z" fill="var(--mh-tooth)" stroke="var(--mh-ink)" strokeWidth={line} />
      <path d={teeth(count, 48.4, 54.6)} {...gap} />
      {detail && <path d="M23.6 51.4Q32 52.5 40.4 51.4" fill="none" {...gap} />}
    </>
  );
}

function Wing({ detail, outline }: { detail: boolean; outline: object }) {
  return (
    <g className="mh-wing">
      <g className="mh-wing-pose">
        <path d={WING_LOWER} fill="var(--mh-bone-2)" {...outline} />
        <path d={WING} fill="var(--mh-bone)" {...outline} />
        {detail && (
          <>
            <path d={WING_VEINS} fill="none" stroke="var(--mh-shade)" strokeWidth={0.9} strokeLinecap="round" />
            <path d={WING_COVER} fill="var(--mh-tooth)" stroke="var(--mh-ink)" strokeWidth={0.8} strokeLinejoin="round" />
          </>
        )}
      </g>
    </g>
  );
}

export function Mahoraga({ state, size = 24, tone, hue, title, className }: MascotProps) {
  const visible = useSyncExternalStore(watchVisibility, documentVisible, () => true);
  const icon = size <= 24;
  const detail = size > 32;
  const line = detail ? 1.15 : 1.7;
  const outline = { stroke: "var(--mh-ink)", strokeWidth: line, strokeLinejoin: "round" as const };
  const { cx, cy } = WHEEL;

  return (
    <svg
      viewBox={icon ? "0 0 42 42" : "0 0 64 64"}
      width={size}
      height={size}
      // Same rule as Ash: nothing moves in a window nobody can see.
      className={`mh mh-${state}${icon ? " mh-icon" : ""}${visible ? " mh-live" : ""}${className ? ` ${className}` : ""}`}
      style={{ color: wheelColour({ state, tone, hue }) }}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      {icon ? (
        <g stroke="currentColor" strokeLinecap="round" fill="none">
          <circle cx={21} cy={21} r={12} strokeWidth={4} />
          <path d={ICON_WHEEL} strokeWidth={3.6} />
        </g>
      ) : (
        <>
          {state === "done" && (
            <circle className="mh-flash" cx={cx} cy={cy} r={17} fill="none" stroke="currentColor" strokeWidth={2} />
          )}
          {state === "celebrating" && (
            <path className="mh-flash" d={SPARKS} stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
          )}
          {state === "needs" && (
            <g className="mh-trail" fill="none" stroke="currentColor" strokeLinecap="round">
              <path d={TRAIL} strokeWidth={detail ? 1.6 : 2.4} opacity={0.8} />
              {detail && <path d={TRAIL_OUTER} opacity={0.45} />}
            </g>
          )}
          <g className="mh-wheel" fill="none" strokeLinecap="round">
            {detail && (
              <g stroke="var(--mh-ink)">
                <circle cx={cx} cy={cy} r={12.6} strokeWidth={5.4} />
                <path d={SPOKES} strokeWidth={4.2} />
                <path d={HANDLES} strokeWidth={5.8} />
              </g>
            )}
            <g stroke="currentColor">
              <path d={SPOKES} strokeWidth={detail ? 2 : 2.8} />
              <circle cx={cx} cy={cy} r={12.6} strokeWidth={detail ? 3.2 : 3.4} />
              <path d={HANDLES} strokeWidth={3.8} />
            </g>
            {detail && (
              <g stroke="var(--mh-ink)">
                <circle cx={cx} cy={cy} r={12.6} strokeWidth={0.7} opacity={0.55} />
                <path d={RIVETS} strokeWidth={1.4} opacity={0.6} />
              </g>
            )}
            <circle cx={cx} cy={cy} r={3.9} fill="currentColor" />
            {detail && <circle cx={cx} cy={cy} r={1.7} fill="var(--mh-ink)" />}
          </g>
          <g className="mh-body">
            {detail && (
              <g fill="none" strokeLinecap="round">
                <path d={TAIL} stroke="var(--mh-ink)" strokeWidth={4.4} />
                <path d={TAIL} stroke="var(--mh-bone-2)" strokeWidth={2.4} strokeDasharray="2.6 1.3" />
              </g>
            )}
            <path d={SHOULDERS} fill="var(--mh-bone-2)" {...outline} />
            {detail && <path d={MUSCLES} fill="none" stroke="var(--mh-shade)" strokeLinecap="round" />}
            <path d={SKULL} fill="var(--mh-bone)" {...outline} />
            {detail && (
              <>
                <path d={SKULL_SHADE} fill="var(--mh-bone-2)" opacity={0.75} />
                <path d="M32 26.4L30.9 31.4L32 37L33.1 31.4Z" fill="var(--mh-shade)" />
                <path d="M30.6 43.4l-.8 2M33.4 43.4l.8 2" stroke="var(--mh-ink)" strokeWidth={1.1} strokeLinecap="round" />
              </>
            )}
            <g className="mh-jaw">
              <Mouth state={state} detail={detail} line={line} />
            </g>
            <ellipse cx={26.6} cy={42} rx={3.4} ry={2.5} fill="var(--mh-ink)" />
            <ellipse cx={37.4} cy={42} rx={3.4} ry={2.5} fill="var(--mh-ink)" />
            <Wing detail={detail} outline={outline} />
            <g transform="matrix(-1 0 0 1 64 0)">
              <Wing detail={detail} outline={outline} />
            </g>
          </g>
        </>
      )}
    </svg>
  );
}
