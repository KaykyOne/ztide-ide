//! Contas Git (GitHub e afins) que o usuário tem nesta máquina.
//!
//! Cada conta é só um apelido para uma chave SSH já existente (ou gerada
//! aqui), mais o nome/e-mail de commit. Nada secreto é guardado: o arquivo
//! lista caminhos de chave, nunca o conteúdo delas. Um clone feito com uma
//! conta grava `core.sshCommand`, `user.name` e `user.email` no próprio
//! repositório, então pull/push/commit dali em diante usam essa conta sem
//! mexer no `~/.ssh/config` nem na config global do git.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::winproc::NoConsoleWindow;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitAccount {
    pub id: String,
    /// Como aparece na lista: "Pessoal", "Estágio"...
    pub label: String,
    /// Usuário no GitHub, se conhecido. Usado para sugerir a conta pela URL.
    #[serde(default)]
    pub username: String,
    /// Host do remoto. `github.com` quando vazio.
    #[serde(default)]
    pub host: String,
    /// Caminho absoluto da chave privada.
    pub ssh_key: String,
    #[serde(default)]
    pub git_name: String,
    #[serde(default)]
    pub git_email: String,
    /// Pasta onde os clones desta conta caem por padrão.
    #[serde(default)]
    pub clone_dir: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SshKey {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub comment: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHost {
    pub alias: String,
    pub host_name: String,
    pub identity_file: String,
}

pub(crate) fn home() -> Result<PathBuf, String> {
    std::env::var("HOME")
        .map(PathBuf::from)
        .map_err(|_| "pasta do usuário não encontrada".to_string())
}

fn store_file(home: &Path) -> PathBuf {
    home.join(".canopy").join("git-accounts.json")
}

pub(crate) fn expand_tilde(path: &str, home: &Path) -> PathBuf {
    if path == "~" {
        home.to_path_buf()
    } else if let Some(rest) = path.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(path)
    }
}

