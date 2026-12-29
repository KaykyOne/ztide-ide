// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("./host", async (original) => ({ ...(await original<object>()), invoke }));
vi.mock("./ipc", async (original) => ({
  ...(await original<object>()),
  fsReadFile: vi.fn(),
  gitRepoStatus: vi.fn(),
  brainCallSpawn: vi.fn(),
  brainKill: vi.fn(async () => {}),
}));
import * as ipc from "./ipc";
import {
  branchForTask,
  claimTask,
  DEVBRAIN_CANCELLED,
  detectSlug,
  devbrainRuns,
  finishRun,
  needsPlan,
  planTask,
  runnerId,
  slugFromInstructions,
  startBlocker,
  startDevbrain,
  taskBrief,
  trackRun,
  type DevbrainRun,
  type DevbrainTask,
} from "./devbrain";

const task = (patch: Partial<DevbrainTask> = {}): DevbrainTask => ({
  id: "aaaa1111-0000-0000-0000-000000000000",
  project: "loja",
  title: "Corrigir a emissão",
  prompt: "Faça X",
  agent: "claude",
  branchMode: "new",
  branch: null,
  baseBranch: null,
  status: "queued",
  runner: null,
  resultBranch: null,
  summary: null,
  error: null,
  cancelRequested: false,
  attachments: [],
  planModel: null,
  execModel: null,
  planFirst: false,
  ...patch,
});
const run: DevbrainRun = {
  taskId: "t1", projectId: "p", slug: "loja", title: "T", repo: "/r/loja", branch: "tarefa/x", path: "/r/loja-wt-x",
};

/** A hub with one queue, following the real rules: claim takes the first. */
function hub(queue: DevbrainTask[]) {
  const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
  invoke.mockImplementation(async (_cmd: string, call: (typeof calls)[number]) => {
    calls.push(call);
    if (call.method === "GET") return { tasks: queue };
    const id = call.path.split("/").pop();
    if (call.body?.command === "up") {
      const i = queue.findIndex((t) => t.id === id);
      [queue[i - 1], queue[i]] = [queue[i], queue[i - 1]];
      return {};
    }
    if (call.path === "/api/tasks/claim") return { task: queue.find((t) => t.status === "queued") ?? null };
    return { cancelRequested: false };
  });
  return calls;
}

beforeEach(() => {
  localStorage.clear();
  invoke.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("project link", () => {
  it("reads the slug DevBrain writes into AGENTS.md", async () => {
    expect(slugFromInstructions("- **Projeto no DevBrain:** `minha-loja`")).toBe("minha-loja");
    expect(slugFromInstructions('use project: "outra"')).toBe("outra");
    expect(slugFromInstructions("nada aqui")).toBeNull();
    vi.mocked(ipc.fsReadFile).mockImplementation(async (path) => {
      if (path !== "/b/CLAUDE.md") throw new Error("não existe");
      return new TextEncoder().encode("Projeto no DevBrain: `loja`");
    });
    expect(await detectSlug(["/a", "/b"])).toBe("loja");
    expect(await detectSlug(["/a"])).toBeNull();
  });
});

describe("claiming", () => {
  it("moves the chosen task to the front, then claims it", async () => {
    const calls = hub([task({ id: "a" }), task({ id: "b" }), task({ id: "c" })]);
    expect((await claimTask("c", "loja")).id).toBe("c");
    expect(calls.map((c) => c.body?.command ?? c.path)).toEqual([
      "/api/tasks?projects=loja", "up", "up", "/api/tasks/claim",
    ]);
    expect(calls.at(-1)?.body).toEqual({ runner: runnerId(), projects: ["loja"] });
  });

  it("puts back a task it took by mistake", async () => {
    const calls = hub([task({ id: "a" })]);
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd, call) =>
      call.path === "/api/tasks/claim" ? { task: task({ id: "z" }) } : base(cmd, call));
    await expect(claimTask("a", "loja")).rejects.toThrow("fila mudou");
    expect(calls.slice(-2).map((c) => [c.path, c.body?.status ?? c.body?.command])).toEqual([
      ["/api/tasks/z", "cancelled"], ["/api/tasks/z", "retry"],
    ]);
  });

  it("refuses without touching the queue when the branch is busy or the task is another runner's", async () => {
    const queued = task({ id: "a", branch: "feat/x" });
    const calls = hub([task({ id: "r", status: "running", resultBranch: "feat/x" }), queued]);
    await expect(claimTask("a", "loja")).rejects.toThrow("branch");
    expect(calls).toHaveLength(1);
    expect(startBlocker(task({ runner: "outra" }), [])).toMatch(/outro programa/);
    expect(startBlocker(task({ runner: runnerId() }), [])).toBeNull();
  });
});

describe("what the agent gets", () => {
  it("names a branch from the title, and respects one already set", () => {
    expect(branchForTask(task())).toBe("tarefa/corrigir-a-emissao-aaaa");
    expect(branchForTask(task({ branch: "feat/y" }))).toBe("feat/y");
    expect(branchForTask(task({ branch: "feat/y", resultBranch: "feat/z" }))).toBe("feat/z");
  });

  it("carries the request, the hub project, attachments and an earlier conversation", () => {
    const first = taskBrief(task(), "b", ["/tmp/print.png"]);
    expect(first).toContain("Faça X");
    expect(first).toContain('project: "loja"');
    expect(first).toContain("/tmp/print.png");
    expect(first).not.toContain("Conversa até aqui");
    expect(first).not.toContain("Plano de implementação");
    expect(taskBrief(task(), "b", [], "1. Mudar Z")).toContain("1. Mudar Z");
    const again = taskBrief(
      task({
        messages: [
          { id: "1", role: "agent", content: "Fiz", createdAt: "" },
          { id: "2", role: "user", content: "Falta Y", createdAt: "" },
        ],
      }), "b", []);
    expect(again).toContain("Falta Y");
  });
});

