// What a window frame and a menu bar would give, for the platform where ztide
// has neither (see ownsWindowFrame): the menu button on the left of the title
// bar and minimise, maximise and close on its right. Both render nothing
// elsewhere.
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emit } from "@tauri-apps/api/event";
import { ownsWindowFrame } from "../platform";
import { format, type ShortcutId } from "../shortcuts";
import { getSettings, updateSettings } from "../settings";
import { ContextMenu, useContextMenu, type MenuItem } from "./ContextMenu";
import { CloseIcon } from "./icons";
import { Button } from "./ui";

/** A row that does what the native menu's row does: App.tsx answers "menu". */
const row = (id: string, label: string, chord?: ShortcutId): MenuItem => ({
  label,
  hint: chord ? format(chord) : undefined,
  onClick: () => void emit("menu", id),
});
const bound = (id: ShortcutId, label: string) => row(id, label, id);
const separator: MenuItem = { separator: true };

const appMenu = (): MenuItem[] => [
  {
    label: "File",
    submenu: [
      bound("new-project", "New Project…"),
      bound("open-project", "Open Project…"),
      bound("manage-projects", "Manage Projects…"),
      row("save-project", "Save Project As…"),
      separator,
      bound("open-workspace", "Open Workspace…"),
      bound("save-workspace", "Save Workspace As…"),
    ],
  },
  {
    label: "Go",
    submenu: [
      bound("quick-open", "Quick Open File…"),
      bound("find-in-files", "Find in Files…"),
      bound("spot-search", "SpotSearch Everything…"),
    ],
  },
  {
    label: "Tabs",
    submenu: [
      bound("new-launcher", "New…"),
      bound("new-agent-workspace", "New Agent in Workspace…"),
      bound("new-terminal", "New Terminal"),
      bound("close-tab", "Close Tab"),
      separator,
      bound("next-tab", "Next Tab"),
      bound("prev-tab", "Previous Tab"),
      separator,
      bound("close-project", "Close Project"),
      bound("next-project", "Next Project"),
      bound("prev-project", "Previous Project"),
      separator,
      bound("toggle-sidebar", "Toggle Sidebar"),
      bound("toggle-zen", "Focus Mode"),
    ],
  },
  separator,
  {
    label: "Auto Save",
    checked: getSettings().autoSave !== "off",
    onClick: () =>
      void updateSettings({ autoSave: getSettings().autoSave === "off" ? "afterDelay" : "off" }),
  },
  bound("settings", "Settings…"),
  bound("help", "ztide Help"),
  row("install-cli", "Install 'canopy' Command…"),
  row("about", "About ztide"),
  separator,
  { label: "Quit", onClick: () => void getCurrentWindow().close() },
  bound("quit-stop-all", "Quit and Stop All…"),
];

export function AppMenuButton() {
  const menu = useContextMenu();
  if (!ownsWindowFrame()) return null;
  return (
    <>
      <Button
        icon
        className="titlebar-menu"
        title="Menu"
        aria-label="Menu"
        aria-haspopup="menu"
        onClick={(e) => menu.open(e, appMenu())}
      >
        <svg width="15" height="15" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <path d="M2 4.5h12M2 8h12M2 11.5h12" />
        </svg>
      </Button>
      {menu.menu && (
        <ContextMenu x={menu.menu.x} y={menu.menu.y} items={menu.menu.items} onClose={menu.close} />
      )}
    </>
  );
}

export function WindowControls() {
  const own = ownsWindowFrame();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!own) return;
    const win = getCurrentWindow();
    let live = true;
    const sync = () => void win.isMaximized().then((now) => live && setMaximized(now), () => {});
    sync();
    const off = win.onResized(sync);
    return () => {
      live = false;
      void off.then((stop) => stop(), () => {});
    };
  }, [own]);
  if (!own) return null;
  const win = getCurrentWindow();
  return (
    <div className="window-controls">
      <button title="Minimize" aria-label="Minimize" onClick={() => void win.minimize()}>
        <svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" aria-hidden="true">
          <path d="M1.5 6.5h9" />
        </svg>
      </button>
      <button
        title={maximized ? "Restore" : "Maximize"}
        aria-label={maximized ? "Restore" : "Maximize"}
        onClick={() => void win.toggleMaximize()}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true">
          {maximized ? <path d="M1.5 3.5h7v7h-7zM3.5 3.5v-2h7v7h-2" /> : <path d="M1.5 1.5h9v9h-9z" />}
        </svg>
      </button>
      <button className="window-close" title="Close" aria-label="Close" onClick={() => void win.close()}>
        <CloseIcon size={14} />
      </button>
    </div>
  );
}
