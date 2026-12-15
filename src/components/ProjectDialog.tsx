// Create/edit a project: name + labeled component directories.
import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import * as ipc from "../ipc";
import { basename, dirname } from "../paths";
import type { Component, Project } from "../projects";
import { newComponentId, newProjectId, newRunCommandId } from "../projects";
import { useEscape } from "../useEscape";
import { FilesIcon } from "./icons";
import { Button, Select } from "./ui";
import { defaultLens, initialLensConfig } from "../projectLens";
import { ProjectIconPicker } from "./ProjectIconPicker";
import { normalizeProjectIcon, type ProjectIcon } from "../projectIcon";
import { readableCommand } from "../readableCommand";

interface ProjectDialogProps {
  existing?: Project;
  /** Open on the clone step with this URL filled in. */
  initialCloneUrl?: string;
  onSave: (project: Project) => void | Promise<void>;
  onCancel: () => void;
}

const LAST_ACCOUNT = "ztide.clone.account";
const LAST_DEST = "ztide.clone.dest";

/** Dono do repositório na URL (`https://github.com/<dono>/x`, `git@h:<dono>/x`). */
export function urlOwner(url: string): string | null {
  const m = url.trim().match(/^(?:[a-z+]+:\/\/[^/]+\/|[^/:\s]+:|)([^/\s:]+)\/[^/\s]+$/i);
  return m ? m[1] : null;
}

const inside = (path: string, folder: string) => path.startsWith(`${folder}/`) || path.startsWith(`${folder}\\`);

/** The folder several directories could be replaced by: one of them that
 *  already holds another, or the parent they all sit directly in. */
function wholeFolder(components: Component[]): string | null {
  const holder = components.find((c) => components.some((o) => inside(o.path, c.path)));
  if (holder) return holder.path;
  const parent = components.length > 1 ? dirname(components[0].path) : "";
  return parent && components.every((c) => dirname(c.path) === parent) ? parent : null;
}

/** Their run commands come along, each still run in its own directory. */
function joinInFolder(components: Component[], folder: string): Component[] {
  const held = components.filter((c) => inside(c.path, folder));
  const own = components.find((c) => c.path === folder);
  const commands = held.flatMap((c) =>
    (c.commands ?? []).map(({ id, name, command }) => ({
      id,
      name: `${c.label}: ${name}`,
      command: `cd '${c.path.slice(folder.length + 1).replaceAll("'", "'\\''")}' && ${command}`,
    })),
  );
  return [
    {
      ...(own ?? { id: newComponentId(), path: folder, label: basename(folder) }),
      commands: [...(own?.commands ?? []), ...commands],
    },
    ...components.filter((c) => c !== own && !held.includes(c)),
  ];
}

