//! `~/.ssh`, read-only.
//!
//! Ported from `src/shared/sshconfig.ts` (the parser) and
//! `src/main/services/sshKeys.ts` (the key scan). Both are pure reads: nothing
//! here writes, starts an agent, or opens a connection.
//!
//! The parser is a line-for-line port rather than a dependency because the
//! behaviour that matters is OpenSSH's own: `Host` blocks, first-value-wins,
//! and wildcard blocks supplying defaults for names they match. A library that
//! resolved differently would import a host list the real `ssh` does not agree
//! with.

use base64::Engine as _;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

/// Translate an OpenSSH host pattern into a matcher (`*` and `?` are the
/// wildcards). `!` is a legal negator in a pattern and is treated as a
/// non-match, which is what the TS parser does too.
fn pattern_matches(pattern: &str, alias: &str) -> bool {
    if pattern == alias {
        return true;
    }
    if !pattern.contains('*') && !pattern.contains('?') {
        return false;
    }
    let mut re = String::from("^");
    for ch in pattern.chars() {
        match ch {
            '*' => re.push_str(".*"),
            '?' => re.push('.'),
            c => {
                if "\\.+^${}()|[]".contains(c) {
                    re.push('\\');
                }
                re.push(c);
            }
        }
    }
    re.push('$');
    match simple_regex(&re, alias) {
        Some(v) => v,
        None => false,
    }
}

/// A tiny matcher for the regex above, so this module needs no regex crate.
///
/// The only constructs the pattern above can produce are literals, `.` and
/// `.*`, so a two-pointer walk is enough and is exact for that subset.
fn simple_regex(pattern: &str, text: &str) -> Option<bool> {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    // Anchored at both ends by construction.
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_pi, mut star_ti) = (usize::MAX, 0usize);

    while ti < t.len() {
        if pi + 1 < p.len() && p[pi] == '.' && p[pi + 1] == '*' {
            star_pi = pi;
            star_ti = ti;
            pi += 2;
            continue;
        }
        if pi < p.len() && (p[pi] == '.' || (p[pi] == '\\' && pi + 1 < p.len() && p[pi + 1] == t[ti])) {
            pi += if p[pi] == '\\' { 2 } else { 1 };
            ti += 1;
            continue;
        }
        if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
            continue;
        }
        if star_pi != usize::MAX {
            star_ti += 1;
            ti = star_ti;
            pi = star_pi;
            continue;
        }
        return Some(false);
    }
    while pi < p.len() {
        if pi + 1 < p.len() && p[pi] == '.' && p[pi + 1] == '*' {
            pi += 2;
        } else {
            return Some(false);
        }
    }
    Some(true)
}

/// The names a `Host` line names, minus the wildcard ones.
fn is_pattern(p: &str) -> bool {
    p.contains('*') || p.contains('?') || p.contains('!')
}

struct Block {
    patterns: Vec<String>,
    values: Map<String, Value>,
}

