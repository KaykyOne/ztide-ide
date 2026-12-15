//! DevBrain: the user's own hub of project context and agent tasks.
//!
//! The access key opens the whole account, so it never reaches the webview: it
//! sits in the system keyring and every request leaves from here. The one
//! place it must also exist in the clear is the config of each agent CLI,
//! because that is where Claude Code and Codex read MCP headers from; those
//! files are written 0600.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

const SERVICE: &str = "ztide DevBrain";
const ACCOUNT: &str = "access-key";
const SERVER: &str = "devbrain";
const MAX_RESPONSE: usize = 16 * 1024 * 1024;

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct DevbrainStatus {
    pub connected: bool,
    pub url: Option<String>,
    /// The key travels unencrypted: plain http to another machine.
    pub insecure: bool,
}

#[derive(serde::Serialize, Debug)]
pub struct DevbrainConnected {
    pub status: DevbrainStatus,
    /// One line per agent whose config could not be written.
    pub warnings: Vec<String>,
}

fn home() -> Result<String, String> {
    std::env::var("HOME").map_err(|_| "pasta do usuário não encontrada".to_string())
}

fn url_file(home: &str) -> PathBuf {
    Path::new(home).join(".canopy").join("devbrain.json")
}

/// Accepts the panel's address or the MCP one (`…/api/mcp`).
fn normalize_url(raw: &str) -> Result<String, String> {
    let url = raw.trim().trim_end_matches('/');
    let url = url.strip_suffix("/api/mcp").unwrap_or(url);
    let parsed = reqwest::Url::parse(url).map_err(|_| "Endereço inválido".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("O endereço precisa começar com https://".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("O endereço não pode conter usuário e senha".into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Use só o endereço do DevBrain, sem parâmetros".into());
    }
    Ok(url.to_string())
}

fn is_insecure(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "http"
            && !matches!(
                u.host_str(),
                Some("localhost" | "127.0.0.1" | "[::1]")
            )
    })
}

fn saved_url(home: &str) -> Option<String> {
    let raw = std::fs::read_to_string(url_file(home)).ok()?;
    serde_json::from_str::<Value>(&raw)
        .ok()?
        .get("url")?
        .as_str()
        .map(str::to_string)
}

fn saved_key() -> Result<Option<String>, String> {
    crate::blocking::io(|| crate::secure_store::get(SERVICE, ACCOUNT))
        .map(|bytes| bytes.and_then(|b| String::from_utf8(b).ok()))
        .map_err(|e| format!("Não consegui ler a chave no cofre do sistema: {e}"))
}

fn credentials() -> Result<(String, String), String> {
    let url = saved_url(&home()?).ok_or("DevBrain não conectado")?;
    let key = saved_key()?.ok_or("DevBrain não conectado")?;
    Ok((url, key))
}

/// Replace a file that will hold the key: private from its first byte, and
/// through a symlink rather than over it.
fn write_private(path: &Path, body: &str) -> Result<(), String> {
    use std::io::Write;
    let path = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let parent = path.parent().ok_or("caminho sem pasta")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let tmp = parent.join(format!(".{name}.ztide-{}", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = options
        .open(&tmp)
        .and_then(|mut f| f.write_all(body.as_bytes()).and_then(|()| f.sync_all()))
        .and_then(|()| std::fs::rename(&tmp, &path));
    written.map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("{}: {e}", path.display())
    })
}

// ---------- agent configs ----------

/// Claude Code's user-scope entry. `None` removes it, but only when it points
/// at `url`: a `devbrain` the user set up for another hub is not ours to drop.
fn claude_config(cfg: &mut Value, url: &str, key: Option<&str>) -> Result<bool, String> {
    let root = cfg.as_object_mut().ok_or("config do Claude inválido")?;
    let endpoint = format!("{url}/api/mcp");
    let Some(key) = key else {
        let Some(servers) = root.get_mut("mcpServers").and_then(Value::as_object_mut) else {
            return Ok(false);
        };
        let ours = servers.get(SERVER).and_then(|s| s.get("url")).and_then(Value::as_str)
            == Some(endpoint.as_str());
        return Ok(ours && servers.remove(SERVER).is_some());
    };
    let want = json!({
        "type": "http",
        "url": endpoint,
        "headers": { "Authorization": format!("Bearer {key}") },
    });
    let servers = root
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("mcpServers do Claude inválido")?;
    if servers.get(SERVER) == Some(&want) {
        return Ok(false);
    }
    servers.insert(SERVER.into(), want);
    Ok(true)
}

