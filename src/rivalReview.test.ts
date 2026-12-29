import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./ipc", async (original) => ({
  ...(await original<typeof import("./ipc")>()),
  brainCallSpawn: vi.fn(),
  brainKill: vi.fn(async () => {}),
}));

import * as ipc from "./ipc";
import { agentCliFor } from "./projects";
import { assertRivalAnswers, rivalOf } from "./rivalReview";

const claude = agentCliFor("claude")!;
const NOW = 1_800_000_000_000;
const answers = (over: object) =>
  vi.mocked(ipc.brainCallSpawn).mockImplementation(async (_id, _opts, onData) => {
    queueMicrotask(() => {
      onData({ kind: "line", text: JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "OK", ...over }) });
      onData({ kind: "exit", code: 0 });
    });
  });
const ask = (plan: ipc.PlanUsage | null = null) => assertRivalAnswers(claude, [["A", "b"]], "/r", plan, NOW);

beforeEach(() => vi.clearAllMocks());

describe("the rival", () => {
  it("is always the other one, whatever flags the chat was opened with", () => {
    expect(rivalOf("claude --model opus")).toBe("codex");
    expect(rivalOf("codex")).toBe("claude");
    expect(() => rivalOf("aider")).toThrow("rival");
    expect(() => rivalOf(undefined)).toThrow("rival");
  });

  it("opens when it answers, asked under the account the chat will use", async () => {
    answers({});
    await expect(ask()).resolves.toBeUndefined();
    expect(vi.mocked(ipc.brainCallSpawn).mock.calls[0][1]).toMatchObject({ command: claude.bin, cwd: "/r", env: [["A", "b"]] });
  });

  it("says to wait for the limits, and when they return if known", async () => {
    answers({ is_error: true, result: "You've hit your usage limit" });
    await expect(ask()).rejects.toThrow("Claude Code agora, tem que esperar os limites voltarem. Avise");
    const plan = {
      windows: [
        { label: "5h", used_percent: 97, resets_at: NOW / 1000 + 7200 },
        { label: "7d", used_percent: 20, resets_at: NOW / 1000 + 90000 },
      ],
    } as ipc.PlanUsage;
    await expect(ask(plan)).rejects.toThrow("voltarem (5 horas: renova em 2h 0m)");
  });

  it("does not call another failure a limit", async () => {
    answers({ is_error: true, result: "boom" });
    await expect(ask()).resolves.toBeUndefined();
  });
});