export function ProjectDialog({ existing, initialCloneUrl, onSave, onCancel }: ProjectDialogProps) {
  const [saving,setSaving]=useState(false);
  const [name, setName] = useState(existing?.name ?? "");
  const [icon, setIcon] = useState<ProjectIcon | undefined>(() => normalizeProjectIcon(existing?.icon));
  const [components, setComponents] = useState<Component[]>(
    existing?.components ?? [],
  );
  const knownVibe = existing?.vibe?.version === 1 ? existing.vibe : undefined;
  const [vibeComponentId, setVibeComponentId] = useState(
    knownVibe?.componentId ?? "",
  );
  const [vibeRunCommandId, setVibeRunCommandId] = useState(
    knownVibe?.runCommandId ?? "",
  );
  const [cloneOpen, setCloneOpen] = useState(!!initialCloneUrl);
  const [cloneUrl, setCloneUrl] = useState(initialCloneUrl ?? "");
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<ipc.GitAccount[]>([]);
  const [accountId, setAccountId] = useState(() => localStorage.getItem(LAST_ACCOUNT) ?? "");
  const [dest, setDest] = useState(() => localStorage.getItem(LAST_DEST) ?? "");
  const [newFolder, setNewFolder] = useState("");
  const account = accounts.find((a) => a.id === accountId);

  useEffect(() => {
    if (!cloneOpen) return;
    let live = true;
    ipc.gitAccountsList().then(
      (list) => live && setAccounts(list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [cloneOpen]);

  const pickAccount = (id: string) => {
    setAccountId(id);
    const next = accounts.find((a) => a.id === id);
    if (next?.cloneDir) setDest(next.cloneDir);
  };

  // Colou uma URL de um dono que é uma das contas: já seleciona ela.
  const changeUrl = (value: string) => {
    setCloneUrl(value);
    if (cloneError) setCloneError(null);
    const owner = urlOwner(value)?.toLowerCase();
    const match = owner && accounts.find((a) => a.username.toLowerCase() === owner);
    if (match && match.id !== accountId) pickAccount(match.id);
  };

  const chooseDest = async () => {
    const dir = await openDialog({
      directory: true,
      multiple: false,
      title: "Pasta onde o repositório vai ser clonado",
    });
    if (typeof dir === "string") setDest(dir);
  };

  const addComponent = async () => {
    const selection = await openDialog({ directory: true, multiple: true });
    const paths = Array.isArray(selection) ? selection : selection ? [selection] : [];
    const additions = paths
      .filter((p) => !components.some((c) => c.path === p))
      .map((p) => ({ id: newComponentId(), path: p, label: basename(p) || p }));
    if (additions.length) {
      setComponents((prev) => [...prev, ...additions]);
      if (!name && additions[0]) setName(additions[0].label);
    }
  };

  const whole = wholeFolder(components);
  const useWholeFolder = () => setComponents((prev) => joinInFolder(prev, whole!));

  // Clone a repo and add its working tree as a directory — same Component shape
  // the rest of the flow already consumes, so nothing downstream changes. The
  // user picks WHERE to clone (a parent folder); git makes the repo subdir.
  const cloneFromUrl = async () => {
    const url = cloneUrl.trim();
    if (!url || cloning) return;
    let parent: string | null = dest.trim() || null;
    if (!parent) {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: "Pasta onde o repositório vai ser clonado",
      });
      if (typeof picked !== "string") return; // cancelled the picker
      parent = picked;
      setDest(picked);
    }
    setCloneError(null);
    setCloning(true);
    try {
      const res = await ipc.gitClone(parent, url, account?.id, newFolder.trim());
      localStorage.setItem(LAST_ACCOUNT, account?.id ?? "");
      if (!account?.cloneDir || account.cloneDir !== parent) localStorage.setItem(LAST_DEST, parent);
      setNewFolder("");
      if (components.some((c) => c.path === res.path)) {
        setCloneError("That folder is already part of this project.");
        return;
      }
      setComponents((prev) => [
        ...prev,
        { id: newComponentId(), path: res.path, label: res.name },
      ]);
      if (!name) setName(res.name);
      setCloneUrl("");
    } catch (e) {
      setCloneError(String(e));
    } finally {
      setCloning(false);
    }
  };

  const patch = (i: number, label: string) =>
    setComponents((prev) => prev.map((c, j) => (j === i ? { ...c, label } : c)));

  const patchCommand = (i: number, k: number, field: "name" | "command", value: string) =>
    setComponents((prev) =>
      prev.map((c, j) =>
        j === i
          ? {
              ...c,
              commands: (c.commands ?? []).map((cmd, l) =>
                l === k ? { ...cmd, [field]: value } : cmd,
              ),
            }
          : c,
      ),
    );

  const addCommand = (i: number) =>
    setComponents((prev) =>
      prev.map((c, j) =>
        j === i
          ? {
              ...c,
              commands: [
                ...(c.commands ?? []),
                { id: newRunCommandId(), name: "", command: "" },
              ],
            }
          : c,
      ),
    );

  const removeCommand = (i: number, k: number) =>
    setComponents((prev) =>
      prev.map((c, j) =>
        j === i
          ? { ...c, commands: (c.commands ?? []).filter((_, l) => l !== k) }
          : c,
      ),
    );

  const valid = name.trim().length > 0 && components.length > 0;
  const vibeComponent = components.find((component) => component.id === vibeComponentId);
  const vibeCommand = vibeComponent?.commands?.find(
    (command) => command.id === vibeRunCommandId,
  );

  useEscape(onCancel,!cloning);

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal pd-modal" onClick={(e) => e.stopPropagation()}>
        <h3>{existing ? "Edit project" : "New project"}</h3>
        <div className="modal-body">
        <label className="field">
          <span>Project name</span>
          <input
            autoFocus
            value={name}
            placeholder="my-app"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {/* A folder is a card: its name and path on top, then its run commands
            as plain rows (name, command) with a hairline between them. What a
            run command is gets said once, in the section head, not per card. */}
        <div className="pd-section">
          <div className="pd-section-head">
            <span>Directories</span>
            <small>
              The folders this project is made of. Each gets its own files,
              terminals and run commands, which show as ▶ in the sidebar.
            </small>
          </div>
          {components.map((c, i) => (
            <div key={c.id} className="pd-dir-card">
              <div className="pd-dir-head">
                <FilesIcon size={16} className="pd-dir-glyph" />
                <div className="pd-dir-title">
                  <input
                    className="pd-dir-label"
                    value={c.label}
                    title="Display name for this directory"
                    onChange={(e) => patch(i, e.target.value)}
                  />
                  <span className="pd-dir-path" title={c.path}>
                    <bdi>{c.path}</bdi>
                  </span>
                </div>
                <Button icon variant="ghost" className="pd-remove"
                  aria-label={`Remove ${c.label || "folder"} from project`}
                  title="Remove from project — the folder on disk is untouched"
                  onClick={() =>
                    setComponents((prev) => prev.filter((_, j) => j !== i))
                  }>
                  ✕
                </Button>
              </div>
              <div className="pd-cmds">
                {(c.commands ?? []).map((cmd, k) => (
                  <div key={cmd.id} className="pd-cmd-row">
                    <span className="pd-cmd-play" aria-hidden>▶</span>
                    <input
                      className="pd-cmd-name"
                      placeholder="name — e.g. web"
                      aria-label="Command name"
                      value={cmd.name}
                      onChange={(e) => patchCommand(i, k, "name", e.target.value)}
                    />
                    <input
                      className="pd-cmd-cmd"
                      placeholder="command — e.g. pnpm run dev"
                      aria-label="Command"
                      spellCheck={false}
                      // Detected commands are stored as quoted words; shown
                      // plain, and saved unchanged unless edited.
                      value={readableCommand(cmd.command)}
                      onChange={(e) => patchCommand(i, k, "command", e.target.value)}
                    />
                    <Button icon variant="ghost" className="pd-remove"
                      aria-label={`Remove command ${cmd.name || k + 1}`}
                      title="Remove command"
                      onClick={() => removeCommand(i, k)}>
                      ✕
                    </Button>
                  </div>
                ))}
                <Button size="sm" variant="ghost" onClick={() => addCommand(i)}>
                  + Add command
                </Button>
              </div>
            </div>
          ))}
          <div className="pd-add-row">
            {whole && (
              <Button className="pd-add-choice" onClick={useWholeFolder}
                title={`Replace these with the folder that holds them, so agents work across all of it\n${whole}`}>
                Use the whole folder: {basename(whole)}
              </Button>
            )}
            <Button className="pd-add-choice" onClick={() => void addComponent()}>
              + Add directory…
            </Button>
            {!cloneOpen && (
              <Button className="pd-add-choice"
                onClick={() => setCloneOpen(true)}
                title="Clone a git repository and add it as a directory">
                ↧ Clone from git…
              </Button>
            )}
          </div>
          {cloneOpen && (
            <div className="pd-clone">
              <div className="pd-clone-group">
                <span className="pd-clone-icon" aria-hidden>↧</span>
                <input
                  className="pd-clone-url"
                  autoFocus
                  placeholder="https://github.com/user/repo.git"
                  value={cloneUrl}
                  disabled={cloning}
                  onChange={(e) => changeUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void cloneFromUrl();
                    }
                  }}
                />
                <Button variant="accent" className="pd-clone-go"
                  disabled={!cloneUrl.trim() || cloning}
                  onClick={() => void cloneFromUrl()}>
                  {cloning ? "Cloning…" : "Clone"}
                </Button>
              </div>
              {!cloning && (
                <Button icon className="pd-clone-cancel"
                  title="Cancel"
                  onClick={() => {
                    setCloneOpen(false);
                    setCloneError(null);
                  }}>
                  ✕
                </Button>
              )}
            </div>
          )}
          {cloneOpen && (
            <div className="pd-clone-opts">
              <label className="pd-clone-opt">
                <span>Conta</span>
                <Select width="full" size="sm" value={account ? accountId : ""}
                  disabled={cloning}
                  aria-label="Conta Git"
                  onChange={(e) => pickAccount(e.target.value)}>
                  <option value="">Padrão do sistema (git/ssh)</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}{a.username ? ` (@${a.username})` : ""}
                    </option>
                  ))}
                </Select>
              </label>
              <div className="pd-clone-opt">
                <span>Destino</span>
                <div className="pd-clone-dest">
                  <span className="pd-dir-path" title={dest}>
                    <bdi>{dest || "perguntar ao clonar"}</bdi>
                  </span>
                  <Button size="sm" disabled={cloning} onClick={() => void chooseDest()}>
                    Escolher…
                  </Button>
                </div>
              </div>
              <label className="pd-clone-opt">
                <span>Nova pasta</span>
                <input
                  className="pd-clone-folder"
                  placeholder="opcional — ex.: clientes/acme"
                  spellCheck={false}
                  value={newFolder}
                  disabled={cloning}
                  onChange={(e) => setNewFolder(e.target.value)}
                />
              </label>
              <small className="pd-clone-note">
                {account
                  ? `Clona via SSH com ${basename(account.sshKey)} e deixa o repositório usando ${account.label} no push, pull e nos commits.`
                  : accounts.length
                    ? "Sem conta: usa a configuração padrão de git/ssh da máquina."
                    : "Cadastre suas contas GitHub em Configurações → Contas Git para escolher a chave de cada clone."}
              </small>
            </div>
          )}
          {cloneError && <div className="pd-clone-error">{cloneError}</div>}
          {cloning && (
            <div className="pd-clone-hint">Cloning — this can take a moment for large repos…</div>
          )}
        </div>
        {knownVibe && (
          <div className="pd-section">
            <div className="pd-section-head">
              <span>Build target</span>
              <small>
                Build mode uses this exact directory and run command. Missing or
                removed selections stay in needs setup instead of guessing.
              </small>
            </div>
            <label className="field">
              <span>Component</span>
              <select
                value={vibeComponent ? vibeComponentId : ""}
                onChange={(event) => {
                  setVibeComponentId(event.target.value);
                  setVibeRunCommandId("");
                }}
              >
                <option value="">Needs setup</option>
                {components.map((component) => (
                  <option key={component.id} value={component.id}>
                    {component.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Run command</span>
              <select
                value={vibeCommand ? vibeRunCommandId : ""}
                disabled={!vibeComponent}
                onChange={(event) => setVibeRunCommandId(event.target.value)}
              >
                <option value="">Needs setup</option>
                {(vibeComponent?.commands ?? [])
                  .filter((command) => command.command.trim())
                  .map((command) => (
                    <option key={command.id} value={command.id}>
                      {command.name || command.command}
                    </option>
                  ))}
              </select>
            </label>
          </div>
        )}
        {existing && (
          <ProjectIconPicker
            roots={components.map((c) => c.path)}
            value={icon}
            onChange={setIcon}
          />
        )}
        </div>
        <div className="modal-actions">
          <Button onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="accent"
            disabled={!valid || saving || cloning}
            onClick={async () => {
              if(saving)return;
              setSaving(true);
              try { await onSave({
                // Spread first: this dialog only edits name/components, and the
                // caller replaces the whole project object. Rebuilding from
                // scratch silently dropped fields it doesn't own (shareContext),
                // which revoked the hook scope on every Save.
                ...existing,
                id: existing?.id ?? newProjectId(),
                name: name.trim(),
                components,
                icon: existing ? icon : undefined,
                ...(knownVibe
                  ? {
                      vibe: {
                        ...knownVibe,
                        componentId: vibeComponentId || undefined,
                        runCommandId: vibeRunCommandId || undefined,
                      },
                    }
                  : existing
                    ? {}
                    : {
                        vibe: initialLensConfig(defaultLens()),
                      }),
              }); } finally { setSaving(false); }
            }}>
            {saving ? "Saving…" : existing ? "Save" : "Create & open"}
          </Button>
        </div>
      </div>
      </div>
  );
}
