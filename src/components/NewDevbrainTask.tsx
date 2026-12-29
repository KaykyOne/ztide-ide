// "Nova tarefa": the same form the DevBrain extension has in VS Code. Creating
// goes to the hub's queue; "Cadastrar e iniciar" also puts an agent on it here.
import { useEffect, useRef, useState } from "react";
import { readFileBase64 } from "../fileData";
import * as ipc from "../ipc";
import { AGENT_CLIS } from "../projects";
import { SEEDS } from "../modelCatalog";
import { pastedImages } from "../spotCompose";
import { codexModels, createTask, type DevbrainTask, type NewTask } from "../devbrain";
import { Dialog } from "./Dialog";
import { Button, Checkbox, Segmented, Select, TextInput } from "./ui";

// The hub's own limits, checked here so a refusal does not cost an upload.
const MAX_FILES = 10;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;

type Attachment = NewTask["attachments"][number] & { size: number };
type BranchChoice = "auto" | "named" | "existing";
interface Model {
  id: string;
  label: string;
}

/** The two agents DevBrain knows: each vendor's own CLI, the one that runs
 *  that vendor's models and no other's. */
const AGENTS = (["anthropic", "openai"] as const).flatMap((family) => {
  const cli = AGENT_CLIS.find((c) =>
    c.execution?.fields.some((f) => f.modelFamilies?.length === 1 && f.modelFamilies[0] === family),
  );
  return cli ? [{ id: cli.id, name: cli.name, family }] : [];
});

const PREFS = "ztide.devbrain.form";
interface Prefs {
  agent: string;
  planFirst: boolean;
  models: Record<string, { plan: string; exec: string }>;
}
function readPrefs(): Prefs {
  const start: Prefs = {
    agent: AGENTS[0].id,
    planFirst: false,
    models: { [AGENTS[0].id]: { plan: "opus", exec: "" } },
  };
  try {
    return { ...start, ...(JSON.parse(localStorage.getItem(PREFS) ?? "{}") as Partial<Prefs>) };
  } catch {
    return start;
  }
}

