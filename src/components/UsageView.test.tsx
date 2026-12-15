// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import * as ipc from "../ipc";
import { UsageView } from "./UsageView";
import { usageSummary } from "../planUsage";

vi.mock("../ipc", () => ({ planUsage: vi.fn(), profilesList: vi.fn(async () => []) }));
afterEach(cleanup);

const now = Date.UTC(2026, 11, 12, 12) / 1000;
const plans: ipc.PlanUsage[] = [
  {
    agent: "claude",
    profile: "default",
    plan: "default_claude_pro",
    credits: null,
    observed: now - 300,
    windows: [
      { label: "5h", used_percent: 33, resets_at: now + 2 * 3600 + 49 * 60 },
      { label: "7d", used_percent: 15, resets_at: now + 5 * 86400 },
    ],
  },
  {
    agent: "codex",
    profile: "default",
    plan: "plus",
    credits: 12.5,
    observed: now - 7200,
    windows: [
      { label: "5h", used_percent: 17, resets_at: now - 60 },
      { label: "7d", used_percent: 3, resets_at: now + 86400 },
    ],
  },
];

it("shows each window's use and renewal, never money", async () => {
  vi.useFakeTimers({ now: now * 1000, toFake: ["Date"] });
  vi.mocked(ipc.planUsage).mockResolvedValue(plans);
  render(<UsageView />);
  expect(await screen.findByText("33% usado")).toBeTruthy();
  expect(screen.getByText("renova em 2h 49m")).toBeTruthy();
  // A window past its reset started over: its old number is not shown.
  expect(screen.getByText("renovou")).toBeTruthy();
  expect(screen.queryByText("17% usado")).toBeNull();
  expect(document.body.textContent).not.toMatch(/\$|US/);
  vi.useRealTimers();
});

it("sums up each agent by its most used window", () => {
  expect(usageSummary(plans, (a) => a, "default", now * 1000)).toBe("claude 33% · codex 3%");
});
