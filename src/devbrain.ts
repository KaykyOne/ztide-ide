// DevBrain: the user's own hub of project context and agent tasks. This module
// owns the connection state, which hub project each ztide project belongs to,
// and the tasks this machine is running: claiming one, keeping it alive while
// its terminal works, and reporting how it ended.
import { invoke } from "./host";
import * as ipc from "./ipc";
import { onAgentTurnEnd, onAgentTurnStart } from "./agentTurns";
import { agentCliFor } from "./projects";
import { brainLaunchEnv } from "./profiles";
import { BRAIN_DISALLOWED_TOOLS, brainArgs, STRUCTURED_RUNNERS } from "./structuredRunners";
import { StructuredRunCollector } from "./structuredEvents";
import type { Notify } from "./types";

// ---------- wire types ----------

export type DevbrainTaskStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface DevbrainTask {
  id: string;
  project: string;
  title: string;
  prompt: string;
  /** Registry id of the agent CLI that should run it. */
  agent: string;
  branchMode: "new" | "existing";
  branch: string | null;
  baseBranch: string | null;
  status: DevbrainTaskStatus;
  runner: string | null;
  resultBranch: string | null;
  summary: string | null;
  error: string | null;
  cancelRequested: boolean;
  attachments: { id: string; name: string; size: number }[];
  planModel: string | null;
  execModel: string | null;
  planFirst: boolean;
  /** Only in the detail and the claim, like `messages`. */
  plan?: string | null;
  messages?: { id: string; role: "user" | "agent" | "plan"; content: string; createdAt: string }[];
}

export interface DevbrainProject {
  slug: string;
  name: string;
  active: boolean;
}

export interface DevbrainSkill {
  slug: string;
  name: string;
  description: string;
  scope: "universal" | "library" | "project";
}

export interface DevbrainStatus {
  connected: boolean;
  url: string | null;
  insecure: boolean;
}

const tasksApi = <T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown) =>
  invoke<T>("devbrain_tasks", { method, path, body: body ?? null });

const read = <T>(tool: string, args: Record<string, unknown>) =>
  invoke<T>("devbrain_read", { tool, arguments: args });

export const devbrainStatus = () => invoke<DevbrainStatus>("devbrain_status");
export const devbrainConnect = (url: string, key: string) =>
  invoke<{ status: DevbrainStatus; warnings: string[] }>("devbrain_connect", { url, key });
export const devbrainDisconnect = () => invoke<string[]>("devbrain_disconnect");

export const listProjects = async () =>
  (await tasksApi<{ projects: DevbrainProject[] }>("GET", "/api/tasks/projects")).projects;
export const listTasks = async (slug: string) =>
  (await tasksApi<{ tasks: DevbrainTask[] }>("GET", `/api/tasks?projects=${slug}`)).tasks;
export const getTask = async (id: string) =>
  (await tasksApi<{ task: DevbrainTask }>("GET", `/api/tasks/${id}`)).task;
export interface NewTask {
  project: string;
  title: string;
  prompt: string;
  agent: string;
  branchMode: "new" | "existing";
  /** Empty with `new`: the name comes from the title when the task starts. */
  branch: string;
  /** Empty: the repository's current branch. */
  baseBranch: string;
  planFirst: boolean;
  /** Empty: the CLI's own default. */
  planModel: string;
  execModel: string;
  attachments: { name: string; mimeType: string; data: string }[];
}
export const createTask = async (task: NewTask) =>
  (await tasksApi<{ task: DevbrainTask }>("POST", "/api/tasks", task)).task;
export const codexModels = () => invoke<{ id: string; label: string }[]>("devbrain_codex_models");
export const taskCommand = (id: string, command: "cancel" | "retry" | "up" | "down") =>
  tasksApi<unknown>("POST", `/api/tasks/${id}`, { command });

export const listSkills = async (project: string) =>
  (await read<{ skills: DevbrainSkill[] }>("list_skills", { project })).skills;
export const readSkill = async (project: string, slug: string) =>
  (await read<{ content: string }>("get_skill", { project, slug })).content;
export const listContext = async (project: string) =>
  (await read<{ files: string[] }>("list_context_files", { project })).files;
export const readContext = async (project: string, path: string) => {
  return (await read<{ content: string }>("read_context_file", { project, path })).content;
};

