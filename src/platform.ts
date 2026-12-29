/** True on macOS. The one place that asks the platform, so a shortcut, a
 *  titlebar and a hint layer can't disagree about which machine they're on. */
export const IS_MAC =
  typeof navigator !== "undefined" &&
  navigator.platform.toUpperCase().includes("MAC");

/** The desktop app on Linux, whose window has no frame: ztide draws the title
 *  bar, the window buttons and the menu. False in a browser (the portal). */
export const ownsWindowFrame = (): boolean =>
  typeof window !== "undefined" &&
  "__TAURI_INTERNALS__" in window &&
  navigator.platform.toUpperCase().includes("LINUX");
