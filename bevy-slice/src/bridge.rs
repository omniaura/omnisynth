use crate::engine::{Change, Controller, Pattern};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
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
    let Ok(head) = std::str::from_utf8(&bytes[..end]) else {
        return Err((stream, 400));
    };
    let mut lines = head.split("\r\n");
    let first: Vec<_> = lines.next().unwrap_or("").split_whitespace().collect();
    if first.len() != 3 || first[2] != "HTTP/1.1" {
        return Err((stream, 400));
    }
    let method = first[0].to_string();
    let path = first[1].to_string();
    let mut headers = HashMap::new();
    for line in lines.filter(|line| !line.is_empty()) {
        let Some((key, value)) = line.split_once(':') else {
            return Err((stream, 400));
        };
        if headers
            .insert(key.to_ascii_lowercase(), value.trim().to_string())
            .is_some()
        {
            return Err((stream, 400));
        }
    }
    if headers.contains_key("transfer-encoding") {
        return Err((stream, 400));
    }
    let length = match headers.get("content-length") {
        Some(value) => match value.parse::<usize>() {
            Ok(n) if n <= 8192 => n,
            _ => return Err((stream, 413)),
        },
        None if method == "GET" => 0,
        None => return Err((stream, 411)),
    };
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
        method,
        path,
        headers,
        body: bytes[end..end + length].to_vec(),
    })
}

#[cfg(test)]
fn receive(stream: TcpStream) -> Result<Request, (TcpStream, u16)> {
    receive_with_stop(stream, None)
}

pub const APP_ID: &str = "com.omniaura.omnisynth.bevy-slice";
pub struct Bridge {
    pub path: PathBuf,
    token: String,
    stopping: Arc<AtomicBool>,
    shutdown_gate: Arc<RwLock<bool>>,
    thread: Option<thread::JoinHandle<()>>,
}

pub fn data_dir() -> PathBuf {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/OmniSynth Bevy Slice")
    } else if cfg!(target_os = "windows") {
        PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default()).join("OmniSynth Bevy Slice")
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
            .join("omnisynth-bevy-slice")
    }
}

fn header(request: &Request, name: &str) -> Option<String> {
    request.headers.get(&name.to_ascii_lowercase()).cloned()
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
fn create_private_dir(directory: &Path) -> std::io::Result<()> {
    if let Ok(meta) = fs::symlink_metadata(directory)
        && !meta.file_type().is_dir()
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing symlink or non-directory bridge data path",
        ));
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(directory)?;
    let meta = fs::symlink_metadata(directory)?;
    if !meta.file_type().is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing symlink or non-directory bridge data path",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))?;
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
        options.custom_flags(0x0800); // O_NONBLOCK; (dev, ino) check below blocks symlink swaps
    }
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
    let host = header(&request, "Host").unwrap_or_default();
    if header(&request, "Origin").is_some()
        || ![format!("127.0.0.1:{port}"), format!("localhost:{port}")].contains(&host)
    {
        reply(
            request,
            403,
            json!({"error":"Browser origins and non-loopback hosts are not accepted"}),
        );
        return;
    }
    let expected = format!("Bearer {token}");
    if !header(&request, "Authorization")
        .as_deref()
        .is_some_and(|given| same_secret(given, &expected))
    {
        reply(request, 401, json!({"error":"Authentication required"}));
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
        create_private_dir(directory).map_err(|e| e.to_string())?;
        let path = directory.join("bridge.json");
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path).map_err(|e| format!("Cannot claim {}: {e}. Another slice may be running; inspect a stale file before removing it.", path.display()))?;
        let discovery = json!({"app_id":APP_ID,"version":env!("CARGO_PKG_VERSION"),"pid":std::process::id(),"port":port,"token":token,"url":format!("http://127.0.0.1:{port}/mcp")});
        if let Err(error) = file.write_all(discovery.to_string().as_bytes()) {
            let _ = fs::remove_file(&path);
            return Err(error.to_string());
        }
        let stopping = Arc::new(AtomicBool::new(false));
        let stop = stopping.clone();
        let shutdown_gate = Arc::new(RwLock::new(false));
        let gate = shutdown_gate.clone();
        let auth = Arc::new(token.clone());
        let active = Arc::new(AtomicUsize::new(0));
        let thread = thread::spawn(move || {
            while !stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let Some(guard) = try_acquire_slot(&active) else {
                            let _ = stream.set_write_timeout(Some(Duration::from_millis(200)));
                            respond(
                                stream,
                                503,
                                json!({"error":"Bridge busy: too many concurrent connections"}),
                            );
                            continue;
                        };
                        let auth = auth.clone();
                        let control = control.clone();
                        let worker_stop = stop.clone();
                        let worker_gate = gate.clone();
                        if thread::Builder::new()
                            .name("omnisynth-bridge-conn".into())
                            .spawn(move || {
                                let _guard = guard;
                                match receive_with_stop(stream, Some(&worker_stop)) {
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
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10))
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(Self {
            path,
            token,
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
        if read_bridge_discovery_bounded(&self.path)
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
}
