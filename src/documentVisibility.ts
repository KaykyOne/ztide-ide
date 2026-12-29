// Whether the window can be seen, as an external store for the mascots: an
// animation nobody is looking at still repaints. One listener for all of them.
const listeners = new Set<() => void>();
let watching = false;

export function watchVisibility(fn: () => void) {
  listeners.add(fn);
  if (!watching && typeof document !== "undefined") {
    watching = true;
    document.addEventListener("visibilitychange", () => {
      for (const l of [...listeners]) l();
    });
  }
  return () => {
    listeners.delete(fn);
  };
}

export const documentVisible = () => typeof document === "undefined" || !document.hidden;