/** Text typed and not sent, per project: closing the form must not lose it. */
const drafts = new Map<string, { title: string; prompt: string; files: Attachment[] }>();

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function NewDevbrainTask({
  slug,
  projectName,
  repo,
  onClose,
  onCreated,
}: {
  slug: string;
  projectName: string;
  /** Where its branches are listed and where it would start; "" = none here. */
  repo: string;
  /** Must be stable: the dialog takes focus again when it changes. */
  onClose: () => void;
  onCreated: (task: DevbrainTask, start: boolean) => void;
}) {
  const [title, setTitle] = useState(() => drafts.get(slug)?.title ?? "");
  const [prompt, setPrompt] = useState(() => drafts.get(slug)?.prompt ?? "");
  const [files, setFiles] = useState<Attachment[]>(() => drafts.get(slug)?.files ?? []);
  const [prefs, setPrefs] = useState(readPrefs);
  const [branchChoice, setBranchChoice] = useState<BranchChoice>("auto");
  const [branch, setBranch] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [branches, setBranches] = useState<ipc.BranchInfo[]>([]);
  const [codex, setCodex] = useState<Model[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    drafts.set(slug, { title, prompt, files });
  }, [slug, title, prompt, files]);
  useEffect(() => {
    codexModels().then(setCodex, () => {});
    if (repo) ipc.gitBranches(repo).then(setBranches, () => {});
  }, [repo]);

  const agent = AGENTS.find((a) => a.id === prefs.agent) ?? AGENTS[0];
  const models = prefs.models[agent.id] ?? { plan: "", exec: "" };
  const options: Model[] =
    agent.family === "openai" && codex.length
      ? codex
      : SEEDS[agent.family].filter((m) => m.id !== "default").map((m) => ({ id: m.id, label: m.label }));
  const setModel = (which: "plan" | "exec", id: string) =>
    setPrefs({ ...prefs, models: { ...prefs.models, [agent.id]: { ...models, [which]: id } } });

  const attach = async (picked: File[]) => {
    setError("");
    const next = [...files];
    for (const file of picked) {
      if (next.length >= MAX_FILES) return setError(`Máximo de ${MAX_FILES} anexos.`);
      if (file.size > MAX_FILE_BYTES) {
        setError(`"${file.name}" passa de 10 MB.`);
        continue;
      }
      if (next.reduce((sum, f) => sum + f.size, file.size) > MAX_TOTAL_BYTES)
        return setError("Os anexos somam mais de 25 MB.");
      try {
        const data = await readFileBase64(file, { scope: "devbrain", maxBytes: MAX_FILE_BYTES });
        if (!data) throw new Error("arquivo vazio");
        // Every pasted screenshot is called image.png.
        const taken = next.some((f) => f.name === file.name);
        next.push({
          name: taken || !file.name ? `${next.length + 1}-${file.name || "imagem.png"}` : file.name,
          mimeType: file.type || "application/octet-stream",
          data,
          size: file.size,
        });
        setFiles([...next]);
      } catch (err) {
        setError(`Não consegui ler ${file.name}: ${message(err)}`);
      }
    }
  };

  const ready =
    !busy && title.trim() !== "" && prompt.trim() !== "" && (branchChoice === "auto" || branch.trim() !== "");
  const submit = async (start: boolean) => {
    setBusy(true);
    setError("");
    try {
      const task = await createTask({
        project: slug,
        title: title.trim(),
        prompt: prompt.trim(),
        agent: agent.id,
        branchMode: branchChoice === "existing" ? "existing" : "new",
        branch: branchChoice === "auto" ? "" : branch.trim(),
        baseBranch: branchChoice === "existing" ? "" : baseBranch,
        planFirst: prefs.planFirst,
        planModel: prefs.planFirst ? models.plan.trim() : "",
        execModel: models.exec.trim(),
        attachments: files.map(({ name, mimeType, data }) => ({ name, mimeType, data })),
      });
      localStorage.setItem(PREFS, JSON.stringify(prefs));
      drafts.delete(slug);
      onCreated(task, start);
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      size="lg"
      title={`Nova tarefa em ${projectName}`}
      // Under the buttons, where it shows however far the form is scrolled.
      footnote={error ? <span className="devbrain-error" role="alert">{error}</span> : undefined}
      dismissLabel="Fechar"
      onDismiss={onClose}
      actions={[
        { label: "Cadastrar e iniciar", disabled: !ready || !repo, onClick: () => void submit(true) },
        { label: busy ? "Cadastrando…" : "Cadastrar", primary: true, disabled: !ready, onClick: () => void submit(false) },
      ]}
    >
      <div
        className="devbrain-form devbrain-new"
        onPaste={(e) => {
          const images = pastedImages(e.clipboardData);
          if (!images.length) return;
          e.preventDefault();
          void attach(images);
        }}
      >
        <label>
          Título
          <TextInput data-autofocus width="full" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          O que fazer
          <textarea
            className="ctl devbrain-summary"
            maxLength={50_000}
            placeholder="Arquivos envolvidos, quando está pronto, como testar… Ctrl+V cola um print."
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>

        <div className="devbrain-files">
          {files.map((file) => (
            <span key={file.name} className="devbrain-file" title={file.name}>
              {file.mimeType.startsWith("image/") && (
                <img src={`data:${file.mimeType};base64,${file.data}`} alt="" />
              )}
              <span>{file.name}</span>
              <button
                className="btn-icon"
                aria-label={`Remover ${file.name}`}
                onClick={() => setFiles(files.filter((f) => f !== file))}
              >
                ×
              </button>
            </span>
          ))}
          <Button size="sm" onClick={() => picker.current?.click()}>
            Anexar imagem ou arquivo
          </Button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            aria-label="Anexos"
            onChange={(e) => {
              void attach(Array.from(e.target.files ?? []));
              e.currentTarget.value = "";
            }}
          />
        </div>

        <Segmented
          aria-label="Agente"
          value={agent.id}
          onChange={(id) => setPrefs({ ...prefs, agent: id })}
          options={AGENTS.map((a) => ({ id: a.id, label: a.name }))}
        />
        <Checkbox
          label="Planejar antes de executar"
          hint="Um modelo lê o código e escreve o plano, sem mudar nada. O outro executa."
          checked={prefs.planFirst}
          onChange={(planFirst) => setPrefs({ ...prefs, planFirst })}
        />
        <div className="devbrain-row">
          {prefs.planFirst && (
            <ModelPick
              key={`plan-${agent.id}`}
              label="Modelo que planeja"
              value={models.plan}
              options={options}
              onChange={(id) => setModel("plan", id)}
            />
          )}
          <ModelPick
            key={`exec-${agent.id}`}
            label="Modelo que executa"
            value={models.exec}
            options={options}
            onChange={(id) => setModel("exec", id)}
          />
        </div>

        <div className="devbrain-row">
          <label>
            Branch
            <Select
              width="full"
              value={branchChoice}
              onChange={(e) => {
                setBranchChoice(e.target.value as BranchChoice);
                setBranch("");
              }}
            >
              <option value="auto">Nova, com nome automático</option>
              <option value="named">Nova, eu escolho o nome</option>
              <option value="existing">Já existente</option>
            </Select>
          </label>
          {branchChoice === "named" && (
            <label>
              Nome
              <TextInput width="full" placeholder="feat/minha-tarefa" value={branch} onChange={(e) => setBranch(e.target.value)} />
            </label>
          )}
          {branchChoice === "existing" ? (
            <label>
              Trabalhar em
              <Select width="full" value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">Escolha…</option>
                {branches.map((b) => (
                  <option key={b.name}>{b.name}</option>
                ))}
              </Select>
            </label>
          ) : (
            <label>
              A partir de
              <Select width="full" value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)}>
                <option value="">Branch atual</option>
                {branches.map((b) => (
                  <option key={b.name}>{b.name}</option>
                ))}
              </Select>
            </label>
          )}
        </div>
      </div>
    </Dialog>
  );
}

const OTHER = "\0";

/** The known models, the CLI's own default, or an id typed by hand. */
function ModelPick({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Model[];
  onChange: (id: string) => void;
}) {
  const [typing, setTyping] = useState(false);
  const listed = value === "" || options.some((m) => m.id === value);
  return (
    <label>
      {label}
      <Select
        width="full"
        aria-label={label}
        value={typing ? OTHER : value}
        onChange={(e) => {
          const other = e.target.value === OTHER;
          setTyping(other);
          onChange(other ? "" : e.target.value);
        }}
      >
        <option value="">Padrão do agente</option>
        {!typing && !listed && <option value={value}>{value}</option>}
        {options.map((m) => (
          <option key={m.id} value={m.id}>{m.label}</option>
        ))}
        <option value={OTHER}>Outro…</option>
      </Select>
      {typing && (
        <TextInput width="full" aria-label={`${label}: id`} placeholder="ID do modelo" value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}
