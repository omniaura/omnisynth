use crate::engine::{Change, Controller, Pattern};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    ffi::OsString,
    fs::{self, OpenOptions},
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc, RwLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

struct Request {
    stream: TcpStream,
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}
const MAX_CONCURRENT_CONNECTIONS: usize = 16;
const MAX_PENDING_UNAUTH_CONNECTIONS: usize = 128;
const MAX_ACCEPTS_PER_TICK: usize = 32;
const UNAUTH_HEADER_TIMEOUT: Duration = Duration::from_millis(500);

struct ParsedHead {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    content_length: usize,
}

/// Validate RFC 9110 §5.1 HTTP field-name token bytes (rejects whitespace/controls before `:`).
fn is_valid_http_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'!' | b'#'
                        | b'$'
                        | b'%'
                        | b'&'
                        | b'\''
                        | b'*'
                        | b'+'
                        | b'-'
                        | b'.'
                        | b'^'
                        | b'_'
                        | b'`'
                        | b'|'
                        | b'~'
                )
        })
}

fn is_valid_http_header_value(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b == b'\t' || (b >= 0x20 && b != 0x7f))
}

fn is_valid_http_request_target(target: &str) -> bool {
    !target.is_empty() && target.bytes().all(|b| b > 0x20 && b < 0x7f)
}

fn parse_http_head(head_bytes: &[u8]) -> Result<ParsedHead, u16> {
    let Ok(head) = std::str::from_utf8(head_bytes) else {
        return Err(400);
    };
    let mut lines = head.split("\r\n");
    let first_line = lines.next().unwrap_or("");
    let first: Vec<_> = first_line.split(' ').collect();
    if first.len() != 3
        || !is_valid_http_header_name(first[0])
        || !is_valid_http_request_target(first[1])
        || first[2] != "HTTP/1.1"
    {
        return Err(400);
    }
    let method = first[0].to_string();
    let path = first[1].to_string();
    let mut headers = HashMap::new();
    for line in lines.filter(|line| !line.is_empty()) {
        let Some((key, value)) = line.split_once(':') else {
            return Err(400);
        };
        if !is_valid_http_header_name(key) || !is_valid_http_header_value(value) {
            return Err(400);
        }
        let trimmed = value.trim_matches(|c| c == ' ' || c == '\t');
        if headers
            .insert(key.to_ascii_lowercase(), trimmed.to_string())
            .is_some()
        {
            return Err(400);
        }
    }
    if headers.contains_key("transfer-encoding") {
        return Err(400);
    }
    let content_length = match headers.get("content-length") {
        Some(value) => {
            if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(400);
            }
            match value.parse::<usize>() {
                Ok(n) if n <= 8192 => n,
                _ => return Err(413),
            }
        }
        None if method == "GET" => 0,
        None => return Err(411),
    };
    Ok(ParsedHead {
        method,
        path,
        headers,
        content_length,
    })
}

fn check_request_auth(
    headers: &HashMap<String, String>,
    token: &str,
    port: u16,
) -> Result<(), (u16, &'static str)> {
    let host = headers.get("host").map(String::as_str).unwrap_or("");
    if headers.contains_key("origin")
        || ![format!("127.0.0.1:{port}"), format!("localhost:{port}")].contains(&host.to_string())
    {
        return Err((
            403,
            "Browser origins and non-loopback hosts are not accepted",
        ));
    }
    let expected = format!("Bearer {token}");
    if !headers
        .get("authorization")
        .map(String::as_str)
        .is_some_and(|given| same_secret(given, &expected))
    {
        return Err((401, "Authentication required"));
    }
    Ok(())
}

fn finish_body_with_stop(
    mut stream: TcpStream,
    head: ParsedHead,
    mut bytes: Vec<u8>,
    end: usize,
    stop: Option<&AtomicBool>,
    deadline: Instant,
) -> Result<Request, (TcpStream, u16)> {
    let read_slice = if stop.is_some() {
        Duration::from_millis(200)
    } else {
        Duration::from_secs(1)
    };
    if stream.set_nonblocking(false).is_err()
        || stream.set_read_timeout(Some(read_slice)).is_err()
        || stream
            .set_write_timeout(Some(Duration::from_secs(1)))
            .is_err()
    {
        return Err((stream, 500));
    }
    let mut idle_deadline = Instant::now() + Duration::from_secs(1);
    let length = head.content_length;
    while bytes.len() < end + length {
        if stop.is_some_and(|s| s.load(Ordering::Acquire)) {
            return Err((stream, 503));
        }
        let now = Instant::now();
        if now > deadline || now > idle_deadline {
            return Err((stream, 408));
        }
        let mut chunk = [0; 1024];
        let remaining = (end + length - bytes.len()).min(chunk.len());
        match stream.read(&mut chunk[..remaining]) {
            Ok(0) => return Err((stream, 400)),
            Ok(n) => {
                bytes.extend_from_slice(&chunk[..n]);
                idle_deadline = Instant::now() + Duration::from_secs(1);
            }
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                if stop.is_some_and(|s| s.load(Ordering::Acquire)) {
                    return Err((stream, 503));
                }
                if Instant::now() > idle_deadline {
                    return Err((stream, 408));
                }
            }
            Err(_) => return Err((stream, 408)),
        }
    }
    Ok(Request {
        stream,
        method: head.method,
        path: head.path,
        headers: head.headers,
        body: bytes[end..end + length].to_vec(),
    })
}

struct ActiveConnectionGuard(Arc<AtomicUsize>);
impl Drop for ActiveConnectionGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn try_acquire_slot(active: &Arc<AtomicUsize>) -> Option<ActiveConnectionGuard> {
    let mut cur = active.load(Ordering::Acquire);
    loop {
        if cur >= MAX_CONCURRENT_CONNECTIONS {
            return None;
        }
        match active.compare_exchange_weak(cur, cur + 1, Ordering::AcqRel, Ordering::Acquire) {
            Ok(_) => return Some(ActiveConnectionGuard(active.clone())),
            Err(next) => cur = next,
        }
    }
}

#[cfg(test)]
fn receive_with_stop(
    mut stream: TcpStream,
    stop: Option<&AtomicBool>,
) -> Result<Request, (TcpStream, u16)> {
    // BSD and Linux differ in accepted-socket flag inheritance. The listener
    // polls nonblocking; each accepted connection needs blocking, timed I/O.
    let read_slice = if stop.is_some() {
        Duration::from_millis(200)
    } else {
        Duration::from_secs(1)
    };
    if stream.set_nonblocking(false).is_err()
        || stream.set_read_timeout(Some(read_slice)).is_err()
        || stream
            .set_write_timeout(Some(Duration::from_secs(1)))
            .is_err()
    {
        return Err((stream, 500));
    }
    let deadline = Instant::now() + Duration::from_secs(4);
    let mut idle_deadline = Instant::now() + Duration::from_secs(1);
    let mut bytes = Vec::with_capacity(1024);
    let end = loop {
        if let Some(i) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
        if bytes.len() >= 8192 {
            return Err((stream, 413));
        }
        if stop.is_some_and(|s| s.load(Ordering::Acquire)) {
            return Err((stream, 503));
        }
        let now = Instant::now();
        if now > deadline || now > idle_deadline {
            return Err((stream, 408));
        }
        let mut chunk = [0; 1024];
        match stream.read(&mut chunk) {
            Ok(0) => return Err((stream, 400)),
            Ok(n) => {
                bytes.extend_from_slice(&chunk[..n]);
                idle_deadline = Instant::now() + Duration::from_secs(1);
            }
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                if stop.is_some_and(|s| s.load(Ordering::Acquire)) {
                    return Err((stream, 503));
                }
                if Instant::now() > idle_deadline {
                    return Err((stream, 408));
                }
            }
            Err(_) => return Err((stream, 408)),
        }
    };
    let head = match parse_http_head(&bytes[..end]) {
        Ok(h) => h,
        Err(status) => return Err((stream, status)),
    };
    finish_body_with_stop(stream, head, bytes, end, stop, deadline)
}