/// Is this line the header of our table or of one nested under it?
fn is_our_table(line: &str) -> bool {
    let Some(inner) = line.trim().strip_prefix('[').and_then(|l| l.split(']').next()) else {
        return false;
    };
    let mut parts = inner
        .split('.')
        .map(|p| p.trim().trim_matches(|c| c == '"' || c == '\''));
    parts.next() == Some("mcp_servers") && parts.next() == Some(SERVER)
}

/// Codex's table, spliced as text so the user's comments and layout survive.
/// `Ok(None)` means nothing to write.
fn codex_config(existing: &str, url: &str, key: Option<&str>) -> Result<Option<String>, String> {
    let parse = |text: &str| {
        text.parse::<toml::Table>()
            .map_err(|_| "config.toml do Codex tem um erro de sintaxe; não mexi nele".to_string())
    };
    let endpoint = format!("{url}/api/mcp");
    let table = parse(existing)?;
    let current = table.get("mcp_servers").and_then(|s| s.get(SERVER));
    if key.is_none()
        && current.and_then(|s| s.get("url")).and_then(|u| u.as_str()) != Some(endpoint.as_str())
    {
        return Ok(None);
    }
    let mut kept: Vec<&str> = Vec::new();
    let mut skipping = false;
    for line in existing.lines() {
        if line.trim_start().starts_with('[') {
            skipping = is_our_table(line);
        }
        if !skipping {
            kept.push(line);
        }
    }
    let mut out = kept.join("\n").trim_end().to_string();
    if let Some(key) = key {
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&format!(
            "[mcp_servers.{SERVER}]\nurl = {endpoint:?}\nhttp_headers = {{ Authorization = {:?} }}",
            format!("Bearer {key}")
        ));
    }
    if !out.is_empty() {
        out.push('\n');
    }
    // An inline `devbrain = {…}` under [mcp_servers] survives the splice and
    // would collide; parsing the result is what catches it.
    let result = parse(&out).map_err(|_| {
        "o Codex já tem um 'devbrain' escrito de outro jeito no config.toml; remova e conecte de novo"
            .to_string()
    })?;
    if key.is_none() && result.get("mcp_servers").and_then(|s| s.get(SERVER)).is_some() {
        return Err("não consegui remover o 'devbrain' do config.toml do Codex".into());
    }
    Ok((out != existing).then_some(out))
}

/// Write (or remove) the MCP server in every account of both CLIs.
fn configure_agents(home: &str, url: &str, key: Option<&str>) -> Vec<String> {
    let mut warnings = Vec::new();
    for (_, root) in crate::profiles::roots(home) {
        let claude = crate::profiles::claude_state_file(home, &root);
        if key.is_some() || claude.exists() {
            let done = crate::agents::read_json_config(&claude).and_then(|mut cfg| {
                if claude_config(&mut cfg, url, key)? {
                    let body = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
                    write_private(&claude, &body)?;
                }
                Ok(())
            });
            if let Err(e) = done {
                warnings.push(format!("Claude: {e}"));
            }
        }
        let codex = root.join(".codex").join("config.toml");
        if key.is_some() || codex.exists() {
            let done = match std::fs::read_to_string(&codex) {
                Ok(text) => Ok(text),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
                Err(e) => Err(e.to_string()),
            }
            .and_then(|text| match codex_config(&text, url, key)? {
                Some(body) => write_private(&codex, &body),
                None => Ok(()),
            });
            if let Err(e) = done {
                warnings.push(format!("Codex: {e}"));
            }
        }
    }
    warnings
}

// ---------- requests ----------

fn client(timeout: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout))
        .build()
        .map_err(|e| e.to_string())
}