/// The same walk `parseSshConfig` does: collect `Host` blocks, drop `Match`
/// blocks, then for every concrete name let wildcard blocks fill in defaults
/// it did not set itself.
pub fn parse_config(text: &str, home: &Path) -> Vec<Value> {
    let mut blocks: Vec<Block> = Vec::new();

    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        // `Key value`, `Key=value` and quoted values are all legal.
        let Some((key, value)) = split_directive(line) else {
            continue;
        };
        let key = key.to_ascii_lowercase();
        let value = value.trim().trim_matches('"').to_string();

        if key == "host" {
            blocks.push(Block {
                patterns: value.split_whitespace().map(str::to_string).collect(),
                values: Map::new(),
            });
            continue;
        }
        // Directives before the first Host block, and Match blocks, are ignored.
        let Some(current) = blocks.last_mut() else {
            continue;
        };
        if key == "match" {
            // A Match block ends the one before it without being one.
            blocks.push(Block {
                patterns: vec!["\0match".to_string()],
                values: Map::new(),
            });
            continue;
        }
        if !current.values.contains_key(&key) {
            current.values.insert(key, Value::String(value));
        }
    }

    blocks.retain(|b| b.patterns.iter().any(|p| !is_pattern(p)));

    let mut out = Vec::new();
    for (i, block) in blocks.iter().enumerate() {
        for alias in block.patterns.iter().filter(|p| !is_pattern(p)) {
            // Later-matching wildcard blocks supply defaults; first value wins,
            // which is what OpenSSH does.
            let mut merged = block.values.clone();
            for (j, other) in blocks.iter().enumerate() {
                if i == j {
                    continue;
                }
                if !other
                    .patterns
                    .iter()
                    .any(|p| is_pattern(p) && pattern_matches(p, alias))
                {
                    continue;
                }
                for (k, v) in other.values.iter() {
                    merged.entry(k.clone()).or_insert_with(|| v.clone());
                }
            }

            let take = |k: &str| merged.get(k).and_then(Value::as_str).map(str::to_string);
            let mut extras = Map::new();
            for (k, v) in merged.iter() {
                if !matches!(
                    k.as_str(),
                    "hostname" | "user" | "port" | "identityfile" | "identityagent" | "proxyjump"
                ) {
                    extras.insert(k.clone(), v.clone());
                }
            }

            // `~` is expanded here so the renderer never has to guess the home
            // directory.
            let identity_file = take("identityfile").map(|f| match f.strip_prefix('~') {
                Some(rest) => home.join(rest.trim_start_matches(['/', '\\'])).display().to_string(),
                None => f,
            });

            let mut host = json!({
                "alias": alias,
                "hostName": take("hostname").unwrap_or_else(|| alias.clone()),
                "user": take("user").unwrap_or_default(),
                "port": take("port")
                    .and_then(|p| p.parse::<u16>().ok())
                    .filter(|p| *p > 0)
                    .unwrap_or(22),
                "extras": extras,
            });
            if let Some(v) = identity_file {
                host["identityFile"] = Value::String(v);
            }
            if let Some(v) = take("identityagent") {
                host["identityAgent"] = Value::String(v);
            }
            if let Some(v) = take("proxyjump") {
                host["proxyJump"] = Value::String(v);
            }
            out.push(host);
        }
    }
    out
}

/// `Key value` / `Key=value` / `Key = "value"`, split into its two halves.
fn split_directive(line: &str) -> Option<(String, String)> {
    let mut end = 0;
    for (i, c) in line.char_indices() {
        if c.is_whitespace() || c == '=' {
            end = i;
            break;
        }
        end = i + c.len_utf8();
    }
    if end == 0 {
        return None;
    }
    let key = &line[..end];
    if !key.chars().all(|c| c.is_alphanumeric() || c == '-') {
        return None;
    }
    let rest = line[end..].trim_start();
    let value = rest.strip_prefix('=').unwrap_or(rest).trim_start();
    Some((key.to_string(), value.to_string()))
}

pub fn read_config(app: &tauri::AppHandle) -> Result<Value, String> {

    let home = super::storage::home(app)?;
    let path: PathBuf = home.join(".ssh").join("config");

    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(json!({
            "ok": true,
            "path": path.display().to_string(),
            "hosts": parse_config(&text, &home),
        })),
        Err(e) => {
            let error = if e.kind() == std::io::ErrorKind::NotFound {
                format!("No SSH config found at {}", path.display())
            } else {
                e.to_string()
            };
            Ok(json!({
                "ok": false,
                "path": path.display().to_string(),
                "error": error,
            }))
        }
    }
}

/// Names this scan must never report as a key, because they are `ssh`'s own
/// bookkeeping rather than a private key.
const IGNORED: &[&str] = &[
    "config",
    "known_hosts",
    "known_hosts.old",
    "authorized_keys",
    "agent.sock",
    "environment",
    "rc",
];

const OPENSSH_MAGIC: &[u8] = b"openssh-key-v1\0";