#[cfg(test)]
fn receive(stream: TcpStream) -> Result<Request, (TcpStream, u16)> {
    receive_with_stop(stream, None)
}

pub const APP_ID: &str = "com.omniaura.omnisynth.bevy-slice";
pub struct Bridge {
    pub path: PathBuf,
    token: String,
    #[cfg(unix)]
    identity: Option<(u64, u64)>,
    stopping: Arc<AtomicBool>,
    shutdown_gate: Arc<RwLock<bool>>,
    thread: Option<thread::JoinHandle<()>>,
}

fn has_disallowed_path_syntax(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        if path
            .as_os_str()
            .as_bytes()
            .iter()
            .any(|&b| b < 0x20 || b == 0x7f)
        {
            return true;
        }
    }
    if let Some(s) = path.to_str() {
        if s.bytes().any(|b| b < 0x20 || b == 0x7f) {
            return true;
        }
        // Reject UNC (`\\server\share`, `//server/share`), verbatim (`\\?\...`), and device-namespace (`\\.\...`) prefixes.
        if s.starts_with("\\\\") || s.starts_with("//") {
            return true;
        }
        if cfg!(target_os = "windows") {
            for seg in s.split(['\\', '/']) {
                let trimmed = seg.trim_end_matches([' ', '.']);
                if seg.trim_end_matches(' ') == ".."
                    || (seg.len() >= 2 && trimmed.is_empty() && seg.contains(".."))
                {
                    return true;
                }
            }
        }
    }
    for component in path.components() {
        if matches!(component, std::path::Component::ParentDir) {
            return true;
        }
        #[cfg(windows)]
        if let std::path::Component::Prefix(prefix) = component
            && !matches!(prefix.kind(), std::path::Prefix::Disk(_))
        {
            return true;
        }
    }
    false
}

fn non_empty_absolute_path(val: Option<OsString>) -> Option<PathBuf> {
    let raw = val?;
    if raw.is_empty() {
        return None;
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() || has_disallowed_path_syntax(&path) {
        return None;
    }
    Some(path)
}

fn resolve_data_dir_from(
    home: Option<OsString>,
    appdata: Option<OsString>,
    xdg_config_home: Option<OsString>,
) -> Result<PathBuf, String> {
    if cfg!(target_os = "macos") {
        let home = non_empty_absolute_path(home).ok_or_else(|| {
            "HOME must be set to an absolute path (or pass --data-dir)".to_string()
        })?;
        Ok(home.join("Library/Application Support/OmniSynth Bevy Slice"))
    } else if cfg!(target_os = "windows") {
        let appdata = non_empty_absolute_path(appdata).ok_or_else(|| {
            "APPDATA must be set to an absolute path (or pass --data-dir)".to_string()
        })?;
        Ok(appdata.join("OmniSynth Bevy Slice"))
    } else {
        if let Some(xdg) = non_empty_absolute_path(xdg_config_home) {
            return Ok(xdg.join("omnisynth-bevy-slice"));
        }
        let home = non_empty_absolute_path(home).ok_or_else(|| {
            "HOME or an absolute XDG_CONFIG_HOME must be set (or pass --data-dir)".to_string()
        })?;
        Ok(home.join(".config").join("omnisynth-bevy-slice"))
    }
}

pub fn data_dir() -> Result<PathBuf, String> {
    resolve_data_dir_from(
        std::env::var_os("HOME"),
        std::env::var_os("APPDATA"),
        std::env::var_os("XDG_CONFIG_HOME"),
    )
}

/// Constant-time comparison so response timing does not reveal bearer token bytes.
fn same_secret(given: &str, expected: &str) -> bool {
    let a = given.as_bytes();
    let b = expected.as_bytes();
    let mut diff = a.len() ^ b.len();
    for (i, &exp) in b.iter().enumerate() {
        let got = a.get(i).copied().unwrap_or(0);
        diff |= usize::from(std::hint::black_box(got ^ exp));
    }
    std::hint::black_box(diff) == 0
}
/// Normalize away trailing `/` and non-leading `.` segments so POSIX `lstat(2)` and
/// `open(2)` with `O_NOFOLLOW` inspect the final symlink component itself instead of
/// following it through a trailing slash or `/.`.
fn normalize_lexical_path(path: &Path) -> PathBuf {
    path.components().collect()
}

/// Reject parent-directory traversal (`..`) and symlinked ancestor components along `path`
/// (permitting macOS top-level OS links `/tmp`, `/var`, and `/etc` so `std::env::temp_dir()` works on macOS).
pub(crate) fn reject_symlink_ancestors(path: &Path) -> std::io::Result<()> {
    if has_disallowed_path_syntax(path) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing unsafe traversal, control-character, UNC, or device-namespace path",
        ));
    }
    let normalized = normalize_lexical_path(path);
    let mut cur = PathBuf::new();
    for component in normalized.components() {
        if matches!(component, std::path::Component::ParentDir) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Refusing parent-directory traversal in path",
            ));
        }
        cur.push(component.as_os_str());
        if cur == normalized {
            break;
        }
        if cfg!(target_os = "macos") && matches!(cur.to_str(), Some("/tmp" | "/var" | "/etc")) {
            continue;
        }
        if let Ok(meta) = fs::symlink_metadata(&cur)
            && (meta.file_type().is_symlink() || !meta.file_type().is_dir())
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Refusing symlink or non-directory ancestor path",
            ));
        }
    }
    Ok(())
}

/// Reject an output file path whose target or any ancestor is a symlink or non-regular file.
pub(crate) fn reject_symlink_output_path(path: &Path) -> std::io::Result<()> {
    let normalized = normalize_lexical_path(path);
    reject_symlink_ancestors(&normalized)?;
    if let Ok(meta) = fs::symlink_metadata(&normalized)
        && !meta.file_type().is_file()
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing symlink or non-regular output path",
        ));
    }
    Ok(())
}

