// Configurações → Contas Git: as contas GitHub (ou GitLab...) desta máquina.
//
// Uma conta é um apelido para uma chave SSH + o autor dos commits. O clone com
// uma conta usa essa chave e grava ela no repositório (core.sshCommand,
// user.name, user.email), então nada no ~/.ssh/config ou no git global precisa
// mudar de um projeto para outro.
import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import * as ipc from "../ipc";
import { basename } from "../paths";
import { Button, TextInput, Select } from "./ui";

const newAccountId = () => `acct-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const empty = (): ipc.GitAccount => ({
  id: newAccountId(),
  label: "",
  username: "",
  host: "github.com",
  sshKey: "",
  gitName: "",
  gitEmail: "",
  cloneDir: "",
});

const sshKeysPage = (host: string) =>
  host.includes("gitlab")
    ? "https://gitlab.com/-/user_settings/ssh_keys"
    : "https://github.com/settings/ssh/new";

function Labeled({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="vault-field">
      <span className="vault-field-label">
        {label}
        {hint && <span className="vault-field-hint">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

function PublicKey({ path, host }: { path: string; host: string }) {
  const [key, setKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setKey(null);
    if (path) ipc.gitSshPublicKey(path).then(setKey, () => setKey(null));
  }, [path]);
  if (!key) return null;
  return (
    <div className="gitacct-pubkey">
      <code title={key}>{key}</code>
      <div className="set-inline">
        <Button size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(key).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}>
          {copied ? "Copiada ✓" : "Copiar chave pública"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void openUrl(sshKeysPage(host))}>
          Adicionar no {host.includes("gitlab") ? "GitLab" : "GitHub"} ↗
        </Button>
      </div>
    </div>
  );
}

function AccountForm({
  initial,
  keys,
  onKeysChanged,
  onSave,
  onCancel,
}: {
  initial: ipc.GitAccount;
  keys: ipc.SshKey[];
  onKeysChanged: () => Promise<void>;
  onSave: (account: ipc.GitAccount) => Promise<void>;
  onCancel: () => void;
}) {
  const [a, setA] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [genName, setGenName] = useState<string | null>(null);
  const set = (p: Partial<ipc.GitAccount>) => setA((x) => ({ ...x, ...p }));
  const keyKnown = keys.some((k) => k.path === a.sshKey);

  const runTest = async () => {
    setTest(null);
    setBusy(true);
    try {
      const user = await ipc.gitAccountTest(a.sshKey, a.host);
      setTest({ ok: true, text: `Conectado como ${user}` });
      setA((x) => ({ ...x, username: x.username || user, label: x.label || user }));
    } catch (e) {
      setTest({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    if (!genName?.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const key = await ipc.gitSshKeygen(genName.trim(), a.gitEmail || a.label);
      await onKeysChanged();
      set({ sshKey: key.path });
      setGenName(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gitacct-form">
      <div className="gitacct-grid">
        <Labeled label="Nome da conta" hint="como aparece na lista">
          <TextInput width="full" autoFocus value={a.label} placeholder="Pessoal, Trabalho…"
            onChange={(e) => set({ label: e.target.value })} />
        </Labeled>
        <Labeled label="Host">
          <TextInput width="full" value={a.host} placeholder="github.com" spellCheck={false}
            onChange={(e) => set({ host: e.target.value.trim() })} />
        </Labeled>
        <Labeled label="Chave SSH">
          <Select width="full" value={keyKnown ? a.sshKey : a.sshKey ? "__custom" : ""}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "__new") {
                setGenName(`id_ed25519_${(a.label || "conta").toLowerCase().replace(/[^a-z0-9]+/g, "_")}`);
                return;
              }
              if (v !== "__custom") set({ sshKey: v });
              setTest(null);
            }}>
            <option value="">Escolha uma chave…</option>
            {keys.map((k) => (
              <option key={k.path} value={k.path}>
                {k.name}{k.comment ? ` — ${k.comment}` : ""}
              </option>
            ))}
            {a.sshKey && !keyKnown && <option value="__custom">{a.sshKey}</option>}
            <option value="__new">+ Gerar nova chave…</option>
          </Select>
        </Labeled>
        <Labeled label="Usuário" hint="preenchido ao testar">
          <TextInput width="full" value={a.username} placeholder="seu-usuario" spellCheck={false}
            onChange={(e) => set({ username: e.target.value.trim() })} />
        </Labeled>
        <Labeled label="Nome nos commits">
          <TextInput width="full" value={a.gitName} placeholder="Seu Nome"
            onChange={(e) => set({ gitName: e.target.value })} />
        </Labeled>
        <Labeled label="E-mail nos commits">
          <TextInput width="full" value={a.gitEmail} placeholder="voce@exemplo.com" spellCheck={false}
            onChange={(e) => set({ gitEmail: e.target.value.trim() })} />
        </Labeled>
      </div>
      <Labeled label="Pasta padrão dos clones" hint="opcional">
        <div className="set-inline">
          <TextInput width="full" value={a.cloneDir} placeholder="~/Projetos/trabalho" spellCheck={false}
            onChange={(e) => set({ cloneDir: e.target.value })} />
          <Button size="sm"
            onClick={async () => {
              const dir = await openDialog({ directory: true, multiple: false, title: "Pasta padrão dos clones" });
              if (typeof dir === "string") set({ cloneDir: dir });
            }}>
            Escolher…
          </Button>
        </div>
      </Labeled>

      {genName !== null && (
        <div className="gitacct-gen set-inline">
          <span>~/.ssh/</span>
          <TextInput size="sm" value={genName} spellCheck={false}
            onChange={(e) => setGenName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void generate()} />
          <Button size="sm" variant="accent" disabled={busy || !genName.trim()} onClick={() => void generate()}>
            Gerar chave ed25519
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setGenName(null)}>Cancelar</Button>
        </div>
      )}

      {a.sshKey && <PublicKey path={a.sshKey} host={a.host || "github.com"} />}

      {test && <div className={test.ok ? "gitacct-ok" : "pd-clone-error"}>{test.text}</div>}
      {error && <div className="pd-clone-error">{error}</div>}

      <div className="set-inline gitacct-actions">
        <Button disabled={!a.sshKey || busy} onClick={() => void runTest()}>
          {busy ? "Testando…" : "Testar conexão"}
        </Button>
        <span className="gitacct-spacer" />
        <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
        <Button variant="accent" disabled={!a.label.trim() || !a.sshKey || busy}
          onClick={async () => {
            setError(null);
            try {
              await onSave({ ...a, label: a.label.trim() });
            } catch (e) {
              setError(String(e));
            }
          }}>
          Salvar conta
        </Button>
      </div>
    </div>
  );
}

export function GitAccountsSettings() {
  const [accounts, setAccounts] = useState<ipc.GitAccount[] | null>(null);
  const [keys, setKeys] = useState<ipc.SshKey[]>([]);
  const [hosts, setHosts] = useState<ipc.SshConfigHost[]>([]);
  const [editing, setEditing] = useState<ipc.GitAccount | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const loadKeys = useCallback(async () => {
    setKeys(await ipc.gitSshKeys().catch(() => []));
  }, []);
  const load = useCallback(async () => {
    const [list, , found] = await Promise.all([
      ipc.gitAccountsList().catch(() => []),
      loadKeys(),
      ipc.gitSshConfigHosts().catch(() => []),
    ]);
    setAccounts(list);
    setHosts(found);
  }, [loadKeys]);
  useEffect(() => {
    void load();
  }, [load]);

  const persist = async (next: ipc.GitAccount[]) => {
    await ipc.gitAccountsSave(next);
    setAccounts(next);
  };

  const importable = hosts.filter((h) => !(accounts ?? []).some((a) => a.sshKey === h.identityFile));

  const importHosts = async () => {
    const added = importable.map((h) => ({
      ...empty(),
      label: h.alias === h.hostName ? `${h.hostName} (padrão)` : h.alias,
      host: h.hostName,
      sshKey: h.identityFile,
    }));
    try {
      await persist([...(accounts ?? []), ...added]);
      setNotice({ ok: true, text: `${added.length} conta(s) importada(s). Teste cada uma para preencher o usuário.` });
    } catch (e) {
      setNotice({ ok: false, text: String(e) });
    }
  };

  const applyToRepo = async (account: ipc.GitAccount) => {
    const dir = await openDialog({ directory: true, multiple: false, title: `Usar "${account.label}" neste repositório` });
    if (typeof dir !== "string") return;
    try {
      const top = await ipc.gitAccountApply(dir, account.id);
      setNotice({ ok: true, text: `${basename(top)} agora usa a conta ${account.label}.` });
    } catch (e) {
      setNotice({ ok: false, text: String(e) });
    }
  };

  if (!accounts) return <div className="set-item-desc">Carregando contas…</div>;

  return (
    <div className="gitacct">
      <div className="set-item">
        <div className="set-item-name">Contas Git</div>
        <div className="set-item-desc">
          Cada conta usa a própria chave SSH. Ao clonar você escolhe a conta, e o
          repositório fica com ela (push, pull e autor dos commits) sem mexer no
          ~/.ssh/config.
        </div>
      </div>

      {accounts.map((a) =>
        editing?.id === a.id ? (
          <AccountForm key={a.id} initial={a} keys={keys} onKeysChanged={loadKeys}
            onCancel={() => setEditing(null)}
            onSave={async (next) => {
              await persist(accounts.map((x) => (x.id === next.id ? next : x)));
              setEditing(null);
            }} />
        ) : (
          <div key={a.id} className="gitacct-row">
            <div className="gitacct-avatar" aria-hidden>{(a.username || a.label).slice(0, 1).toUpperCase()}</div>
            <div className="gitacct-info">
              <div className="gitacct-title">
                {a.label}
                {a.username && <span className="gitacct-user">@{a.username}</span>}
              </div>
              <div className="gitacct-meta" title={a.sshKey}>
                {a.host || "github.com"} · {basename(a.sshKey)}
                {a.gitEmail && ` · ${a.gitEmail}`}
                {a.cloneDir && ` · ${a.cloneDir}`}
              </div>
            </div>
            <Button size="sm" variant="ghost" title="Usar esta conta num repositório que já está na máquina"
              onClick={() => void applyToRepo(a)}>
              Aplicar a repo…
            </Button>
            <Button size="sm" onClick={() => setEditing(a)}>Editar</Button>
            <Button size="sm" variant="ghost" aria-label={`Remover conta ${a.label}`} title="Remover conta (a chave fica no disco)"
              onClick={() => void persist(accounts.filter((x) => x.id !== a.id))}>
              ✕
            </Button>
          </div>
        ),
      )}

      {editing && !accounts.some((a) => a.id === editing.id) && (
        <AccountForm initial={editing} keys={keys} onKeysChanged={loadKeys}
          onCancel={() => setEditing(null)}
          onSave={async (next) => {
            await persist([...accounts, next]);
            setEditing(null);
          }} />
      )}

      {notice && <div className={notice.ok ? "gitacct-ok" : "pd-clone-error"}>{notice.text}</div>}

      {!editing && (
        <div className="set-inline gitacct-actions">
          <Button variant="accent" onClick={() => { setNotice(null); setEditing(empty()); }}>
            + Adicionar conta
          </Button>
          {importable.length > 0 && (
            <Button onClick={() => void importHosts()}
              title={importable.map((h) => `${h.alias} → ${h.identityFile}`).join("\n")}>
              Importar {importable.length} do ~/.ssh/config
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