describe("planning", () => {
  const answer = (result: object) =>
    vi.mocked(ipc.brainCallSpawn).mockImplementation(async (_id, _opts, onData) => {
      onData({ kind: "line", text: JSON.stringify({ type: "result", ...result }) } as never);
      onData({ kind: "exit", code: 0 } as never);
    });

  it("is only for a first run that has no plan yet", () => {
    expect(needsPlan(task())).toBe(false);
    expect(needsPlan(task({ planFirst: true }))).toBe(true);
    expect(needsPlan(task({ planFirst: true, plan: "x" }))).toBe(false);
    const messages = [{ id: "1", role: "agent" as const, content: "Fiz", createdAt: "" }];
    expect(needsPlan(task({ planFirst: true, messages }))).toBe(false);
  });

  it("runs the planning model in the worktree without write tools and returns the plan", async () => {
    answer({ subtype: "success", result: "1. Mudar X" });
    expect(await planTask(task({ planModel: "opus" }), "/wt", ["/a/1/p.png"])).toBe("1. Mudar X");
    const { args, cwd } = vi.mocked(ipc.brainCallSpawn).mock.lastCall![1];
    expect(cwd).toBe("/wt");
    expect(args.join(" ")).toContain("--add-dir /a/1 --model opus");
    expect(args.slice(args.indexOf("--disallowedTools"))).toEqual(expect.arrayContaining(["Edit", "Write", "Bash"]));
    expect(args.at(-1)).toContain("Não altere nenhum arquivo");
    await planTask(task({ agent: "codex", planModel: "gpt-x" }), "/wt", []).catch(() => {});
    expect(vi.mocked(ipc.brainCallSpawn).mock.lastCall![1].args.join(" ")).toContain("-m gpt-x -s read-only");
  });

  it("fails when there is no plan, and stops when the task is ended", async () => {
    answer({ subtype: "success", is_error: true, result: "sem limite" });
    await expect(planTask(task(), "/wt", [])).rejects.toThrow("sem limite");
    vi.mocked(ipc.brainCallSpawn).mockResolvedValue(undefined);
    const id = task().id;
    trackRun({ ...run, taskId: id, path: "" });
    const planning = planTask(task(), "/wt", []);
    const ended = expect(planning).rejects.toThrow("encerrada");
    await new Promise((r) => setTimeout(r));
    invoke.mockResolvedValue({});
    await finishRun(id, "cancelled", "");
    await ended;
  });
});

describe("a running task", () => {
  const clear = async () => {
    for (const r of [...devbrainRuns()]) {
      invoke.mockResolvedValue({});
      await finishRun(r.taskId, "cancelled", "");
    }
  };
  beforeEach(() => {
    vi.mocked(ipc.gitRepoStatus).mockRejectedValue(new Error("x"));
  });
  afterEach(clear);

  it("reports the branch, session and summary, and stays if the hub is unreachable", async () => {
    vi.mocked(ipc.gitRepoStatus).mockResolvedValue({
      branch: "tarefa/x", staged: [], unstaged: [], untracked: [], conflicted: [],
    } as unknown as ipc.RepoStatus);
    trackRun({ ...run, sessionId: "s1" });
    invoke.mockRejectedValueOnce(new Error("sem rede"));
    await expect(finishRun("t1", "done", "Feito")).rejects.toThrow("sem rede");
    expect(devbrainRuns()).toHaveLength(1);
    invoke.mockResolvedValueOnce({});
    await finishRun("t1", "done", "Feito");
    expect(invoke.mock.lastCall?.[1]).toMatchObject({
      method: "PATCH", path: "/api/tasks/t1",
      body: {
        runner: runnerId(), status: "done", summary: "Feito", sessionId: "s1",
        resultBranch: "tarefa/x", committed: true,
        changedRepositories: [{ path: "loja", branch: "tarefa/x" }],
      },
    });
    expect(devbrainRuns()).toHaveLength(0);
  });

  it("is kept alive, and stopped when the hub asks", async () => {
    vi.useFakeTimers();
    trackRun(run);
    invoke.mockResolvedValue({ cancelRequested: false });
    const notify = vi.fn();
    const cancelled = vi.fn();
    window.addEventListener(DEVBRAIN_CANCELLED, cancelled);
    const stop = startDevbrain(notify);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(cancelled).not.toHaveBeenCalled();
    invoke.mockResolvedValue({ cancelRequested: true });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(invoke.mock.lastCall?.[1].body.status).toBe("cancelled");
    expect(devbrainRuns()).toHaveLength(0);
    stop();
    window.removeEventListener(DEVBRAIN_CANCELLED, cancelled);
  });

  it("survives being offline, and is dropped once the hub says it ended", async () => {
    vi.useFakeTimers();
    trackRun(run);
    invoke.mockRejectedValue(new Error("sem rede"));
    const notify = vi.fn();
    const stop = startDevbrain(notify);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(devbrainRuns()).toHaveLength(1);
    invoke.mockImplementation(async (_c, call) => {
      if (call.method === "GET") return { task: task({ id: "t1", status: "failed" }) };
      throw new Error("409");
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(devbrainRuns()).toHaveLength(0);
    expect(notify).toHaveBeenCalledOnce();
    stop();
  });
});