// ---------- which hub project ----------

const LINKS_KEY = "ztide.devbrain.links";
export const SLUG = /^[a-z0-9][a-z0-9-]*$/;

const readJson = <T>(key: string, fallback: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
};

/** The slug DevBrain writes into the AGENTS.md of each code project. */
export function slugFromInstructions(text: string): string | null {
  return (
    text.match(/Projeto no DevBrain:\s*\**\s*`([a-z0-9][a-z0-9-]*)`/i)?.[1] ??
    text.match(/project:\s*"([a-z0-9][a-z0-9-]*)"/)?.[1] ??
    null
  );
}

export const linkedSlug = (projectId: string): string | null =>
  readJson<Record<string, string>>(LINKS_KEY, {})[projectId] ?? null;

export function linkProject(projectId: string, slug: string | null): void {
  const links = readJson<Record<string, string>>(LINKS_KEY, {});
  if (slug) links[projectId] = slug;
  else delete links[projectId];
  localStorage.setItem(LINKS_KEY, JSON.stringify(links));
}

export async function detectSlug(roots: string[]): Promise<string | null> {
  for (const root of roots)
    for (const name of ["AGENTS.md", "CLAUDE.md"]) {
      const bytes = await ipc.fsReadFile(`${root}/${name}`, 512 * 1024).catch(() => null);
      const slug = bytes && slugFromInstructions(new TextDecoder().decode(bytes));
      if (slug) return slug;
    }
  return null;
}

// ---------- starting ----------

/** This installation's name on the queue. Random, so nothing about the machine
 *  leaves it; stable, because the hub sends a follow-up back to its runner. */
export function runnerId(): string {
  const key = "ztide.devbrain.runner";
  let id = localStorage.getItem(key);
  if (!id) {
    id = `ztide-${crypto.randomUUID().slice(0, 8)}`;
    localStorage.setItem(key, id);
  }
  return id;
}

const branchesOf = (t: DevbrainTask) => [t.branch, t.resultBranch].filter(Boolean);

/** Why this queued task cannot start here, or null. Mirrors the hub's own
 *  rules, so the refusal comes before the queue is touched. */
export function startBlocker(task: DevbrainTask, all: DevbrainTask[]): string | null {
  if (task.status !== "queued") return "A tarefa não está mais na fila.";
  if (task.runner && task.runner !== runnerId())
    return "Esta conversa começou em outro programa ou máquina e só continua lá.";
  const mine = branchesOf(task);
  if (all.some((t) => t.status === "running" && branchesOf(t).some((b) => mine.includes(b))))
    return "Outra tarefa já está rodando nessa branch.";
  return null;
}

const MAX_MOVES = 60;

/** Take one chosen task. The hub only hands out the first of the queue, so the
 *  task is moved to the front and then claimed. */
export async function claimTask(id: string, slug: string): Promise<DevbrainTask> {
  const all = await listTasks(slug);
  const task = all.find((t) => t.id === id);
  if (!task) throw new Error("A tarefa não existe mais.");
  const blocked = startBlocker(task, all);
  if (blocked) throw new Error(blocked);
  const ahead = all.filter((t) => t.status === "queued").findIndex((t) => t.id === id);
  if (ahead > MAX_MOVES) throw new Error("Há tarefas demais na frente. Suba esta na fila pelo DevBrain.");
  for (let i = 0; i < ahead; i++) await taskCommand(id, "up");
  const runner = runnerId();
  const { task: claimed } = await tasksApi<{ task: DevbrainTask | null }>("POST", "/api/tasks/claim", {
    runner,
    projects: [slug],
  });
  if (!claimed) throw new Error("O DevBrain não liberou a tarefa. Confira se o projeto está ativo.");
  if (claimed.id !== id) {
    // The queue moved under us. Put back what we took by mistake.
    await tasksApi("PATCH", `/api/tasks/${claimed.id}`, {
      runner,
      status: "cancelled",
      error: "Reivindicada por engano; devolvida à fila.",
    });
    await taskCommand(claimed.id, "retry");
    throw new Error("A fila mudou enquanto a tarefa era iniciada. Tente de novo.");
  }
  return claimed;
}

