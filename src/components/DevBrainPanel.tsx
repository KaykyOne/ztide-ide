// The DevBrain tab: connect once, then the open project's tasks, skills and
// notes from the hub. Starting a task belongs to ProjectView (it owns the
// terminals); this panel lists, reads and reports.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as ipc from "../ipc";
import { agentCliFor } from "../projects";
import type { Notify } from "../types";
import {
  detectSlug,
  devbrainConnect,
  devbrainDisconnect,
  devbrainRuns,
  devbrainStatus,
  finishRun,
  getTask,
  linkedSlug,
  linkProject,
  listContext,
  listProjects,
  listSkills,
  listTasks,
  readContext,
  readSkill,
  startBlocker,
  subscribeRuns,
  taskCommand,
  type DevbrainProject,
  type DevbrainRun,
  type DevbrainSkill,
  type DevbrainStatus,
  type DevbrainTask,
} from "../devbrain";
import { Dialog } from "./Dialog";
import { Markdown } from "./Markdown";
import { PlayIcon } from "./icons";
import { NewDevbrainTask } from "./NewDevbrainTask";
import { Button, Segmented, Select, TextInput } from "./ui";

const POLL_MS = 15_000;
const FINISHED_SHOWN = 15;
type View = "tasks" | "skills" | "notes";

const STATUS: Record<DevbrainTask["status"], string> = {
  running: "Rodando",
  queued: "Na fila",
  done: "Concluída",
  failed: "Falhou",
  cancelled: "Cancelada",
};
const GROUPS: { name: string; has: (t: DevbrainTask) => boolean }[] = [
  { name: "Rodando", has: (t) => t.status === "running" },
  { name: "Na fila", has: (t) => t.status === "queued" },
  { name: "Encerradas", has: (t) => !["running", "queued"].includes(t.status) },
];

const agentName = (t: DevbrainTask) => agentCliFor(t.agent)?.name ?? t.agent;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface DevBrainPanelProps {
  projectId: string;
  components: { label: string; path: string }[];
  visible: boolean;
  onStart: (task: DevbrainTask, repo: string) => Promise<void>;
  onShowRun: (run: DevbrainRun) => void;
  onNotice: Notify;
}

export function DevBrainPanel(props: DevBrainPanelProps) {
  const { visible, onNotice } = props;
  const [status, setStatus] = useState<DevbrainStatus | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!visible) return;
    devbrainStatus().then(
      (s) => {
        setStatus(s);
        setError("");
      },
      (err) => setError(message(err)),
    );
  }, [visible]);

  return (
    <div className="side-panel">
      <div className="side-panel-head">
        <span>DevBrain</span>
      </div>
      {error && <div className="tree-empty">{error}</div>}
      {!status && !error && <div className="tree-empty">Carregando…</div>}
      {status && !status.connected && (
        <ConnectForm url={status.url ?? ""} onConnected={setStatus} onNotice={onNotice} />
      )}
      {status?.connected && <Connected {...props} status={status} onDisconnected={setStatus} />}
    </div>
  );
}

function ConnectForm({
  url: savedUrl,
  onConnected,
  onNotice,
}: {
  url: string;
  onConnected: (s: DevbrainStatus) => void;
  onNotice: Notify;
}) {
  const [url, setUrl] = useState(savedUrl);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="devbrain-form"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        devbrainConnect(url, key)
          .then(({ status, warnings }) => {
            // The CLIs read their MCP list only when they start.
            const reopen = "Agentes que já estavam abertos só enxergam o DevBrain depois de fechados e abertos de novo.";
            onNotice(
              warnings.length ? "DevBrain conectado, com avisos" : "DevBrain conectado",
              warnings.length ? "error" : "success",
              { body: [...warnings, reopen].join("\n") },
            );
            onConnected(status);
          })
          .catch((err) => setError(message(err)))
          .finally(() => setBusy(false));
      }}
    >
      <p>Conecte uma vez. O Claude e o Codex passam a acessar o DevBrain em todos os projetos.</p>
      <label>
        Endereço
        <TextInput
          width="full"
          placeholder="https://devbrain.exemplo.com"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </label>
      <label>
        Chave de acesso
        <TextInput
          width="full"
          type="password"
          autoComplete="off"
          placeholder="dvb_…"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      {error && <p className="devbrain-error" role="alert">{error}</p>}
      <Button variant="accent" type="submit" disabled={busy || !url.trim() || !key.trim()}>
        {busy ? "Conectando…" : "Conectar"}
      </Button>
    </form>
  );
}