/// Whether a private key needs a passphrase, given the start of the file.
///
/// The legacy PEM formats say so in a header. OpenSSH's own container does not:
/// it names its cipher in the first field, and `none` is the unencrypted one.
/// Guessing "encrypted" here is the failure that makes a good key look broken,
/// so an unparseable file answers `false` and lets the connection report a real
/// authentication error.
pub fn is_encrypted_private_key(head: &str) -> bool {
    if head.contains("ENCRYPTED") {
        return true;
    }
    if !head.contains("OPENSSH PRIVATE KEY") {
        return false;
    }
    let Some(body_start) = head.find("-----") else {
        return false;
    };
    let body: String = head[body_start..]
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    // The header's trailing dashes leave `BEGIN`, `OPENSSH` ... in the string;
    // strip the non-base64 prefix by skipping to the first base64 run.
    let Some(b64) = body.find(|c: char| c.is_ascii_alphanumeric() || c == '+' || c == '/') else {
        return false;
    };
    let Ok(buf) = base64::engine::general_purpose::STANDARD.decode(&body[b64..]) else {
        return false;
    };
    if !buf.starts_with(OPENSSH_MAGIC) {
        return false;
    }
    let mut at = OPENSSH_MAGIC.len();
    // string ciphername: uint32 length, then that many bytes.
    let Some(len_bytes) = buf.get(at..at + 4) else {
        return false;
    };
    let len = u32::from_be_bytes([len_bytes[0], len_bytes[1], len_bytes[2], len_bytes[3]]) as usize;
    if len == 0 || len > 64 {
        return false;
    }
    at += 4;
    let Some(cipher) = buf.get(at..at + len) else {
        return false;
    };
    cipher != b"none"
}

/// The algorithm, read from the matching `.pub`.
///
/// OpenSSH does not put it in the private file's first line, and reading
/// further into a private key just to label it is not worth doing.
fn algorithm_from_pub(private: &Path) -> Option<String> {
    let pub_path = PathBuf::from(format!("{}.pub", private.display()));
    let text = std::fs::read_to_string(pub_path).ok()?;
    let first = text.split_whitespace().next()?.to_string();
    if let Some(rest) = first.strip_prefix("sk-") {
        let base = rest.strip_suffix("@openssh.com").unwrap_or(rest);
        let base = base.strip_prefix("ssh-").unwrap_or(base);
        let base = base.strip_prefix("ecdsa-sha2-").unwrap_or(base);
        return Some(format!("{} (SECURITY KEY)", base.to_uppercase()));
    }
    if !first.starts_with("ssh-") && !first.starts_with("ecdsa-") {
        return None;
    }
    let base = first.strip_prefix("ssh-").unwrap_or(&first);
    Some(match base {
        "rsa" => "RSA".to_string(),
        "ed25519" => "ED25519".to_string(),
        "dss" => "DSA".to_string(),
        other => match other.strip_prefix("ecdsa-sha2-") {
            Some(curve) => format!("ECDSA {}", curve.to_uppercase()),
            None => other.to_uppercase(),
        },
    })
}

/// Every private key sitting in `~/.ssh`, best-effort.
///
/// Detection only — nothing here is used unless the user picks one.
pub fn default_keys(app: &tauri::AppHandle) -> Result<Value, String> {
    let dir = super::storage::ssh_dir(app)?;
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Ok(Value::Array(Vec::new()));
    };

    let mut keys = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name.ends_with(".pub") || IGNORED.contains(&name.as_str()) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }

        // The first 256 bytes name the format; nothing more is read.
        let Ok(mut file) = std::fs::File::open(&path) else {
            continue;
        };
        let mut head_bytes = vec![0u8; 256.min(meta.len() as usize)];
        use std::io::Read as _;
        let Ok(read) = file.read(&mut head_bytes) else {
            continue;
        };
        head_bytes.truncate(read);
        let head = String::from_utf8_lossy(&head_bytes);

        if !head.contains("PRIVATE KEY-----") || !head.contains("-----BEGIN ") {
            continue;
        }

        keys.push(json!({
            "path": path.display().to_string(),
            "fileName": name,
            "algorithm": algorithm_from_pub(&path),
            "encrypted": is_encrypted_private_key(&head),
        }));
    }

    Ok(Value::Array(keys))
}