/// `{"error": …}` is how the server explains itself, field errors included.
fn server_error(status: u16, body: &[u8]) -> String {
    let parsed = serde_json::from_slice::<Value>(body).ok();
    let text = parsed
        .as_ref()
        .and_then(|v| v.get("error"))
        .and_then(Value::as_str);
    match (status, text) {
        (401, _) => "A chave do DevBrain não é mais válida. Conecte de novo.".into(),
        (_, Some(text)) => {
            let fields: Vec<&str> = parsed
                .as_ref()
                .and_then(|v| v.get("fieldErrors"))
                .and_then(Value::as_object)
                .into_iter()
                .flat_map(|fields| fields.values())
                .filter_map(Value::as_array)
                .flatten()
                .filter_map(Value::as_str)
                .filter(|why| *why != text)
                .collect();
            if fields.is_empty() {
                text.to_string()
            } else {
                format!("{text}: {}", fields.join("; "))
            }
        }
        (404, None) => "Esse endereço respondeu, mas não parece ser o DevBrain.".into(),
        _ => format!("O DevBrain respondeu com erro {status}."),
    }
}

async fn read_capped(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.without_url().to_string())? {
        if body.len() + chunk.len() > MAX_RESPONSE {
            return Err("Resposta do DevBrain grande demais".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

async fn request(
    (url, key): (&str, &str),
    method: reqwest::Method,
    path: &str,
    body: Option<&Value>,
) -> Result<Vec<u8>, String> {
    let payload = body.map(Value::to_string);
    // Attachments travel inside the body and may take a while to go up.
    let large = payload.as_ref().is_some_and(|p| p.len() > 1024 * 1024);
    let mut call = client(if large { 300 } else { 60 })?
        .request(method, format!("{url}{path}"))
        .bearer_auth(key)
        .header("Accept", "application/json, text/event-stream");
    if let Some(payload) = payload {
        call = call.header("Content-Type", "application/json").body(payload);
    }
    let response = call
        .send()
        .await
        .map_err(|e| format!("Não consegui falar com o DevBrain: {}", e.without_url()))?;
    let status = response.status();
    let body = read_capped(response).await?;
    if !status.is_success() {
        return Err(server_error(status.as_u16(), &body));
    }
    Ok(body)
}

fn parse_json(body: &[u8]) -> Result<Value, String> {
    serde_json::from_slice(body)
        .map_err(|_| "Esse endereço respondeu, mas não parece ser o DevBrain.".to_string())
}

/// Only the task routes: the key opens the whole account, and this is all the
/// interface needs of it.
fn allowed_path(path: &str) -> bool {
    let route = path.split('?').next().unwrap_or("");
    (route == "/api/tasks" || route.starts_with("/api/tasks/"))
        && !route.contains("..")
        && !path.contains(['\\', '#', '%', ' '])
        || path == "/api/tasks/projects"
}

fn attachment_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base
        .chars()
        .map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c })
        .take(120)
        .collect();
    let clean = clean.trim_start_matches('.').trim();
    if clean.is_empty() { "anexo".into() } else { clean.into() }
}

fn is_uuid(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

// ---------- commands ----------

#[tauri::command]
pub async fn devbrain_status() -> Result<DevbrainStatus, String> {
    let url = saved_url(&home()?);
    let connected = url.is_some() && saved_key()?.is_some();
    Ok(DevbrainStatus {
        connected,
        insecure: url.as_deref().is_some_and(is_insecure),
        url,
    })
}

/// Check the key against the server first; nothing is saved unless it works.
#[tauri::command]
pub async fn devbrain_connect(url: String, key: String) -> Result<DevbrainConnected, String> {
    let home = home()?;
    let url = normalize_url(&url)?;
    let key = key.trim().to_string();
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_graphic()) {
        return Err("Cole a chave de acesso do DevBrain".into());
    }
    let body = request((&url, &key), reqwest::Method::GET, "/api/tasks/projects", None).await?;
    if !parse_json(&body)?.get("projects").is_some_and(Value::is_array) {
        return Err("Esse endereço respondeu, mas não parece ser o DevBrain.".into());
    }
    crate::blocking::io(|| crate::secure_store::set(SERVICE, ACCOUNT, key.as_bytes()))
        .map_err(|e| format!("Não consegui guardar a chave no cofre do sistema: {e}"))?;
    write_private(&url_file(&home), &json!({ "url": url }).to_string())?;
    let warnings = configure_agents(&home, &url, Some(&key));
    Ok(DevbrainConnected {
        status: DevbrainStatus {
            connected: true,
            insecure: is_insecure(&url),
            url: Some(url),
        },
        warnings,
    })
}