fn load(home: &Path) -> Vec<GitAccount> {
    std::fs::read_to_string(store_file(home))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub(crate) fn find(id: &str) -> Result<GitAccount, String> {
    load(&home()?)
        .into_iter()
        .find(|a| a.id == id)
        .ok_or_else(|| "conta Git não encontrada".to_string())
}

fn validate(accounts: &[GitAccount], home: &Path) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    for a in accounts {
        if a.id.trim().is_empty() || !ids.insert(a.id.as_str()) {
            return Err("conta com id vazio ou repetido".into());
        }
        if a.label.trim().is_empty() {
            return Err("toda conta precisa de um nome".into());
        }
        if a.ssh_key.trim().is_empty() {
            return Err(format!("escolha a chave SSH da conta \"{}\"", a.label));
        }
        if !expand_tilde(&a.ssh_key, home).is_file() {
            return Err(format!("a chave {} não existe", a.ssh_key));
        }
        if a.host.contains(char::is_whitespace) || a.host.starts_with('-') {
            return Err("host inválido".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn git_accounts_list() -> Result<Vec<GitAccount>, String> {
    Ok(load(&home()?))
}

#[tauri::command]
pub async fn git_accounts_save(accounts: Vec<GitAccount>) -> Result<(), String> {
    let home = home()?;
    validate(&accounts, &home)?;
    let path = store_file(&home);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(&accounts).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, body)
        .and_then(|()| std::fs::rename(&tmp, &path))
        .map_err(|e| format!("{}: {e}", path.display()))
}

// ---------- chaves ----------

/// Chaves privadas em `~/.ssh`: todo arquivo que tem um `.pub` ao lado.
fn scan_keys(ssh_dir: &Path) -> Vec<SshKey> {
    let Ok(entries) = std::fs::read_dir(ssh_dir) else {
        return Vec::new();
    };
    let mut keys: Vec<SshKey> = entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            let name = path.file_name()?.to_str()?.to_string();
            if name.ends_with(".pub") || !path.is_file() {
                return None;
            }
            let pub_body = std::fs::read_to_string(path.with_file_name(format!("{name}.pub"))).ok()?;
            let mut parts = pub_body.split_whitespace();
            let kind = parts.next().unwrap_or_default().to_string();
            if !kind.starts_with("ssh-") && !kind.starts_with("ecdsa-") && !kind.starts_with("sk-") {
                return None;
            }
            let _blob = parts.next();
            let comment = parts.collect::<Vec<_>>().join(" ");
            Some(SshKey {
                path: path.to_string_lossy().to_string(),
                name,
                kind,
                comment,
            })
        })
        .collect();
    keys.sort_by(|a, b| a.name.cmp(&b.name));
    keys
}

#[tauri::command]
pub async fn git_ssh_keys() -> Result<Vec<SshKey>, String> {
    Ok(scan_keys(&home()?.join(".ssh")))
}

/// Conteúdo da chave pública, para colar no GitHub.
#[tauri::command]
pub async fn git_ssh_public_key(path: String) -> Result<String, String> {
    let home = home()?;
    let private = expand_tilde(&path, &home);
    let public = PathBuf::from(format!("{}.pub", private.to_string_lossy()));
    let body = std::fs::read_to_string(&public)
        .map_err(|_| format!("não achei {}", public.display()))?;
    let line = body.trim();
    if !line.starts_with("ssh-") && !line.starts_with("ecdsa-") && !line.starts_with("sk-") {
        return Err("isso não parece uma chave pública SSH".into());
    }
    Ok(line.to_string())
}

fn valid_key_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('.')
        && !name.ends_with(".pub")
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

/// Gera uma chave ed25519 sem senha em `~/.ssh/<name>`. Nunca sobrescreve.
#[tauri::command]
pub async fn git_ssh_keygen(name: String, comment: String) -> Result<SshKey, String> {
    let name = name.trim().to_string();
    if !valid_key_name(&name) {
        return Err("nome de chave inválido: use letras, números, _ - .".into());
    }
    let ssh_dir = home()?.join(".ssh");
    std::fs::create_dir_all(&ssh_dir).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&ssh_dir, std::fs::Permissions::from_mode(0o700));
    }
    let path = ssh_dir.join(&name);
    if path.exists() || ssh_dir.join(format!("{name}.pub")).exists() {
        return Err(format!("já existe uma chave chamada {name}"));
    }
    let path_str = path.to_string_lossy().to_string();
    let comment = comment.trim().to_string();
    let out = crate::blocking::io(move || {
        let mut cmd = Command::new(crate::procenv::resolve_command("ssh-keygen"));
        cmd.args(["-q", "-t", "ed25519", "-N", "", "-C", &comment, "-f", &path_str]);
        cmd.no_console_window();
        cmd.output()
    })
    .map_err(|e| format!("não consegui rodar o ssh-keygen: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    scan_keys(&ssh_dir)
        .into_iter()
        .find(|k| k.path == path.to_string_lossy())
        .ok_or_else(|| "a chave foi gerada mas não consegui lê-la".to_string())
}

// ---------- ~/.ssh/config ----------

/// Blocos `Host` que apontam para o GitHub (ou outro host Git) com uma
/// `IdentityFile`: são as contas que o usuário já configurou à mão.
fn parse_ssh_config(body: &str, home: &Path) -> Vec<SshConfigHost> {
    let mut out = Vec::new();
    let mut current: Vec<String> = Vec::new();
    let mut host_name = String::new();
    let mut identity = String::new();
    let mut flush = |aliases: &mut Vec<String>, host_name: &mut String, identity: &mut String| {
        for alias in aliases.drain(..) {
            if alias.contains(['*', '?', '!']) || identity.is_empty() {
                continue;
            }
            let real = if host_name.is_empty() { alias.clone() } else { host_name.clone() };
            out.push(SshConfigHost {
                alias,
                host_name: real,
                identity_file: expand_tilde(identity, home).to_string_lossy().to_string(),
            });
        }
        host_name.clear();
        identity.clear();
    };
    for line in body.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, value) = match line.split_once(|c: char| c.is_whitespace() || c == '=') {
            Some((k, v)) => (k.to_ascii_lowercase(), v.trim().trim_start_matches('=').trim()),
            None => continue,
        };
        let value = value.trim_matches('"');
        match key.as_str() {
            "host" | "match" => {
                flush(&mut current, &mut host_name, &mut identity);
                if key == "host" {
                    current = value.split_whitespace().map(str::to_string).collect();
                }
            }
            "hostname" => host_name = value.to_string(),
            "identityfile" if identity.is_empty() => identity = value.to_string(),
            _ => {}
        }
    }
    flush(&mut current, &mut host_name, &mut identity);
    out
}

#[tauri::command]
pub async fn git_ssh_config_hosts() -> Result<Vec<SshConfigHost>, String> {
    let home = home()?;
    let body = std::fs::read_to_string(home.join(".ssh").join("config")).unwrap_or_default();
    Ok(parse_ssh_config(&body, &home)
        .into_iter()
        .filter(|h| h.host_name.contains("github") || h.host_name.contains("gitlab") || h.host_name.contains("bitbucket"))
        .collect())
}