export function branchForTask(task: DevbrainTask): string {
  if (task.resultBranch) return task.resultBranch;
  if (task.branch) return task.branch;
  const slug = task.title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 45)
    .replace(/-+$/, "");
  return `tarefa/${slug || "sem-titulo"}-${task.id.slice(0, 4)}`;
}

const MAX_HISTORY = 20_000;

/** What the agent is told. `files` are the attachments, already on disk. */
export function taskBrief(task: DevbrainTask, branch: string, files: string[], plan = ""): string {
  const talk = (task.messages ?? []).map(
    (m) => `### ${m.role === "user" ? "Usuário" : m.role === "plan" ? "Plano" : "Agente"}\n${m.content}`,
  );
  const history = talk.join("\n\n");
  return [
    `# Tarefa do DevBrain: ${task.title}`,
    `Projeto no DevBrain: \`${task.project}\`. Antes de mexer em qualquer coisa, carregue o contexto pelo MCP \`devbrain\` com project: "${task.project}": leia o README.md, o que ele marcar como obrigatório e as skills que combinem com a tarefa. Se o MCP não responder, pare e avise.`,
    `## Pedido\n\n${task.prompt}`,
    attachmentLines(files),
    plan ? `## Plano de implementação (siga-o)\n\n${plan}` : "",
    (task.messages ?? []).some((m) => m.role === "agent")
      ? `## Conversa até aqui\n\nEsta tarefa já foi executada antes nesta branch. Atenda a última mensagem do usuário.\n\n${history.length > MAX_HISTORY ? `…${history.slice(-MAX_HISTORY)}` : history}`
      : "",
    [
      "## Regras",
      "",
      `- Você está numa cópia separada do repositório, na branch \`${branch}\`. Trabalhe só aqui.`,
      "- Ao terminar, faça commit na branch. Não faça push nem abra PR.",
      "- Termine com um resumo curto do que foi feito: ele volta para o DevBrain.",
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

const attachmentLines = (files: string[]) =>
  files.length
    ? `## Anexos\n\nAbra todos antes de começar:\n\n${files.map((f) => `- ${f}`).join("\n")}`
    : "";

export function planBrief(task: DevbrainTask, files: string[]): string {
  return [
    `# Planejamento da tarefa: ${task.title}`,
    `Projeto no DevBrain: \`${task.project}\`. Se o MCP \`devbrain\` estiver disponível, carregue antes o contexto com project: "${task.project}" (README.md e o que ele marcar como obrigatório).`,
    `## Pedido\n\n${task.prompt}`,
    attachmentLines(files),
    [
      "## Regras",
      "",
      "- Não altere nenhum arquivo: só leia e investigue o código.",
      "- Ninguém pode responder perguntas agora. Na dúvida, decida e registre a decisão.",
      "- Produza um plano para outro agente executar: arquivos a alterar, passos em ordem, decisões, riscos e como validar.",
      "- Sua mensagem final deve ser o plano completo, em português, em Markdown.",
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** A task that still has to be planned: not a follow-up, not planned before. */
export const needsPlan = (task: DevbrainTask) =>
  task.planFirst && !task.plan && !(task.messages ?? []).some((m) => m.role === "agent");

// Just under the native ceiling, so the person gets a reason and not a dead process.
const PLAN_TIMEOUT_MS = 14 * 60_000;
const PLAN_TOOLS = ["list_context_files", "read_context_file", "list_skills", "get_skill"].map(
  (tool) => `mcp__devbrain__${tool}`,
);
const planners = new Map<string, AbortController>();

/** Have the planning model read the code and write the plan, changing nothing.
 *  Ending the run while it works stops it. */
export async function planTask(task: DevbrainTask, cwd: string, files: string[]): Promise<string> {
  const cli = agentCliFor(task.agent);
  const runner = cli && STRUCTURED_RUNNERS[cli.id];
  const prompt = planBrief(task, files);
  const launch = {
    bin: cli?.bin ?? "",
    policy: {
      systemPromptAppend: "",
      permissionMode: "",
      allowedTools: PLAN_TOOLS,
      disallowedTools: BRAIN_DISALLOWED_TOOLS,
      model: task.planModel ?? "",
      sessionId: "",
      cwd,
      authority: "read-only" as const,
    },
    // The sandboxed CLIs read everywhere; the others are told where the files are.
    additionalDirectories: [...new Set(files.map((f) => f.slice(0, f.lastIndexOf("/"))))],
  };
  const args = runner && (runner.planArgs?.(launch, prompt) ?? brainArgs(runner, launch, prompt));
  if (!cli || !args) throw new Error(`O ${cli?.name ?? task.agent} não tem modo de planejamento.`);
  const env = await brainLaunchEnv(cli.id);
  const stop = new AbortController();
  planners.set(task.id, stop);
  let timer = 0;
  const id = `devbrain-plan-${crypto.randomUUID()}`;
  const collector = new StructuredRunCollector(runner.dialect);
  const stderr: string[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      stop.signal.addEventListener("abort", () => reject(new Error("A tarefa foi encerrada durante o planejamento.")));
      timer = window.setTimeout(
        () => reject(new Error("O planejamento passou de 14 minutos e foi interrompido.")),
        PLAN_TIMEOUT_MS,
      );
      ipc
        .brainCallSpawn(id, { command: cli.bin, args, cwd, env, timeoutMs: PLAN_TIMEOUT_MS + 5_000 }, (out) => {
          if (out.kind === "line") {
            collector.handleLine(out.text);
            if (collector.summary.done) resolve();
          } else if (out.kind === "stderr") stderr.push(out.text);
          else resolve();
        })
        .catch(reject);
    });
  } finally {
    window.clearTimeout(timer);
    planners.delete(task.id);
    void ipc.brainKill(id).catch(() => {});
  }
  const { done, isError, errorMessage, text } = collector.summary;
  if (!done || isError || !text.trim())
    throw new Error(
      `O planejamento falhou: ${errorMessage || (isError && text) || stderr.join("\n").slice(-500) || "o agente não devolveu um plano"}`,
    );
  return text.trim().slice(0, 50_000);
}

export const saveAttachments = (task: DevbrainTask): Promise<string[]> =>
  Promise.all(
    task.attachments.map((a) =>
      invoke<string>("devbrain_attachment", { taskId: task.id, attachmentId: a.id, name: a.name }),
    ),
  );

// ---------- the tasks running here ----------

export interface DevbrainRun {
  taskId: string;
  projectId: string;
  slug: string;
  title: string;
  repo: string;
  branch: string;
  /** The checkout the agent works in; empty until its terminal opens. */
  path: string;
  /** What is happening before the terminal opens. */
  phase?: string;
  plan?: string;
  sessionId?: string;
  /** The agent's closing words, offered as the summary. */
  lastReply?: string;
}

const RUNS_KEY = "ztide.devbrain.runs";
const HEARTBEAT_MS = 30_000;
/** Fired when the hub asks for a running task to stop. */
export const DEVBRAIN_CANCELLED = "ztide:devbrain-cancelled";

let runs: readonly DevbrainRun[] | null = null;
const listeners = new Set<() => void>();

export const devbrainRuns = (): readonly DevbrainRun[] =>
  (runs ??= readJson<DevbrainRun[]>(RUNS_KEY, []));

export function subscribeRuns(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function setRuns(next: readonly DevbrainRun[]): void {
  runs = next;
  localStorage.setItem(RUNS_KEY, JSON.stringify(next));
  for (const cb of [...listeners]) cb();
}

export const trackRun = (run: DevbrainRun): void =>
  setRuns([...devbrainRuns().filter((r) => r.taskId !== run.taskId), run]);

export function updateRun(taskId: string, patch: Partial<DevbrainRun>): void {
  if (devbrainRuns().some((r) => r.taskId === taskId))
    setRuns(devbrainRuns().map((r) => (r.taskId === taskId ? { ...r, ...patch } : r)));
}

/** What the agent's terminal is called, and how it is found again. */
export const runTabTitle = (run: Pick<DevbrainRun, "title">) => `DevBrain · ${run.title}`;

function dropRun(taskId: string): void {
  setRuns(devbrainRuns().filter((r) => r.taskId !== taskId));
  planners.get(taskId)?.abort();
}

/** Keep the plan and show it in the hub's conversation right away. */
export function reportPlan(taskId: string, plan: string): void {
  updateRun(taskId, { plan, phase: undefined });
  // Sent again with the result, so a failure here loses nothing.
  void tasksApi("PATCH", `/api/tasks/${taskId}`, { runner: runnerId(), status: "running", plan }).catch(() => {});
}

const within = (cwd: string, path: string) => path !== "" && (cwd === path || cwd.startsWith(`${path}/`));

const base = (run: DevbrainRun) => ({
  runner: runnerId(),
  ...(run.path ? { resultBranch: run.branch } : {}),
  ...(run.sessionId ? { sessionId: run.sessionId } : {}),
});

/** Report how a task ended. The run is kept when the hub cannot be reached,
 *  so the result can be sent again. */
export async function finishRun(
  taskId: string,
  status: "done" | "failed" | "cancelled",
  text: string,
): Promise<void> {
  const run = devbrainRuns().find((r) => r.taskId === taskId);
  if (!run) throw new Error("Esta tarefa não está rodando aqui.");
  const repo = run.path ? await ipc.gitRepoStatus(run.path).catch(() => null) : null;
  const branch = repo?.branch ?? run.branch;
  const clean =
    repo && repo.staged.length + repo.unstaged.length + repo.untracked.length + repo.conflicted.length === 0;
  await tasksApi("PATCH", `/api/tasks/${taskId}`, {
    ...base({ ...run, branch }),
    ...(run.plan ? { plan: run.plan } : {}),
    status,
    ...(status === "done" ? { summary: text.slice(0, 20_000) } : { error: text.slice(0, 5_000) }),
    ...(repo
      ? {
          committed: Boolean(clean),
          changedRepositories: [{ path: run.repo.split(/[\\/]/).pop() || ".", branch }],
        }
      : {}),
  });
  dropRun(taskId);
}

async function beat(run: DevbrainRun, notify: Notify): Promise<void> {
  try {
    const { cancelRequested } = await tasksApi<{ cancelRequested: boolean }>(
      "PATCH",
      `/api/tasks/${run.taskId}`,
      { ...base(run), status: "running" },
    );
    if (!cancelRequested) return;
    window.dispatchEvent(new CustomEvent(DEVBRAIN_CANCELLED, { detail: run }));
    await finishRun(run.taskId, "cancelled", "Cancelada pelo usuário.");
    notify(`Tarefa cancelada pelo DevBrain: ${run.title}`, "info", { projectId: run.projectId });
  } catch {
    // Offline, or the task is no longer ours. Only the hub can tell which, and
    // while it does not answer the run stays.
    const now = await getTask(run.taskId).catch(() => null);
    if (!now || (now.status === "running" && now.runner === runnerId())) return;
    if (!devbrainRuns().some((r) => r.taskId === run.taskId)) return;
    dropRun(run.taskId);
    notify(`O DevBrain encerrou a tarefa: ${run.title}`, "error", {
      projectId: run.projectId,
      body: "Ela ficou mais de 2 minutos sem contato. O trabalho continua na branch; rode de novo para retomar.",
    });
  }
}

let orphansChecked = false;

/** Keep every running task alive and learn its session from the agent's turns. */
export function startDevbrain(notify: Notify): () => void {
  let busy = false;
  // Preparing and planning live in this window: one left over from before the
  // app closed will never open its terminal.
  if (!orphansChecked) {
    orphansChecked = true;
    for (const run of devbrainRuns().filter((r) => !r.path))
      void finishRun(run.taskId, "failed", "O ztide foi fechado antes de o agente começar.").catch(() => {});
  }
  const tick = async () => {
    if (busy || devbrainRuns().length === 0) return;
    busy = true;
    await Promise.all(devbrainRuns().map((run) => beat(run, notify))).finally(() => {
      busy = false;
    });
  };
  const learn = (cwd: string, patch: Partial<DevbrainRun>) => {
    for (const run of devbrainRuns()) if (within(cwd, run.path)) updateRun(run.taskId, patch);
  };
  const offs = [
    onAgentTurnStart((s) => learn(s.cwd, { sessionId: s.sessionId })),
    onAgentTurnEnd((e) =>
      learn(e.cwd, {
        sessionId: e.sessionId,
        ...(e.lastMessage ? { lastReply: e.lastMessage } : {}),
      }),
    ),
  ];
  void tick();
  const timer = window.setInterval(() => void tick(), HEARTBEAT_MS);
  return () => {
    window.clearInterval(timer);
    for (const off of offs) off();
  };
}
