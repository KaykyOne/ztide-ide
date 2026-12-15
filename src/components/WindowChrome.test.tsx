// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const win = vi.hoisted(() => ({
  minimize: vi.fn(async () => {}),
  toggleMaximize: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
  isMaximized: vi.fn(async () => true),
  onResized: vi.fn(async () => () => {}),
}));
const emit = vi.hoisted(() => vi.fn(async () => {}));
const platform = vi.hoisted(() => ({ own: true }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => win }));
vi.mock("@tauri-apps/api/event", () => ({ emit }));
vi.mock("../platform", async (original) => ({
  ...(await original<object>()),
  ownsWindowFrame: () => platform.own,
}));
import { AppMenuButton, WindowControls } from "./WindowChrome";

beforeEach(() => {
  platform.own = true;
  vi.clearAllMocks();
});
afterEach(cleanup);

it("stands in for the frame: minimise, maximise or restore, close", async () => {
  render(<WindowControls />);
  fireEvent.click(await screen.findByLabelText("Restore"));
  fireEvent.click(screen.getByLabelText("Minimize"));
  fireEvent.click(screen.getByLabelText("Close"));
  expect(win.toggleMaximize).toHaveBeenCalledOnce();
  expect(win.minimize).toHaveBeenCalledOnce();
  expect(win.close).toHaveBeenCalledOnce();
});

it("answers a menu row with the event the native menu sends", () => {
  render(<AppMenuButton />);
  fireEvent.click(screen.getByLabelText("Menu"));
  fireEvent.click(screen.getByText("Settings…"));
  expect(emit).toHaveBeenCalledWith("menu", "settings");
});

it("draws nothing where the system has its own frame", () => {
  platform.own = false;
  const { container } = render(<><AppMenuButton /><WindowControls /></>);
  expect(container.innerHTML).toBe("");
});