#[tauri::command]
pub async fn devbrain_disconnect() -> Result<Vec<String>, String> {
    let home = home()?;
    let warnings = saved_url(&home)
        .map(|url| configure_agents(&home, &url, None))
        .unwrap_or_default();
    crate::blocking::io(|| crate::secure_store::delete(SERVICE, ACCOUNT))
        .map_err(|e| format!("Não consegui apagar a chave do cofre do sistema: {e}"))?;
    let _ = std::fs::remove_file(url_file(&home));
    Ok(warnings)
}

#[tauri::command]
pub async fn devbrain_tasks(
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<Value, String> {
    if !allowed_path(&path) {
        return Err("rota não permitida".into());
    }
    let method = match method.as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PATCH" => reqwest::Method::PATCH,
        _ => return Err("método não permitido".into()),
    };
    let (url, key) = credentials()?;
    parse_json(&request((&url, &key), method, &path, body.as_ref()).await?)
}

/// The reading half of DevBrain's MCP server, for the panel.
#[tauri::command]
pub async fn devbrain_read(tool: String, arguments: Value) -> Result<Value, String> {
    if !matches!(
        tool.as_str(),
        "list_context_files" | "read_context_file" | "list_skills" | "get_skill"
    ) {
        return Err("ferramenta não permitida".into());
    }
    let (url, key) = credentials()?;
    let call = json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": tool, "arguments": arguments },
    });
    let body = request((&url, &key), reqwest::Method::POST, "/api/mcp", Some(&call)).await?;
    tool_result(&parse_json(&body)?)
}

fn tool_result(reply: &Value) -> Result<Value, String> {
    if let Some(message) = reply.pointer("/error/message").and_then(Value::as_str) {
        return Err(message.to_string());
    }
    let text = reply
        .pointer("/result/content/0/text")
        .and_then(Value::as_str)
        .ok_or("Resposta inesperada do DevBrain")?;
    if reply.pointer("/result/isError").and_then(Value::as_bool) == Some(true) {
        return Err(text.to_string());
    }
    serde_json::from_str(text).map_err(|_| "Resposta inesperada do DevBrain".to_string())
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct ModelOption {
    id: String,
    label: String,
}

/// What the account may run, from the cache the CLI itself keeps: it has no
/// listing command, and a hardcoded list goes stale with every release.
fn models_from_cache(raw: &str) -> Vec<ModelOption> {
    let cache = serde_json::from_str::<Value>(raw).unwrap_or_default();
    let mut models: Vec<&Value> = cache
        .get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|m| m.get("visibility").and_then(Value::as_str).unwrap_or("list") == "list")
        .collect();
    models.sort_by_key(|m| m.get("priority").and_then(Value::as_i64).unwrap_or(999));
    models
        .into_iter()
        .filter_map(|m| {
            let id = m.get("slug")?.as_str()?.to_string();
            let label = m.get("display_name").and_then(Value::as_str).unwrap_or(&id);
            Some(ModelOption { label: label.to_string(), id })
        })
        .collect()
}

#[tauri::command]
pub async fn devbrain_codex_models() -> Result<Vec<ModelOption>, String> {
    let home = home()?;
    let root = crate::profiles::roots(&home)
        .into_iter()
        .find(|(id, _)| *id == crate::profiles::active(&home))
        .map_or_else(|| PathBuf::from(&home), |(_, root)| root);
    Ok(std::fs::read_to_string(root.join(".codex/models_cache.json"))
        .map(|raw| models_from_cache(&raw))
        .unwrap_or_default())
}