// ---------- uso das contas ----------

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// O comando ssh que força a chave da conta. `-i` vem antes das
/// `IdentityFile` do `~/.ssh/config`, então é a primeira oferecida ao servidor.
pub(crate) fn ssh_command(account: &GitAccount) -> Result<String, String> {
    let key = expand_tilde(&account.ssh_key, &home()?);
    Ok(format!(
        "ssh -i {} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new",
        sh_quote(&key.to_string_lossy())
    ))
}

pub(crate) fn host_of(account: &GitAccount) -> &str {
    if account.host.trim().is_empty() {
        "github.com"
    } else {
        account.host.trim()
    }
}

/// `owner/repo` de uma URL https, ssh:// ou scp (`git@host:owner/repo`).
fn repo_path(url: &str) -> Option<(String, String)> {
    let url = url.trim().trim_end_matches('/');
    let (host, path) = if let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .or_else(|| url.strip_prefix("ssh://"))
    {
        let (authority, path) = rest.split_once('/')?;
        let host = authority.rsplit('@').next()?.split(':').next()?;
        (host.to_string(), path.to_string())
    } else if let Some((left, path)) = url.split_once(':') {
        if left.contains('/') {
            return None;
        }
        (left.rsplit('@').next()?.to_string(), path.to_string())
    } else {
        // `owner/repo` puro.
        let parts: Vec<&str> = url.split('/').collect();
        if parts.len() != 2 || parts.iter().any(|p| p.is_empty()) {
            return None;
        }
        (String::new(), url.to_string())
    };
    let path = path.trim_start_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    if path.split('/').filter(|p| !p.is_empty()).count() < 2 {
        return None;
    }
    Some((host, path.to_string()))
}

/// A URL que o clone com esta conta deve usar: sempre SSH, no host da conta.
pub(crate) fn ssh_url(url: &str, account: &GitAccount) -> Result<String, String> {
    let (_, path) = repo_path(url).ok_or("não entendi essa URL de repositório")?;
    Ok(format!("git@{}:{}.git", host_of(account), path))
}

/// Grava a conta no repositório: chave, autor dos commits e remoto em SSH.
pub(crate) fn apply_to_repo(repo: &Path, account: &GitAccount) -> Result<(), String> {
    let set = |key: &str, value: &str| -> Result<(), String> {
        let out = crate::git::git(repo)
            .args(["config", "--local", key, value])
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    };
    set("core.sshCommand", &ssh_command(account)?)?;
    if !account.git_name.trim().is_empty() {
        set("user.name", account.git_name.trim())?;
    }
    if !account.git_email.trim().is_empty() {
        set("user.email", account.git_email.trim())?;
    }
    set("ztide.account", &account.id)?;
    Ok(())
}

/// Passa a usar a conta num repositório que já existe: grava a config local e
/// troca o `origin` para SSH quando ele estiver em https.
#[tauri::command]
pub async fn git_account_apply(path: String, account_id: String) -> Result<String, String> {
    let account = find(&account_id)?;
    let repo = PathBuf::from(&path)
        .canonicalize()
        .map_err(|_| "essa pasta não existe".to_string())?;
    crate::blocking::io(move || {
        let top = crate::git::git(&repo)
            .args(["rev-parse", "--show-toplevel"])
            .output()
            .map_err(|e| e.to_string())?;
        if !top.status.success() {
            return Err("essa pasta não é um repositório git".to_string());
        }
        let top = PathBuf::from(String::from_utf8_lossy(&top.stdout).trim());
        apply_to_repo(&top, &account)?;
        let origin = crate::git::git(&top)
            .args(["remote", "get-url", "origin"])
            .output()
            .map_err(|e| e.to_string())?;
        let origin = String::from_utf8_lossy(&origin.stdout).trim().to_string();
        if !origin.is_empty() {
            if let Ok(url) = ssh_url(&origin, &account) {
                if url != origin {
                    let _ = crate::git::git(&top)
                        .args(["remote", "set-url", "origin", &url])
                        .output();
                }
            }
        }
        Ok(top.to_string_lossy().to_string())
    })
}