fn create_private_dir(directory: &Path) -> std::io::Result<()> {
    if !directory.is_absolute() || has_disallowed_path_syntax(directory) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing relative, traversal, UNC, or device-namespace bridge data directory",
        ));
    }
    let normalized = normalize_lexical_path(directory);
    reject_symlink_ancestors(&normalized)?;
    if let Ok(meta) = fs::symlink_metadata(&normalized)
        && !meta.file_type().is_dir()
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing symlink or non-directory bridge data path",
        ));
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    // Create missing segments one component at a time while checking `symlink_metadata()`
    // at every step so recursive creation can never follow an existing or raced symlink.
    let mut cur = PathBuf::new();
    for component in normalized.components() {
        cur.push(component.as_os_str());
        if matches!(
            component,
            std::path::Component::RootDir | std::path::Component::Prefix(_)
        ) {
            continue;
        }
        if cfg!(target_os = "macos") && matches!(cur.to_str(), Some("/tmp" | "/var" | "/etc")) {
            continue;
        }
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        "Refusing symlink or non-directory bridge data path",
                    ));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => match builder.create(&cur) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let meta = fs::symlink_metadata(&cur)?;
                    if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::InvalidInput,
                            "Refusing symlink or non-directory bridge data path",
                        ));
                    }
                }
                Err(e) => return Err(e),
            },
            Err(err) => return Err(err),
        }
    }
    reject_symlink_ancestors(&normalized)?;
    let meta = fs::symlink_metadata(&normalized)?;
    if !meta.file_type().is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing symlink or non-directory bridge data path",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
        let mut opts = OpenOptions::new();
        opts.read(true);
        #[cfg(target_os = "macos")]
        opts.custom_flags(0x0100 | 0x0010_0000); // O_NOFOLLOW | O_DIRECTORY
        #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
        opts.custom_flags(0x20000 | 0x10000); // O_NOFOLLOW | O_DIRECTORY
        #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
        opts.custom_flags(0x8000 | 0x4000); // O_NOFOLLOW | O_DIRECTORY
        #[cfg(not(any(
            target_os = "macos",
            all(
                target_os = "linux",
                any(target_arch = "x86_64", target_arch = "aarch64")
            )
        )))]
        compile_error!("Unsupported Unix target: define O_NOFOLLOW | O_DIRECTORY flags explicitly");
        let dir_file = opts.open(&normalized)?;
        let fd_meta = dir_file.metadata()?;
        if !fd_meta.file_type().is_dir()
            || fd_meta.dev() != meta.dev()
            || fd_meta.ino() != meta.ino()
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Refusing symlink or swapped bridge data directory",
            ));
        }
        reject_symlink_ancestors(&normalized)?;
        let post_meta = fs::symlink_metadata(&normalized)?;
        if !post_meta.file_type().is_dir()
            || post_meta.dev() != fd_meta.dev()
            || post_meta.ino() != fd_meta.ino()
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Refusing symlink or swapped bridge data directory",
            ));
        }
        // Uses fchmod(2) on the open O_NOFOLLOW|O_DIRECTORY descriptor (no path-based chmod race).
        dir_file.set_permissions(fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

const MAX_BRIDGE_DISCOVERY_BYTES: u64 = 64 * 1024;

fn read_bridge_discovery_bounded(path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_BRIDGE_DISCOVERY_BYTES {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x0100 | 0x0004); // O_NOFOLLOW | O_NONBLOCK
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x20000 | 0x0800); // O_NOFOLLOW | O_NONBLOCK
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x8000 | 0x0800); // O_NOFOLLOW | O_NONBLOCK
    }
    #[cfg(all(
        unix,
        not(any(
            target_os = "macos",
            all(
                target_os = "linux",
                any(target_arch = "x86_64", target_arch = "aarch64")
            )
        ))
    ))]
    compile_error!("Unsupported Unix target: define O_NOFOLLOW | O_NONBLOCK flags explicitly");
    let file = options.open(path).ok()?;
    let fd_meta = file.metadata().ok()?;
    if !fd_meta.file_type().is_file() || fd_meta.len() > MAX_BRIDGE_DISCOVERY_BYTES {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if fd_meta.dev() != meta.dev() || fd_meta.ino() != meta.ino() {
            return None;
        }
    }
    let mut buf = Vec::new();
    file.take(MAX_BRIDGE_DISCOVERY_BYTES + 1)
        .read_to_end(&mut buf)
        .ok()?;
    if buf.len() as u64 > MAX_BRIDGE_DISCOVERY_BYTES {
        return None;
    }
    String::from_utf8(buf).ok()
}
fn reply(request: Request, status: u16, body: Value) {
    respond(request.stream, status, body);
}
fn respond(mut stream: TcpStream, status: u16, body: Value) {
    let body = if status == 202 {
        String::new()
    } else {
        body.to_string()
    };
    let response = format!(
        "HTTP/1.1 {status} Response\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
}

fn catalog() -> Value {
    json!([
        {"name":"set_pattern","description":"Replace the native 16-step MIDI pattern. Returns an accepted revision; poll get_state.applied_revision for audio-thread application.","inputSchema":{"type":"object","additionalProperties":false,"required":["notes","bpm","gain","waveform"],"properties":{"notes":{"type":"array","minItems":16,"maxItems":16,"items":{"anyOf":[{"type":"integer","minimum":24,"maximum":96},{"type":"null"}]}},"bpm":{"type":"number","minimum":40,"maximum":240},"gain":{"type":"number","minimum":0,"maximum":0.25},"waveform":{"enum":["sine","triangle"]}}}},
        {"name":"set_transport","description":"Start from step 1 or stop the native synth.","inputSchema":{"type":"object","additionalProperties":false,"required":["playing"],"properties":{"playing":{"type":"boolean"}}}},
        {"name":"get_state","description":"Read the sample-clock transport and measured output energy.","inputSchema":{"type":"object","additionalProperties":false}}
    ])
}
fn call(control: &Controller, name: &str, args: Value) -> Result<Value, String> {
    match name {
        "set_pattern" => {
            let pattern: Pattern = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let revision = control.send(Change::Pattern(pattern))?;
            Ok(json!({"accepted_revision":revision}))
        }
        "set_transport" => {
            #[derive(serde::Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Transport {
                playing: bool,
            }
            let args: Transport = serde_json::from_value(args).map_err(|e| e.to_string())?;
            Ok(json!({"accepted_revision":control.send(Change::Transport(args.playing))?}))
        }
        "get_state" if args.as_object().is_some_and(|v| v.is_empty()) => {
            Ok(serde_json::to_value(control.meter.snapshot()).unwrap())
        }
        "get_state" => Err("get_state takes an empty object".into()),
        _ => Err("Unknown tool".into()),
    }
}
fn handle(request: Request, token: &str, port: u16, control: &Controller) {
    if let Err((status, msg)) = check_request_auth(&request.headers, token, port) {
        reply(request, status, json!({"error": msg}));
        return;
    }
    if request.method == "GET" && request.path == "/state" {
        reply(
            request,
            200,
            serde_json::to_value(control.meter.snapshot()).unwrap(),
        );
        return;
    }
    if request.method != "POST" || request.path != "/mcp" {
        reply(request, 404, json!({"error":"Not found"}));
        return;
    }
    let Ok(rpc) = serde_json::from_slice::<Value>(&request.body) else {
        reply(request, 400, json!({"error":"Invalid JSON"}));
        return;
    };
    let id = rpc.get("id").cloned().unwrap_or(Value::Null);
    let method = rpc.get("method").and_then(Value::as_str).unwrap_or("");
    if rpc.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        reply(request, 400, json!({"error":"JSON-RPC 2.0 required"}));
        return;
    }
    if method == "notifications/initialized" {
        reply(request, 202, json!({}));
        return;
    }
    let result = match method {
        "initialize" => {
            json!({"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"omnisynth-bevy-slice","version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools":catalog()}),
        "tools/call" => {
            let name = rpc
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            match call(
                control,
                name,
                rpc.pointer("/params/arguments")
                    .cloned()
                    .unwrap_or(json!({})),
            ) {
                Ok(value) => {
                    json!({"content":[{"type":"text","text":value.to_string()}],"isError":false})
                }
                Err(error) => json!({"content":[{"type":"text","text":error}],"isError":true}),
            }
        }
        _ => {
            reply(
                request,
                200,
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}),
            );
            return;
        }
    };
    reply(
        request,
        200,
        json!({"jsonrpc":"2.0","id":id,"result":result}),
    );
}