function Connected({
  projectId,
  components,
  visible,
  onStart,
  onShowRun,
  onNotice,
  status,
  onDisconnected,
}: DevBrainPanelProps & {
  status: DevbrainStatus;
  onDisconnected: (s: DevbrainStatus) => void;
}) {
  const runs = useSyncExternalStore(subscribeRuns, devbrainRuns);
  const [projects, setProjects] = useState<DevbrainProject[]>([]);
  const [slug, setSlug] = useState<string | null>(() => linkedSlug(projectId));
  const [view, setView] = useState<View>("tasks");
  const [tasks, setTasks] = useState<DevbrainTask[] | null>(null);
  const [skills, setSkills] = useState<DevbrainSkill[] | null>(null);
  const [files, setFiles] = useState<string[] | null>(null);
  const [repos, setRepos] = useState<ipc.RepoInfo[]>([]);
  const [repo, setRepo] = useState("");
  const [error, setError] = useState("");
  const [starting, setStarting] = useState<string | null>(null);
  const [open, setOpen] = useState<DevbrainTask | null>(null);
  const [doc, setDoc] = useState<{ title: string; text: string } | null>(null);
  const [finishing, setFinishing] = useState<DevbrainRun | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const closeNew = useCallback(() => setCreating(false), []);

  // A manual choice wins; otherwise the AGENTS.md of the project says it.
  const rootsKey = components.map((c) => c.path).join("\n");
  useEffect(() => {
    if (!visible) return;
    let live = true;
    listProjects().then(
      (p) => live && setProjects(p),
      (err) => live && setError(message(err)),
    );
    if (!linkedSlug(projectId))
      void detectSlug(rootsKey.split("\n")).then((found) => live && found && setSlug(found));
    void ipc
      .gitRepos(components.map((c) => [c.label, c.path]))
      .then((found) => {
        if (!live) return;
        setRepos(found);
        setRepo((now) => (found.some((r) => r.path === now) ? now : (found[0]?.path ?? "")));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // `components` is rebuilt every render; rootsKey is what changed in it.
  }, [visible, projectId, rootsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Answers for a project the user already left must not land on the new one.
  const current = useRef(slug);
  current.current = slug;
  const load = useCallback(async () => {
    if (!slug) return;
    const mine = () => current.current === slug;
    try {
      if (view === "tasks") {
        const found = await listTasks(slug);
        if (mine()) setTasks(found);
      } else if (view === "skills") {
        const found = await listSkills(slug);
        if (mine()) setSkills(found);
      } else {
        const found = await listContext(slug);
        if (mine()) setFiles(found);
      }
      if (mine()) setError("");
    } catch (err) {
      if (mine()) setError(message(err));
    }
  }, [slug, view]);

  useEffect(() => {
    if (!visible) return;
    void load();
    if (view !== "tasks") return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [visible, view, load, runs]);

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (err) {
      onNotice(message(err), "error");
    }
    await load();
  };
  const start = (task: DevbrainTask) => {
    setOpen(null);
    setStarting(task.id);
    void act(() => onStart(task, repo)).finally(() => setStarting(null));
  };
  const runOf = (task: DevbrainTask) => runs.find((r) => r.taskId === task.id);
  const read = (title: string, text: Promise<string>) =>
    void act(async () => setDoc({ title, text: await text }));

  const blocker = (task: DevbrainTask) =>
    repo ? startBlocker(task, tasks ?? []) : "Este projeto não tem um repositório git.";

  return (
    <>
      <div className="devbrain-bar">
        <Select
          width="full"
          aria-label="Projeto no DevBrain"
          value={slug ?? ""}
          onChange={(e) => {
            const next = e.target.value || null;
            linkProject(projectId, next);
            setSlug(next);
            setTasks(null);
            setSkills(null);
            setFiles(null);
          }}
        >
          <option value="">Escolha o projeto…</option>
          {slug && !projects.some((p) => p.slug === slug) && <option value={slug}>{slug}</option>}
          {projects.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.active ? p.name : `${p.name} (desativado)`}
            </option>
          ))}
        </Select>
        <button className="btn-icon" title="Atualizar" onClick={() => void load()}>
          ↻
        </button>
      </div>
      {slug && (
        <div className="devbrain-bar">
          <Button size="sm" variant="accent" onClick={() => setCreating(true)}>
            + Nova tarefa
          </Button>
        </div>
      )}
      {slug && (
        <div className="devbrain-bar">
          <Segmented<View>
            aria-label="O que mostrar"
            value={view}
            onChange={setView}
            options={[
              { id: "tasks", label: "Tarefas" },
              { id: "skills", label: "Skills" },
              { id: "notes", label: "Notas" },
            ]}
          />
        </div>
      )}
      {error && <div className="tree-empty devbrain-error" role="alert">{error}</div>}

      {!slug ? (
        <div className="tree-empty">
          O AGENTS.md deste projeto não diz qual é o projeto no DevBrain. Escolha acima.
        </div>
      ) : view === "tasks" ? (
        <>
          {repos.length > 1 && (
            <div className="git-repos">
              {repos.map((r) => (
                <button
                  key={r.path}
                  className={`git-repo-chip ${r.path === repo ? "git-repo-chip-on" : ""}`}
                  title={`As tarefas começam neste repositório\n${r.path}`}
                  onClick={() => setRepo(r.path)}
                >
                  {r.name}
                </button>
              ))}
            </div>
          )}
          {!tasks && !error && <div className="tree-empty">Carregando…</div>}
          {tasks?.length === 0 && <div className="tree-empty">Nenhuma tarefa neste projeto.</div>}
          {GROUPS.map((group) => {
            const all = (tasks ?? []).filter(group.has);
            const shown = group.name === "Encerradas" ? all.slice(0, FINISHED_SHOWN) : all;
            return shown.length === 0 ? null : (
              <div key={group.name}>
                <div className="ticket-state-head">
                  {group.name}
                  <span className="badge">{all.length}</span>
                </div>
                {shown.map((task) => {
                  const run = runOf(task);
                  return (
                    <div key={task.id}>
                      <div className="ticket-row" title={task.title} onClick={() => setOpen(task)}>
                        <div className="ticket-main">
                          <span className="ticket-title">{task.title}</span>
                        </div>
                        <div className="ticket-meta">
                          {group.name === "Encerradas" && <span>{STATUS[task.status]}</span>}
                          {task.status === "running" && !run && <span>em outro lugar</span>}
                          <span>{agentName(task)}</span>
                          {task.status === "queued" && (
                            <Button
                              icon
                              className="ticket-start"
                              title={blocker(task) ?? "Iniciar com um agente"}
                              aria-label={`Iniciar ${task.title}`}
                              disabled={starting != null || blocker(task) != null}
                              onClick={(e) => {
                                e.stopPropagation();
                                start(task);
                              }}
                            >
                              <PlayIcon size={12} />
                            </Button>
                          )}
                        </div>
                      </div>
                      {run && !run.path && (
                        <div className="devbrain-run">
                          <span>{run.phase ?? "Preparando…"}</span>
                          <Button
                            size="sm"
                            onClick={() => void act(() => finishRun(run.taskId, "cancelled", "Cancelada pelo usuário."))}
                          >
                            Cancelar
                          </Button>
                        </div>
                      )}
                      {run?.path && (
                        <div className="devbrain-run">
                          <Button size="sm" onClick={() => onShowRun(run)}>
                            Ver terminal
                          </Button>
                          <Button size="sm" variant="accent" onClick={() => setFinishing(run)}>
                            Encerrar…
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </>
      ) : view === "skills" ? (
        <>
          {!skills && !error && <div className="tree-empty">Carregando…</div>}
          {skills?.length === 0 && <div className="tree-empty">Nenhuma skill.</div>}
          {skills?.map((s) => (
            <button
              key={`${s.scope}-${s.slug}`}
              className="devbrain-doc"
              title={s.description}
              onClick={() => read(s.name, readSkill(slug, s.slug))}
            >
              <span>{s.name}</span>
              <small>{s.description}</small>
            </button>
          ))}
        </>
      ) : (
        <>
          {!files && !error && <div className="tree-empty">Carregando…</div>}
          {files?.length === 0 && <div className="tree-empty">Nenhum arquivo.</div>}
          {files?.map((path) => (
            <button
              key={path}
              className="devbrain-doc"
              title={path}
              onClick={() => read(path, readContext(slug, path))}
            >
              <span>{path}</span>
            </button>
          ))}
        </>
      )}

      <div className="devbrain-foot">
        <span title={status.url ?? ""}>{status.url}</span>
        <Button size="sm" variant="ghost" onClick={() => setLeaving(true)}>
          Desconectar
        </Button>
      </div>
      {status.insecure && (
        <div className="tree-empty devbrain-error">
          Este endereço não usa https: a chave passa aberta pela rede.
        </div>
      )}

      {creating && slug && (
        <NewDevbrainTask
          key={slug}
          slug={slug}
          projectName={projects.find((p) => p.slug === slug)?.name ?? slug}
          repo={repo}
          onClose={closeNew}
          onCreated={(task, now) => {
            setCreating(false);
            setView("tasks");
            if (now) start(task);
            else void load();
          }}
        />
      )}
      {open && (
        <TaskDialog
          task={open}
          blocker={blocker(open)}
          busy={starting != null}
          onStart={() => start(open)}
          onCommand={(command) => {
            setOpen(null);
            void act(() => taskCommand(open.id, command));
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {doc && (
        <Dialog size="lg" title={doc.title} dismissLabel="Fechar" onDismiss={() => setDoc(null)}>
          <div className="devbrain-read">
            <Markdown text={doc.text} origin="external" />
          </div>
        </Dialog>
      )}
      {finishing && (
        <FinishDialog
          run={finishing}
          onClose={() => setFinishing(null)}
          onFinished={() => {
            setFinishing(null);
            void load();
          }}
        />
      )}
      {leaving && (
        <Dialog
          variant="danger"
          title="Desconectar o DevBrain?"
          body={
            runs.length
              ? "Há tarefas rodando aqui. Encerre-as antes de desconectar."
              : "A chave é apagada do ztide e da configuração do Claude e do Codex."
          }
          dismissLabel="Voltar"
          onDismiss={() => setLeaving(false)}
          actions={[
            {
              label: "Desconectar",
              primary: true,
              disabled: runs.length > 0,
              onClick: () => {
                setLeaving(false);
                devbrainDisconnect().then(
                  (warnings) => {
                    if (warnings.length)
                      onNotice("Desconectado, com avisos", "error", { body: warnings.join("\n") });
                    onDisconnected({ ...status, connected: false });
                  },
                  (err) => onNotice(message(err), "error"),
                );
              },
            },
          ]}
        />
      )}
    </>
  );
}

function TaskDialog({
  task,
  blocker,
  busy,
  onStart,
  onCommand,
  onClose,
}: {
  task: DevbrainTask;
  blocker: string | null;
  busy: boolean;
  onStart: () => void;
  onCommand: (command: "cancel" | "retry" | "up" | "down") => void;
  onClose: () => void;
}) {
  // The list carries no conversation; the detail does.
  const [full, setFull] = useState(task);
  useEffect(() => {
    let live = true;
    getTask(task.id).then(
      (t) => live && setFull(t),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [task.id]);
  const queued = task.status === "queued";
  const finished = !queued && task.status !== "running";
  const talk = (full.messages ?? [])
    .map((m) => `**${m.role === "user" ? "Você" : m.role === "plan" ? "Plano" : "Agente"}**\n\n${m.content}`)
    .join("\n\n---\n\n");
  return (
    <Dialog
      size="lg"
      title={task.title}
      meta={[
        STATUS[task.status],
        agentName(task),
        task.resultBranch ?? task.branch ?? "branch nova",
        ...(task.planFirst ? [`planeja: ${task.planModel ?? "padrão"}`] : []),
        ...(task.planFirst || task.execModel ? [`executa: ${task.execModel ?? "padrão"}`] : []),
      ].join(" · ")}
      dismissLabel="Fechar"
      onDismiss={onClose}
      footnote={queued ? (blocker ?? undefined) : undefined}
      actions={
        queued
          ? [
              { label: "Cancelar tarefa", onClick: () => onCommand("cancel") },
              { label: "Subir na fila", onClick: () => onCommand("up") },
              { label: "Iniciar", primary: true, disabled: busy || blocker != null, onClick: onStart },
            ]
          : finished && task.status !== "done"
            ? [{ label: "Voltar para a fila", primary: true, onClick: () => onCommand("retry") }]
            : []
      }
    >
      <div className="devbrain-read">
        {task.error && <p className="devbrain-error">{task.error}</p>}
        <Markdown text={task.prompt} origin="external" />
        {task.attachments.length > 0 && <p>Anexos: {task.attachments.map((a) => a.name).join(", ")}</p>}
        {talk ? (
          <Markdown text={`---\n\n${talk}`} origin="external" />
        ) : (
          task.summary && <Markdown text={`---\n\n${task.summary}`} origin="external" />
        )}
      </div>
    </Dialog>
  );
}

function FinishDialog({
  run,
  onClose,
  onFinished,
}: {
  run: DevbrainRun;
  onClose: () => void;
  onFinished: () => void;
}) {
  const [text, setText] = useState(run.lastReply ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const finish = (status: "done" | "cancelled") => {
    setBusy(true);
    setError("");
    finishRun(run.taskId, status, text.trim() || (status === "done" ? "" : "Encerrada sem concluir.")).then(
      onFinished,
      (err) => {
        setError(message(err));
        setBusy(false);
      },
    );
  };
  return (
    <Dialog
      size="lg"
      title={`Encerrar: ${run.title}`}
      body="O resumo e o nome da branch vão para o DevBrain. O terminal e o código continuam aqui."
      meta={run.branch}
      dismissLabel="Voltar"
      onDismiss={onClose}
      actions={[
        { label: "Encerrar sem concluir", disabled: busy, onClick: () => finish("cancelled") },
        { label: "Concluir", primary: true, disabled: busy || !text.trim(), onClick: () => finish("done") },
      ]}
    >
      <textarea
        data-autofocus
        className="ctl devbrain-summary"
        aria-label="Resumo do que foi feito"
        placeholder="O que foi feito"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {error && <p className="devbrain-error" role="alert">{error}</p>}
    </Dialog>
  );
}