/// `ssh -T git@github.com` com a chave da conta. O GitHub responde
/// "Hi <usuário>!" (e sai com 1, que é o normal ali).
#[tauri::command]
pub async fn git_account_test(ssh_key: String, host: String) -> Result<String, String> {
    let account = GitAccount {
        ssh_key,
        host,
        ..Default::default()
    };
    let target = format!("git@{}", host_of(&account));
    let key = expand_tilde(&account.ssh_key, &home()?);
    if !key.is_file() {
        return Err("essa chave não existe".into());
    }
    let key = key.to_string_lossy().to_string();
    let out = crate::blocking::io(move || {
        let mut cmd = Command::new(crate::procenv::resolve_command("ssh"));
        cmd.args([
            "-T",
            "-i",
            &key,
            "-o",
            "IdentitiesOnly=yes",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=accept-new",
            "-o",
            "ConnectTimeout=10",
            &target,
        ]);
        cmd.stdin(std::process::Stdio::null());
        cmd.no_console_window();
        cmd.output()
    })
    .map_err(|e| format!("não consegui rodar o ssh: {e}"))?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    parse_greeting(&text).ok_or_else(|| {
        let msg = text.trim();
        if msg.contains("Permission denied") {
            "o servidor recusou essa chave — ela já foi adicionada à conta?".to_string()
        } else if msg.is_empty() {
            "sem resposta do servidor".to_string()
        } else {
            msg.lines().last().unwrap_or(msg).to_string()
        }
    })
}

/// "Hi fulano! You've successfully authenticated..." → "fulano".
/// GitLab responde "Welcome to GitLab, @fulano!".
fn parse_greeting(text: &str) -> Option<String> {
    for line in text.lines() {
        if let Some(rest) = line.trim().strip_prefix("Hi ") {
            let user = rest.split('!').next()?.trim();
            if !user.is_empty() {
                return Some(user.to_string());
            }
        }
        if let Some(idx) = line.find("Welcome to GitLab, @") {
            let rest = &line[idx + "Welcome to GitLab, @".len()..];
            let user = rest.split('!').next()?.trim();
            if !user.is_empty() {
                return Some(user.to_string());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn acct(host: &str) -> GitAccount {
        GitAccount { host: host.into(), ..Default::default() }
    }

    #[test]
    fn rewrites_any_url_to_ssh_on_the_account_host() {
        let a = acct("");
        assert_eq!(ssh_url("https://github.com/o/r", &a).unwrap(), "git@github.com:o/r.git");
        assert_eq!(ssh_url("https://github.com/o/r.git/", &a).unwrap(), "git@github.com:o/r.git");
        assert_eq!(ssh_url("git@github-estagio:o/r.git", &a).unwrap(), "git@github.com:o/r.git");
        assert_eq!(ssh_url("ssh://git@github.com/o/r.git", &a).unwrap(), "git@github.com:o/r.git");
        assert_eq!(ssh_url("o/r", &a).unwrap(), "git@github.com:o/r.git");
        assert_eq!(
            ssh_url("https://gitlab.com/g/sub/r", &acct("gitlab.com")).unwrap(),
            "git@gitlab.com:g/sub/r.git"
        );
        assert!(ssh_url("https://github.com/o", &a).is_err());
        assert!(ssh_url("nada", &a).is_err());
    }

    #[test]
    fn greeting() {
        assert_eq!(
            parse_greeting("Hi kayky! You've successfully authenticated, but GitHub does not provide shell access.").as_deref(),
            Some("kayky")
        );
        assert_eq!(parse_greeting("Welcome to GitLab, @dev!").as_deref(), Some("dev"));
        assert_eq!(parse_greeting("git@github.com: Permission denied (publickey)."), None);
    }

    #[test]
    fn ssh_config_hosts() {
        let home = Path::new("/h");
        let cfg = "# x\nHost github.com\n  HostName github.com\n  IdentityFile ~/.ssh/a\n\nHost github-work\n HostName github.com\n IdentityFile=~/.ssh/b\nHost *\n IdentityFile ~/.ssh/c\nHost nokey\n HostName x\n";
        let hosts = parse_ssh_config(cfg, home);
        assert_eq!(
            hosts,
            vec![
                SshConfigHost { alias: "github.com".into(), host_name: "github.com".into(), identity_file: "/h/.ssh/a".into() },
                SshConfigHost { alias: "github-work".into(), host_name: "github.com".into(), identity_file: "/h/.ssh/b".into() },
            ]
        );
    }

    #[test]
    fn key_names() {
        assert!(valid_key_name("id_ed25519_trabalho"));
        assert!(!valid_key_name("../x"));
        assert!(!valid_key_name("a b"));
        assert!(!valid_key_name("x.pub"));
    }

    #[test]
    fn quotes_paths() {
        assert_eq!(sh_quote("/a b/it's"), "'/a b/it'\\''s'");
    }
}