impl Bridge {
    pub fn start(control: Controller, directory: &Path) -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let mut bytes = [0_u8; 32];
        getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
        let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let dir = normalize_lexical_path(directory);
        create_private_dir(&dir).map_err(|e| e.to_string())?;
        let path = dir.join("bridge.json");
        let mut tmp_nonce = [0_u8; 8];
        getrandom::fill(&mut tmp_nonce).map_err(|e| e.to_string())?;
        let nonce_hex: String = tmp_nonce.iter().map(|b| format!("{b:02x}")).collect();
        let tmp_path = dir.join(format!(".bridge.{}.{nonce_hex}.tmp", std::process::id()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut tmp_file = options.open(&tmp_path).map_err(|e| {
            format!(
                "Cannot create temporary discovery file {}: {e}",
                tmp_path.display()
            )
        })?;
        let discovery = json!({"app_id":APP_ID,"version":env!("CARGO_PKG_VERSION"),"pid":std::process::id(),"port":port,"token":token,"url":format!("http://127.0.0.1:{port}/mcp")});
        if let Err(error) = tmp_file.write_all(discovery.to_string().as_bytes()) {
            drop(tmp_file);
            let _ = fs::remove_file(&tmp_path);
            return Err(error.to_string());
        }
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            tmp_file.metadata().ok().map(|m| (m.dev(), m.ino()))
        };
        drop(tmp_file);
        // Atomically claim `bridge.json` without overwriting an existing file and without
        // exposing a partially written file to concurrent readers.
        if let Err(e) = fs::hard_link(&tmp_path, &path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "Cannot claim {}: {e}. Another slice may be running; inspect a stale file before removing it.",
                path.display()
            ));
        }
        let _ = fs::remove_file(&tmp_path);
        let stopping = Arc::new(AtomicBool::new(false));
        let stop = stopping.clone();
        let shutdown_gate = Arc::new(RwLock::new(false));
        let gate = shutdown_gate.clone();
        let auth = Arc::new(token.clone());
        let active = Arc::new(AtomicUsize::new(0));
        const UNAUTH_EVICT_GRACE: Duration = Duration::from_millis(200);
        const UNAUTH_HEADER_IDLE_TIMEOUT: Duration = Duration::from_millis(200);
        struct PendingConn {
            stream: TcpStream,
            bytes: Vec<u8>,
            header_scan_offset: usize,
            header_end_pos: Option<usize>,
            accepted_at: Instant,
            last_progress: Instant,
            deadline: Instant,
            probed: bool,
        }
        let thread = thread::spawn(move || {
            let mut pending: VecDeque<PendingConn> = VecDeque::new();
            while !stop.load(Ordering::Acquire) {
                let mut read_progressed = false;
                let mut completed_or_dispatched = false;
                let mut accepted = 0;
                while accepted < MAX_ACCEPTS_PER_TICK && !stop.load(Ordering::Acquire) {
                    let accept_now = Instant::now();
                    // When at the pending queue cap, evict an already-probed incomplete socket:
                    // 1. 0-byte idle socket past `UNAUTH_EVICT_GRACE` (or deadline),
                    // 2. partial-header socket stalled past `UNAUTH_EVICT_GRACE` (or deadline),
                    // 3. oldest drip-feeding incomplete socket past `UNAUTH_EVICT_GRACE` since accept
                    //    so 1-byte-per-100ms Slowloris trickles cannot hold the queue for the full deadline.
                    let victim_idx = if pending.len() >= MAX_PENDING_UNAUTH_CONNECTIONS {
                        let idle_empty_victim = pending.iter().position(|c| {
                            c.probed
                                && c.bytes.is_empty()
                                && (accept_now.saturating_duration_since(c.accepted_at)
                                    >= UNAUTH_EVICT_GRACE
                                    || accept_now > c.deadline)
                        });
                        let stalled_partial_victim = idle_empty_victim.or_else(|| {
                            pending.iter().position(|c| {
                                c.probed
                                    && (accept_now.saturating_duration_since(c.last_progress)
                                        >= UNAUTH_EVICT_GRACE
                                        || accept_now > c.deadline)
                            })
                        });
                        let drip_victim = stalled_partial_victim.or_else(|| {
                            pending.iter().position(|c| {
                                c.probed
                                    && accept_now.saturating_duration_since(c.accepted_at)
                                        >= UNAUTH_EVICT_GRACE
                            })
                        });
                        let Some(idx) = drip_victim else {
                            break;
                        };
                        Some(idx)
                    } else {
                        None
                    };
                    match listener.accept() {
                        Ok((stream, _)) => {
                            accepted += 1;
                            if stream.set_nonblocking(true).is_err()
                                || stream
                                    .set_write_timeout(Some(Duration::from_millis(200)))
                                    .is_err()
                            {
                                continue;
                            }
                            if let Some(idx) = victim_idx
                                && let Some(evicted) = pending.remove(idx)
                            {
                                respond(
                                    evicted.stream,
                                    503,
                                    json!({"error":"Bridge busy: too many pending connections"}),
                                );
                            }
                            let accepted_at = Instant::now();
                            pending.push_back(PendingConn {
                                stream,
                                bytes: Vec::with_capacity(512),
                                header_scan_offset: 0,
                                header_end_pos: None,
                                accepted_at,
                                last_progress: accepted_at,
                                deadline: accepted_at + UNAUTH_HEADER_TIMEOUT,
                                probed: false,
                            });
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                        Err(_) => {
                            for conn in pending.drain(..) {
                                respond(conn.stream, 503, json!({"error":"Bridge shutting down"}));
                            }
                            return;
                        }
                    }
                }
                let now = Instant::now();
                let mut next_pending = VecDeque::with_capacity(pending.len());
                for mut conn in pending.drain(..) {
                    conn.probed = true;
                    let mut eof = false;
                    let mut read_err = false;
                    loop {
                        if conn.bytes.len() >= 8192 || conn.header_end_pos.is_some() {
                            break;
                        }
                        let mut chunk = [0_u8; 1024];
                        let max_read = (8192 - conn.bytes.len()).min(chunk.len());
                        match conn.stream.read(&mut chunk[..max_read]) {
                            Ok(0) => {
                                eof = true;
                                break;
                            }
                            Ok(n) => {
                                read_progressed = true;
                                conn.last_progress = now;
                                conn.bytes.extend_from_slice(&chunk[..n]);
                                if let Some(rel) = conn.bytes[conn.header_scan_offset..]
                                    .windows(4)
                                    .position(|w| w == b"\r\n\r\n")
                                {
                                    conn.header_end_pos = Some(conn.header_scan_offset + rel);
                                    break;
                                }
                                conn.header_scan_offset = conn.bytes.len().saturating_sub(3);
                            }
                            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                            Err(_) => {
                                read_err = true;
                                break;
                            }
                        }
                    }
                    if let Some(pos) = conn.header_end_pos {
                        read_progressed = true;
                        completed_or_dispatched = true;
                        let end = pos + 4;
                        let head = match parse_http_head(&conn.bytes[..end]) {
                            Ok(h) => h,
                            Err(status) => {
                                respond(
                                    conn.stream,
                                    status,
                                    json!({"error":"Invalid HTTP request"}),
                                );
                                continue;
                            }
                        };
                        if let Err((status, msg)) = check_request_auth(&head.headers, &auth, port) {
                            respond(conn.stream, status, json!({"error": msg}));
                            continue;
                        }
                        let Some(guard) = try_acquire_slot(&active) else {
                            respond(
                                conn.stream,
                                503,
                                json!({"error":"Bridge busy: too many concurrent connections"}),
                            );
                            continue;
                        };
                        let auth = auth.clone();
                        let control = control.clone();
                        let worker_stop = stop.clone();
                        let worker_gate = gate.clone();
                        let stream = conn.stream;
                        let bytes = conn.bytes;
                        let body_deadline = Instant::now() + Duration::from_secs(4);
                        if thread::Builder::new()
                            .name("omnisynth-bridge-conn".into())
                            .spawn(move || {
                                let _guard = guard;
                                match finish_body_with_stop(
                                    stream,
                                    head,
                                    bytes,
                                    end,
                                    Some(&worker_stop),
                                    body_deadline,
                                ) {
                                    Ok(request) => {
                                        let stopped = worker_gate
                                            .read()
                                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                                        if *stopped {
                                            respond(
                                                request.stream,
                                                503,
                                                json!({"error":"Bridge shutting down"}),
                                            );
                                            return;
                                        }
                                        handle(request, &auth, port, &control);
                                    }
                                    Err((stream, status)) => respond(
                                        stream,
                                        status,
                                        json!({"error":"Invalid or timed out HTTP request"}),
                                    ),
                                }
                            })
                            .is_err()
                        {
                            // Slot guard drops automatically if thread spawn fails.
                        }
                    } else if conn.bytes.len() >= 8192 {
                        respond(conn.stream, 413, json!({"error":"HTTP headers too large"}));
                    } else if eof {
                        respond(conn.stream, 400, json!({"error":"Incomplete HTTP request"}));
                    } else if read_err
                        || now > conn.deadline
                        || now.saturating_duration_since(conn.last_progress)
                            > UNAUTH_HEADER_IDLE_TIMEOUT
                    {
                        respond(
                            conn.stream,
                            408,
                            json!({"error":"Invalid or timed out HTTP request"}),
                        );
                    } else {
                        next_pending.push_back(conn);
                    }
                }
                pending = next_pending;
                if !completed_or_dispatched
                    && (accepted == 0 || pending.len() >= MAX_PENDING_UNAUTH_CONNECTIONS)
                {
                    // Pace the nonblocking loop even when staggered 1-byte drips set `read_progressed`
                    // so unauthenticated trickle traffic cannot pin the bridge thread at 100% CPU.
                    thread::sleep(Duration::from_millis(if read_progressed { 2 } else { 5 }));
                }
            }
            for conn in pending {
                respond(conn.stream, 503, json!({"error":"Bridge shutting down"}));
            }
        });
        Ok(Self {
            path,
            token,
            #[cfg(unix)]
            identity,
            stopping,
            shutdown_gate,
            thread: Some(thread),
        })
    }
}
impl Drop for Bridge {
    fn drop(&mut self) {
        self.stopping.store(true, Ordering::Release);
        {
            let mut stopped = self
                .shutdown_gate
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            *stopped = true;
        }
        // Every request has a bounded read deadline and write timeout.
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        let identity_ok = {
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                self.identity.is_none_or(|(dev, ino)| {
                    fs::symlink_metadata(&self.path).ok().is_some_and(|m| {
                        m.file_type().is_file() && m.dev() == dev && m.ino() == ino
                    })
                })
            }
            #[cfg(not(unix))]
            {
                true
            }
        };
        if identity_ok
            && read_bridge_discovery_bounded(&self.path)
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .and_then(|v| v.get("token").and_then(Value::as_str).map(str::to_owned))
                .is_some_and(|given| same_secret(&given, &self.token))
        {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fragmented_requests_work_even_when_the_accepted_socket_is_nonblocking() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let worker = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream.set_nonblocking(true).unwrap();
            receive(stream)
                .map(|r| r.body)
                .map_err(|(_, status)| status)
        });
        let mut client = TcpStream::connect(address).unwrap();
        client
            .write_all(b"POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n")
            .unwrap();
        thread::sleep(Duration::from_millis(40));
        client.write_all(b"{}").unwrap();
        assert_eq!(worker.join().unwrap().unwrap(), b"{}");
    }
    #[test]
    fn oversized_bodies_and_stalled_headers_are_bounded() {
        for (wire, expected) in [
            (
                "POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Length: 9999\r\n\r\n",
                413,
            ),
            ("GET /state HTTP/1.1\r\n", 408),
        ] {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let addr = listener.local_addr().unwrap();
            let worker = thread::spawn(move || {
                let (stream, _) = listener.accept().unwrap();
                match receive(stream) {
                    Err((_, status)) => status,
                    Ok(_) => 0,
                }
            });
            let mut client = TcpStream::connect(addr).unwrap();
            client.write_all(wire.as_bytes()).unwrap();
            let started = Instant::now();
            assert_eq!(worker.join().unwrap(), expected);
            assert!(started.elapsed() < Duration::from_secs(3));
        }
    }
    #[test]
    fn constant_time_secret_comparison_handles_matches_mismatches_and_lengths() {
        assert!(same_secret("Bearer abc123", "Bearer abc123"));
        assert!(same_secret("", ""));
        assert!(!same_secret("Bearer abc124", "Bearer abc123"));
        assert!(!same_secret("Xearer abc123", "Bearer abc123"));
        assert!(!same_secret("Bearer abc12", "Bearer abc123"));
        assert!(!same_secret("Bearer abc1234", "Bearer abc123"));
        assert!(!same_secret("", "Bearer abc123"));
        assert!(!same_secret("Bearer abc123", ""));
    }
    #[test]
    fn bridge_start_creates_private_directory_and_discovery_file() {
        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-bridge-test-{}-{hex}",
            std::process::id()
        ));
        let dir = base.join("profile");
        let (mut engine, control) = crate::engine::Engine::new(48000);
        let bridge = Bridge::start(control, &dir).unwrap();
        assert!(bridge.path.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir_mode = fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
            let file_mode = fs::metadata(&bridge.path).unwrap().permissions().mode() & 0o777;
            assert_eq!(dir_mode, 0o700);
            assert_eq!(file_mode, 0o600);
        }
        let path = bridge.path.clone();
        drop(bridge);
        assert!(!path.exists());
        let _ = fs::remove_dir_all(&base);
    }
    #[test]
    fn slowloris_connection_does_not_block_authenticated_requests_or_shutdown() {
        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-slowloris-test-{}-{hex}",
            std::process::id()
        ));
        let dir = base.join("profile");
        let (mut engine, control) = crate::engine::Engine::new(48000);
        let bridge = Bridge::start(control, &dir).unwrap();
        let discovery: Value =
            serde_json::from_str(&fs::read_to_string(&bridge.path).unwrap()).unwrap();
        let port = discovery["port"].as_u64().unwrap() as u16;
        let token = discovery["token"].as_str().unwrap().to_string();

        // Open an unauthenticated stalled Slowloris socket that sends partial POST /mcp headers and never finishes.
        let mut stalled = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stalled.write_all(b"POST /mcp HTTP/1.1\r\n").unwrap();

        // An authenticated request must still complete immediately without waiting for the 4s Slowloris timeout.
        let started = Instant::now();
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        let req = format!(
            "GET /state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        client.write_all(req.as_bytes()).unwrap();
        let mut buf = [0_u8; 1024];
        let n = client.read(&mut buf).unwrap();
        let resp = std::str::from_utf8(&buf[..n]).unwrap();
        assert!(
            resp.starts_with("HTTP/1.1 200 "),
            "unexpected response: {resp}"
        );
        assert!(started.elapsed() < Duration::from_millis(500));

        // Dropping the bridge must also finish promptly even while the stalled client holds its socket open.
        let drop_started = Instant::now();
        drop(bridge);
        assert!(drop_started.elapsed() < Duration::from_millis(500));

        // Completing an authenticated command on a socket opened before drop must NOT execute after shutdown.
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"set_transport","arguments":{"playing":true}}}"#;
        let _ = stalled.write_all(
            format!(
                "Host: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .as_bytes(),
        );
        let _ = stalled.set_read_timeout(Some(Duration::from_secs(1)));
        let mut stalled_buf = [0_u8; 1024];
        if let Ok(sn) = stalled.read(&mut stalled_buf) {
            let stalled_resp = std::str::from_utf8(&stalled_buf[..sn]).unwrap_or("");
            assert!(
                !stalled_resp.starts_with("HTTP/1.1 200 "),
                "post-shutdown request unexpectedly succeeded: {stalled_resp}"
            );
        }
        engine.render(&mut [0.0; 2]);
        assert!(!engine.meter().snapshot().playing);
        assert_eq!(engine.meter().snapshot().applied_revision, 0);
        drop(stalled);
        let _ = fs::remove_dir_all(&base);
    }
    #[cfg(unix)]
    #[test]
    fn create_private_dir_refuses_symlink_and_bounded_reader_refuses_symlink_and_oversized() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-symlink-test-{}-{hex}",
            std::process::id()
        ));
        let real_target = base.join("target");
        fs::create_dir_all(&real_target).unwrap();
        fs::set_permissions(&real_target, fs::Permissions::from_mode(0o755)).unwrap();
        let link_dir = base.join("link-dir");
        symlink(&real_target, &link_dir).unwrap();

        let err = create_private_dir(&link_dir).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);
        // Trailing `/` and `/.` must not bypass lstat/O_NOFOLLOW on symlinked directories.
        let link_with_slash = PathBuf::from(format!("{}/", link_dir.display()));
        let err_slash = create_private_dir(&link_with_slash).unwrap_err();
        assert_eq!(err_slash.kind(), std::io::ErrorKind::InvalidInput);
        let link_with_dot = PathBuf::from(format!("{}/.", link_dir.display()));
        let err_dot = create_private_dir(&link_with_dot).unwrap_err();
        assert_eq!(err_dot.kind(), std::io::ErrorKind::InvalidInput);
        // Target directory permissions must remain untouched (0755, not chmod'd to 0700).
        assert_eq!(
            fs::metadata(&real_target).unwrap().permissions().mode() & 0o777,
            0o755
        );

        // read_bridge_discovery_bounded must reject symlinks and oversized files.
        let real_file = real_target.join("real.json");
        fs::write(&real_file, r#"{"token":"abc"}"#).unwrap();
        let link_file = real_target.join("bridge-link.json");
        symlink(&real_file, &link_file).unwrap();
        assert!(read_bridge_discovery_bounded(&link_file).is_none());
        assert!(read_bridge_discovery_bounded(&real_file).is_some());

        let big_file = real_target.join("big.json");
        fs::write(
            &big_file,
            vec![b'a'; (MAX_BRIDGE_DISCOVERY_BYTES + 16) as usize],
        )
        .unwrap();
        assert!(read_bridge_discovery_bounded(&big_file).is_none());

        let _ = fs::remove_dir_all(&base);
    }
    #[test]
    fn malformed_header_names_with_whitespace_before_colon_are_rejected() {
        assert!(!is_valid_http_header_name("Origin "));
        assert!(!is_valid_http_header_name("Transfer-Encoding "));
        assert!(!is_valid_http_header_name(" Host"));
        assert!(!is_valid_http_header_name(""));
        assert!(is_valid_http_header_name("Authorization"));
        assert!(is_valid_http_header_name("Content-Length"));

        let bad_origin =
            b"GET /state HTTP/1.1\r\nHost: 127.0.0.1:9999\r\nOrigin : https://evil.example\r\n\r\n";
        assert_eq!(parse_http_head(bad_origin).err(), Some(400));
        let bad_te = b"POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:9999\r\nTransfer-Encoding : chunked\r\nContent-Length: 2\r\n\r\n";
        assert_eq!(parse_http_head(bad_te).err(), Some(400));
    }
    #[test]
    fn many_unauthenticated_slowloris_connections_do_not_starve_authenticated_client() {
        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-slowloris-flood-{}-{hex}",
            std::process::id()
        ));
        let dir = base.join("profile");
        let (_engine, control) = crate::engine::Engine::new(48000);
        let bridge = Bridge::start(control, &dir).unwrap();
        let discovery: Value =
            serde_json::from_str(&fs::read_to_string(&bridge.path).unwrap()).unwrap();
        let port = discovery["port"].as_u64().unwrap() as u16;
        let token = discovery["token"].as_str().unwrap().to_string();

        // Open 32 concurrent unauthenticated Slowloris connections (2x worker pool size).
        let mut stalled = Vec::new();
        for _ in 0..32 {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            let _ = s.write_all(b"GET /state HTTP/1.1\r\n");
            stalled.push(s);
        }

        // An authenticated request must still complete immediately with 200 OK.
        let started = Instant::now();
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        let req = format!(
            "GET /state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        client.write_all(req.as_bytes()).unwrap();
        let mut buf = [0_u8; 1024];
        let n = client.read(&mut buf).unwrap();
        let resp = std::str::from_utf8(&buf[..n]).unwrap();
        assert!(
            resp.starts_with("HTTP/1.1 200 "),
            "authenticated request starved by Slowloris: {resp}"
        );
        assert!(started.elapsed() < Duration::from_millis(500));

        drop(stalled);
        drop(bridge);
        let _ = fs::remove_dir_all(&base);
    }
    #[cfg(unix)]
    #[test]
    fn create_private_dir_and_render_wav_refuse_symlink_ancestors_and_targets() {
        use std::os::unix::fs::symlink;
        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-ancestor-test-{}-{hex}",
            std::process::id()
        ));
        let real_parent = base.join("real");
        fs::create_dir_all(&real_parent).unwrap();
        let link_parent = base.join("link");
        symlink(&real_parent, &link_parent).unwrap();

        let err = create_private_dir(&link_parent.join("profile")).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);

        // render_wav must refuse overwriting a symlink target.
        let victim = real_parent.join("victim.txt");
        fs::write(&victim, b"untouched").unwrap();
        let wav_link = real_parent.join("out.wav");
        symlink(&victim, &wav_link).unwrap();
        let (mut engine, control) = crate::engine::Engine::new(48000);
        assert!(crate::audio::render_wav(&wav_link, &control, &mut engine, 1).is_err());
        assert_eq!(fs::read(&victim).unwrap(), b"untouched");

        let _ = fs::remove_dir_all(&base);
    }
    #[test]
    fn unauthenticated_flood_over_queue_cap_does_not_evict_ready_client_or_hang_drop() {
        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-accept-flood-{}-{hex}",
            std::process::id()
        ));
        let dir = base.join("profile");
        let (_engine, control) = crate::engine::Engine::new(48000);
        let bridge = Bridge::start(control, &dir).unwrap();
        let discovery: Value =
            serde_json::from_str(&fs::read_to_string(&bridge.path).unwrap()).unwrap();
        let port = discovery["port"].as_u64().unwrap() as u16;
        let token = discovery["token"].as_str().unwrap().to_string();

        // Connect an authenticated client with complete buffered headers and immediately follow
        // with > MAX_PENDING_UNAUTH_CONNECTIONS (150) silent unauthenticated connections.
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let req = format!(
            "GET /state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        client.write_all(req.as_bytes()).unwrap();

        let mut flood = Vec::with_capacity(150);
        for _ in 0..150 {
            if let Ok(s) = TcpStream::connect(("127.0.0.1", port)) {
                flood.push(s);
            }
        }

        let mut buf = [0_u8; 1024];
        let n = client.read(&mut buf).unwrap();
        let resp = std::str::from_utf8(&buf[..n]).unwrap();
        assert!(
            resp.starts_with("HTTP/1.1 200 "),
            "authenticated client was evicted before read by unauthenticated flood: {resp}"
        );

        // Continuous unauthenticated connect flood must not prevent Bridge::drop() from joining promptly.
        let flood_stop = Arc::new(AtomicBool::new(false));
        let flood_flag = flood_stop.clone();
        let flooder = thread::spawn(move || {
            while !flood_flag.load(Ordering::Relaxed) {
                let _ = TcpStream::connect(("127.0.0.1", port));
            }
        });
        let drop_start = Instant::now();
        drop(bridge);
        assert!(
            drop_start.elapsed() < Duration::from_secs(2),
            "Bridge::drop() stalled under continuous connection flood"
        );
        flood_stop.store(true, Ordering::Relaxed);
        let _ = flooder.join();
        drop(flood);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn delayed_write_authenticated_client_survives_connect_flood_and_strict_http_head() {
        // Strict HTTP head parsing: reject bare LF/control bytes in header values and non-SP whitespace in request line.
        assert!(parse_http_head(b"GET /state HTTP/1.1\r\nHost: 127.0.0.1:80\r\n\r\n").is_ok());
        assert_eq!(
            parse_http_head(b"GET\t/state HTTP/1.1\r\nHost: 127.0.0.1:80\r\n\r\n").err(),
            Some(400)
        );
        assert_eq!(
            parse_http_head(b"GET /state HTTP/1.1\r\nX-Test: a\nb\r\n\r\n").err(),
            Some(400)
        );
        assert_eq!(
            parse_http_head(b"GET /state HTTP/1.1\r\nX-Test: a\x00b\r\n\r\n").err(),
            Some(400)
        );

        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-delayed-flood-{}-{hex}",
            std::process::id()
        ));
        let dir = base.join("profile");
        let (_engine, control) = crate::engine::Engine::new(48000);
        let bridge = Bridge::start(control, &dir).unwrap();
        let discovery: Value =
            serde_json::from_str(&fs::read_to_string(&bridge.path).unwrap()).unwrap();
        let port = discovery["port"].as_u64().unwrap() as u16;
        let token = discovery["token"].as_str().unwrap().to_string();

        // Connect an authenticated client WITHOUT writing headers yet, then launch a concurrent
        // connect flood while the client waits 15ms before sending headers (well within the 200ms
        // grace window).
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let flooder = thread::spawn(move || {
            let mut flood = Vec::with_capacity(150);
            for _ in 0..150 {
                if let Ok(s) = TcpStream::connect(("127.0.0.1", port)) {
                    flood.push(s);
                }
            }
            flood
        });
        thread::sleep(Duration::from_millis(15));
        let req = format!(
            "GET /state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        client.write_all(req.as_bytes()).unwrap();

        let mut buf = [0_u8; 1024];
        let n = client.read(&mut buf).unwrap();
        let resp = std::str::from_utf8(&buf[..n]).unwrap();
        assert!(
            resp.starts_with("HTTP/1.1 200 "),
            "delayed-write authenticated client was evicted during grace window by connect flood: {resp}"
        );

        let flood = flooder.join().unwrap();
        drop(flood);
        drop(bridge);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn unauth_partial_header_slowloris_flood_does_not_starve_authenticated_client() {
        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-partial-slowloris-{}-{hex}",
            std::process::id()
        ));
        let dir = base.join("profile");
        let (_engine, control) = crate::engine::Engine::new(48000);
        let bridge = Bridge::start(control, &dir).unwrap();
        let discovery: Value =
            serde_json::from_str(&fs::read_to_string(&bridge.path).unwrap()).unwrap();
        let port = discovery["port"].as_u64().unwrap() as u16;
        let token = discovery["token"].as_str().unwrap().to_string();

        // Fill the pending queue past MAX_PENDING_UNAUTH_CONNECTIONS with 1-byte stalled partial headers.
        let mut stalled = Vec::with_capacity(140);
        for _ in 0..140 {
            if let Ok(mut s) = TcpStream::connect(("127.0.0.1", port)) {
                let _ = s.write_all(b"G");
                stalled.push(s);
            }
        }
        // Wait slightly past UNAUTH_EVICT_GRACE (200ms) so stalled 1-byte connections become evictable/timed out.
        thread::sleep(Duration::from_millis(240));

        // Authenticated client must be accepted and served promptly with HTTP 200 rather than starved.
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let req = format!(
            "GET /state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        client.write_all(req.as_bytes()).unwrap();
        let mut buf = [0_u8; 1024];
        let n = client.read(&mut buf).unwrap();
        let resp = std::str::from_utf8(&buf[..n]).unwrap();
        assert!(
            resp.starts_with("HTTP/1.1 200 "),
            "authenticated client was starved by 1-byte partial-header Slowloris flood: {resp}"
        );

        drop(stalled);
        drop(bridge);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn content_length_requires_ascii_digits_and_returns_400_on_invalid_syntax() {
        for bad in ["+2", "-1", "abc", "", "12a", " 2a"] {
            let raw = format!(
                "POST /api/pattern HTTP/1.1\r\nHost: 127.0.0.1:8080\r\nContent-Length: {bad}\r\n\r\n"
            );
            assert_eq!(
                parse_http_head(raw.as_bytes()).err(),
                Some(400),
                "Content-Length '{bad}' must return 400 Bad Request"
            );
        }
        for too_big in ["8193", "999999999999999999999999999999"] {
            let raw = format!(
                "POST /api/pattern HTTP/1.1\r\nHost: 127.0.0.1:8080\r\nContent-Length: {too_big}\r\n\r\n"
            );
            assert_eq!(
                parse_http_head(raw.as_bytes()).err(),
                Some(413),
                "Content-Length '{too_big}' must return 413 Payload Too Large"
            );
        }
        let ok_raw =
            "POST /api/pattern HTTP/1.1\r\nHost: 127.0.0.1:8080\r\nContent-Length: 2\r\n\r\n";
        assert_eq!(
            parse_http_head(ok_raw.as_bytes()).unwrap().content_length,
            2
        );
    }

    #[cfg(unix)]
    #[test]
    fn create_private_dir_rejects_parent_dir_traversal_through_symlink() {
        use std::os::unix::fs::symlink;
        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-dotdot-symlink-{}-{hex}",
            std::process::id()
        ));
        let victim = base.join("victim");
        fs::create_dir_all(&victim).unwrap();
        let link = base.join("link");
        symlink(&victim, &link).unwrap();

        let traversal = base
            .join("nonexistent")
            .join("..")
            .join("link")
            .join("created");
        let err = create_private_dir(&traversal).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);
        assert!(
            !base.join("nonexistent").exists(),
            "nonexistent sibling directory must not be created before rejecting '..'"
        );
        assert!(
            !victim.join("created").exists(),
            "directory must not be created inside symlink target via '..' traversal"
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn unauth_drip_feed_slowloris_does_not_starve_authenticated_client() {
        let mut suffix = [0_u8; 8];
        getrandom::fill(&mut suffix).unwrap();
        let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
        let base = std::env::temp_dir().join(format!(
            "omnisynth-bevy-drip-slowloris-{}-{hex}",
            std::process::id()
        ));
        let dir = base.join("profile");
        let (_engine, control) = crate::engine::Engine::new(48000);
        let bridge = Bridge::start(control, &dir).unwrap();
        let discovery: Value =
            serde_json::from_str(&fs::read_to_string(&bridge.path).unwrap()).unwrap();
        let port = discovery["port"].as_u64().unwrap() as u16;
        let token = discovery["token"].as_str().unwrap().to_string();

        // Fill the pending queue past MAX_PENDING_UNAUTH_CONNECTIONS and continuously drip
        // 1 byte every 80ms (faster than the 200ms idle grace) to try to prevent eviction.
        let mut drippers = Vec::with_capacity(136);
        for _ in 0..136 {
            if let Ok(mut s) = TcpStream::connect(("127.0.0.1", port)) {
                let _ = s.write_all(b"G");
                drippers.push(s);
            }
        }
        let drip_stop = Arc::new(AtomicBool::new(false));
        let drip_flag = drip_stop.clone();
        let dripper_thread = thread::spawn(move || {
            while !drip_flag.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_millis(80));
                for s in &mut drippers {
                    let _ = s.write_all(b"E");
                }
            }
            drippers
        });

        // Wait just past UNAUTH_EVICT_GRACE (200ms) while drip-feeding is still active (< 500ms deadline).
        thread::sleep(Duration::from_millis(240));

        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let req = format!(
            "GET /state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        client.write_all(req.as_bytes()).unwrap();
        let mut buf = [0_u8; 1024];
        let n = client.read(&mut buf).unwrap();
        let resp = std::str::from_utf8(&buf[..n]).unwrap();
        assert!(
            resp.starts_with("HTTP/1.1 200 "),
            "authenticated client was starved by drip-feed Slowloris: {resp}"
        );

        drip_stop.store(true, Ordering::Relaxed);
        let drippers = dripper_thread.join().unwrap();
        drop(drippers);
        drop(bridge);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn resolve_data_dir_fails_closed_and_create_private_dir_rejects_relative() {
        // Unset, empty, relative, or traversal env values must fail closed instead of falling back to CWD.
        assert!(resolve_data_dir_from(None, None, None).is_err());
        assert!(
            resolve_data_dir_from(
                Some(OsString::from("")),
                Some(OsString::from("")),
                Some(OsString::from("")),
            )
            .is_err()
        );
        assert!(
            resolve_data_dir_from(
                Some(OsString::from("relative/home")),
                Some(OsString::from("relative\\appdata")),
                Some(OsString::from("relative/xdg")),
            )
            .is_err()
        );
        assert!(
            resolve_data_dir_from(
                Some(OsString::from("/tmp/../etc")),
                Some(OsString::from("C:\\Users\\..\\evil")),
                Some(OsString::from("/tmp/../xdg")),
            )
            .is_err()
        );

        let abs_root = std::env::temp_dir();
        let resolved = resolve_data_dir_from(
            Some(abs_root.as_os_str().to_os_string()),
            Some(abs_root.as_os_str().to_os_string()),
            Some(OsString::from("relative/xdg")),
        )
        .expect("absolute home/appdata should succeed even when XDG_CONFIG_HOME is relative");
        assert!(resolved.is_absolute());
        assert!(resolved.starts_with(&abs_root));

        let err = create_private_dir(Path::new("relative-bridge-dir")).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);
        let err_dot = create_private_dir(Path::new(".")).unwrap_err();
        assert_eq!(err_dot.kind(), std::io::ErrorKind::InvalidInput);

        // UNC, verbatim UNC, device-namespace, and control-char paths must be rejected.
        for unsafe_path in [
            r"\\attacker\share\appdata",
            r"\\?\UNC\attacker\share",
            r"\\.\pipe\omnisynth",
            "//attacker/share/appdata",
            "/tmp/bad\npath",
        ] {
            assert!(
                resolve_data_dir_from(
                    Some(OsString::from(unsafe_path)),
                    Some(OsString::from(unsafe_path)),
                    Some(OsString::from(unsafe_path)),
                )
                .is_err(),
                "resolve_data_dir_from must reject {unsafe_path:?}"
            );
            assert_eq!(
                create_private_dir(Path::new(unsafe_path))
                    .unwrap_err()
                    .kind(),
                std::io::ErrorKind::InvalidInput,
                "create_private_dir must reject {unsafe_path:?}"
            );
            assert_eq!(
                reject_symlink_ancestors(Path::new(unsafe_path))
                    .unwrap_err()
                    .kind(),
                std::io::ErrorKind::InvalidInput,
                "reject_symlink_ancestors must reject {unsafe_path:?}"
            );
        }
    }
}