/// Save one attachment where the agent can open it, and say where.
#[tauri::command]
pub async fn devbrain_attachment(
    task_id: String,
    attachment_id: String,
    name: String,
) -> Result<String, String> {
    if !is_uuid(&task_id) || !is_uuid(&attachment_id) {
        return Err("anexo inválido".into());
    }
    let (url, key) = credentials()?;
    let path = format!("/api/tasks/{task_id}/attachments/{attachment_id}");
    let body = request((&url, &key), reqwest::Method::GET, &path, None).await?;
    let dir = Path::new(&home()?)
        .join(".canopy/devbrain/anexos")
        .join(&task_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // The id keeps two attachments with one name apart.
    let file = dir.join(format!("{}-{}", &attachment_id[..8], attachment_name(&name)));
    std::fs::write(&file, body).map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str = "https://brain.example.com";

    #[test]
    fn the_address_is_the_hub_with_or_without_the_mcp_path() {
        for raw in [
            "https://brain.example.com",
            " https://brain.example.com/ ",
            "https://brain.example.com/api/mcp",
            "https://brain.example.com/api/mcp/",
        ] {
            assert_eq!(normalize_url(raw).unwrap(), URL);
        }
        assert_eq!(normalize_url("https://x.com/brain/api/mcp").unwrap(), "https://x.com/brain");
        for bad in ["brain.example.com", "file:///etc", "https://u:p@x.com", "https://x.com?a=1", ""] {
            assert!(normalize_url(bad).is_err(), "{bad}");
        }
        assert!(is_insecure("http://203.0.113.4:3000"));
        assert!(!is_insecure("http://localhost:3000"));
        assert!(!is_insecure(URL));
    }

    #[test]
    fn only_task_routes_are_reachable() {
        for ok in ["/api/tasks", "/api/tasks?projects=a,b", "/api/tasks/claim", "/api/tasks/projects"] {
            assert!(allowed_path(ok), "{ok}");
        }
        for bad in ["/api/agents/worker", "/api/tasksx", "/api/tasks/../agents", "/api/tasks/%2e%2e/agents", "@evil.com/api/tasks", ""] {
            assert!(!allowed_path(bad), "{bad}");
        }
    }

    #[test]
    fn claude_keeps_everything_else_and_removal_is_only_ours() {
        let mut cfg = json!({ "userID": "x", "mcpServers": { "canopy": { "command": "c" } } });
        assert!(claude_config(&mut cfg, URL, Some("dvb_a")).unwrap());
        assert!(!claude_config(&mut cfg, URL, Some("dvb_a")).unwrap());
        assert_eq!(cfg["mcpServers"]["devbrain"]["url"], "https://brain.example.com/api/mcp");
        assert_eq!(cfg["mcpServers"]["devbrain"]["headers"]["Authorization"], "Bearer dvb_a");
        assert!(!claude_config(&mut cfg, "https://other.example", None).unwrap());
        assert!(claude_config(&mut cfg, URL, None).unwrap());
        assert_eq!(cfg, json!({ "userID": "x", "mcpServers": { "canopy": { "command": "c" } } }));
    }

    #[test]
    fn codex_is_spliced_updated_and_restored() {
        let before = "# mine\nmodel = \"x\"\n\n[mcp_servers.canopy]\ncommand = \"c\"\n\n[tui]\na = 1\n";
        let on = codex_config(before, URL, Some("dvb_a")).unwrap().unwrap();
        let parsed: toml::Table = on.parse().unwrap();
        let server = &parsed["mcp_servers"]["devbrain"];
        assert_eq!(server["url"].as_str(), Some("https://brain.example.com/api/mcp"));
        assert_eq!(server["http_headers"]["Authorization"].as_str(), Some("Bearer dvb_a"));
        assert!(on.starts_with("# mine"));
        assert_eq!(codex_config(&on, URL, Some("dvb_a")).unwrap(), None);
        let rotated = codex_config(&on, URL, Some("dvb_b")).unwrap().unwrap();
        assert!(!rotated.contains("dvb_a"));
        assert_eq!(codex_config(&rotated, "https://other.example", None).unwrap(), None);
        assert_eq!(codex_config(&rotated, URL, None).unwrap().as_deref(), Some(before));
    }

    #[test]
    fn codex_refuses_what_it_cannot_edit_safely() {
        assert!(codex_config("model = ", URL, Some("k")).is_err());
        let inline = "[mcp_servers]\ndevbrain = { url = \"https://a\" }\n";
        assert!(codex_config(inline, URL, Some("k")).is_err());
    }

    #[test]
    fn tool_replies_carry_json_or_the_servers_own_error() {
        let ok = json!({ "result": { "content": [{ "type": "text", "text": "{\"files\":[\"a\"]}" }] } });
        assert_eq!(tool_result(&ok).unwrap()["files"][0], "a");
        let refused = json!({ "result": { "isError": true, "content": [{ "type": "text", "text": "Projeto desativado" }] } });
        assert_eq!(tool_result(&refused).unwrap_err(), "Projeto desativado");
    }

    /// One canned answer on a local port; hands back the request it received.
    async fn hub(status: &'static str, body: &'static str) -> (String, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let served = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut seen = vec![0; 8192];
            let n = socket.read(&mut seen).await.unwrap();
            let reply = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(reply.as_bytes()).await.unwrap();
            String::from_utf8_lossy(&seen[..n]).to_lowercase()
        });
        (url, served)
    }

    #[tokio::test]
    async fn requests_carry_the_key_and_errors_never_do() {
        let (url, served) = hub("200 OK", r#"{"projects":[]}"#).await;
        let body = request((&url, "dvb_k"), reqwest::Method::GET, "/api/tasks/projects", None)
            .await
            .unwrap();
        assert!(parse_json(&body).unwrap()["projects"].is_array());
        let seen = served.await.unwrap();
        assert!(seen.starts_with("get /api/tasks/projects "));
        assert!(seen.contains("authorization: bearer dvb_k"));
        // The hub refuses requests that carry a browser origin.
        assert!(!seen.contains("origin:"));

        let (url, _served) = hub("409 Conflict", r#"{"error":"Tarefa encerrada"}"#).await;
        let refused = request((&url, "dvb_k"), reqwest::Method::GET, "/api/tasks", None).await;
        assert_eq!(refused.unwrap_err(), "Tarefa encerrada");

        let (url, _served) = hub("401 Unauthorized", "").await;
        let refused = request((&url, "dvb_k"), reqwest::Method::GET, "/api/tasks", None)
            .await
            .unwrap_err();
        assert!(refused.contains("chave") && !refused.contains("dvb_k"));
    }

    #[test]
    fn a_refused_form_says_which_field() {
        let body = br#"{"error":"Dados invalidos","fieldErrors":{"branch":["Informe a branch"]}}"#;
        assert_eq!(server_error(400, body), "Dados invalidos: Informe a branch");
        let same = br#"{"error":"Passa de 10 MB","fieldErrors":{"attachments":["Passa de 10 MB"]}}"#;
        assert_eq!(server_error(400, same), "Passa de 10 MB");
    }

    #[test]
    fn models_come_visible_and_in_the_clis_order() {
        let raw = r#"{"models":[{"slug":"b","priority":2},{"slug":"x","visibility":"hide"},
            {"slug":"a","display_name":"A","priority":1,"visibility":"list"}]}"#;
        let ids: Vec<_> = models_from_cache(raw).into_iter().map(|m| (m.id, m.label)).collect();
        assert_eq!(ids, [("a".into(), "A".into()), ("b".into(), "b".into())]);
        assert!(models_from_cache("").is_empty());
    }

    #[test]
    fn attachment_names_stay_inside_their_folder() {
        assert_eq!(attachment_name("../../.bashrc"), "bashrc");
        assert_eq!(attachment_name("print 1.png"), "print 1.png");
        assert_eq!(attachment_name(".."), "anexo");
    }

    #[cfg(unix)]
    #[test]
    fn the_key_is_written_private_and_through_a_symlink() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("ztide-devbrain-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let real = dir.join("real.json");
        let link = dir.join("link.json");
        std::fs::write(&real, "{}").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        write_private(&link, "novo").unwrap();
        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "novo");
        assert_eq!(std::fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o600);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
