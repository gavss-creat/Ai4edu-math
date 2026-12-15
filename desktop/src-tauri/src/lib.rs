use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use tauri::{Manager, RunEvent};

struct BackendState {
    child: Option<Child>,
    port: u16,
}

struct BackendGuard(Mutex<BackendState>);

fn notify_backend_stop_engines(port: u16) {
    if port == 0 {
        return;
    }
    if let Ok(mut stream) = TcpStream::connect_timeout(
        &format!("127.0.0.1:{}", port).parse().unwrap(),
        Duration::from_millis(350),
    ) {
        let _ = stream.set_write_timeout(Some(Duration::from_millis(350)));
        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
        let body = "{\"target\":\"all\"}";
        let req = format!(
            "POST /api/engine/stop HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            port,
            body.len(),
            body
        );
        let _ = stream.write_all(req.as_bytes());
        let mut buf = [0u8; 64];
        let _ = stream.read(&mut buf);
    }
}

impl BackendGuard {
    fn stop(&self) {
        if let Ok(mut guard) = self.0.lock() {
            let port = guard.port;
            if let Some(mut child) = guard.child.take() {
                // Gracefully stop llama-server first (critical on Windows where TerminateProcess skips atexit)
                notify_backend_stop_engines(port);

                #[cfg(unix)]
                unsafe {
                    extern "C" {
                        fn kill(pid: i32, sig: i32) -> i32;
                    }
                    kill(child.id() as i32, 15);
                }

                #[cfg(windows)]
                {
                    let pid = child.id().to_string();
                    let mut tk = Command::new("taskkill");
                    tk.args(["/F", "/T", "/PID", &pid])
                        .creation_flags(0x08000000)
                        .stdout(Stdio::null())
                        .stderr(Stdio::null());
                    let _ = tk.status();
                }

                let deadline = Instant::now() + Duration::from_secs(3);
                while Instant::now() < deadline {
                    if let Ok(Some(_)) = child.try_wait() {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(80));
                }
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn find_free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(18000)
}

fn pick_python_bin(resources_dir: &Path) -> PathBuf {
    #[cfg(windows)]
    let candidates = [
        resources_dir.join("python").join("python.exe"),
        resources_dir.join("python").join("bin").join("python.exe"),
        PathBuf::from("python.exe"),
        PathBuf::from("python3.exe"),
    ];

    #[cfg(not(windows))]
    let candidates = [
        resources_dir.join("python").join("bin").join("python3"),
        PathBuf::from("/opt/homebrew/bin/python3.15"),
        PathBuf::from("/opt/homebrew/bin/python3"),
        PathBuf::from("/usr/local/bin/python3"),
        PathBuf::from("/usr/bin/python3"),
    ];

    for c in candidates {
        if c.exists() {
            return c;
        }
    }

    #[cfg(windows)]
    return PathBuf::from("python");
    #[cfg(not(windows))]
    return PathBuf::from("python3");
}

fn resolve_resources_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("resources");
        if bundled.join("backend").join("server.py").exists() {
            return bundled;
        }
        if res_dir.join("backend").join("server.py").exists() {
            return res_dir;
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(root) = manifest_dir.parent().and_then(|p| p.parent()) {
        if root.join("backend").join("server.py").exists() {
            return root.to_path_buf();
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn resolve_portable_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    #[cfg(target_os = "macos")]
    {
        let app_bundle = exe.parent()?.parent()?.parent()?;
        if app_bundle.extension().and_then(|s| s.to_str()) == Some("app") {
            return app_bundle.parent().map(|p| p.to_path_buf());
        }
        return None;
    }
    #[cfg(not(target_os = "macos"))]
    {
        exe.parent().map(|p| p.to_path_buf())
    }
}

fn wait_for_health(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    let addr = format!("127.0.0.1:{}", port);
    while Instant::now() < deadline {
        if let Ok(mut stream) = TcpStream::connect(&addr) {
            let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
            let req = format!(
                "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                port
            );
            if stream.write_all(req.as_bytes()).is_ok() {
                let mut buf = [0u8; 256];
                if let Ok(n) = stream.read(&mut buf) {
                    let head = String::from_utf8_lossy(&buf[..n]);
                    if head.contains("200 OK") {
                        return true;
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    false
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(BackendGuard(Mutex::new(BackendState {
            child: None,
            port: 0,
        })))
        .setup(|app| {
            let handle = app.handle().clone();
            let resources_dir = resolve_resources_dir(&handle);
            let data_dir = handle
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| resources_dir.join("data"));
            let _ = std::fs::create_dir_all(&data_dir);

            let port = find_free_port();
            let python_bin = pick_python_bin(&resources_dir);
            let server_py = resources_dir.join("backend").join("server.py");

            let mut cmd = Command::new(&python_bin);
            cmd.arg(&server_py)
                .env("AI4EDU_HOST", "127.0.0.1")
                .env("AI4EDU_PORT", port.to_string())
                .env("AI4EDU_RESOURCES_DIR", &resources_dir)
                .env("AI4EDU_DATA_DIR", &data_dir)
                .env("PYTHONUTF8", "1")
                .stdout(Stdio::null())
                .stderr(Stdio::null());

            #[cfg(windows)]
            cmd.creation_flags(0x08000000);

            if let Some(portable) = resolve_portable_dir() {
                cmd.env("AI4EDU_PORTABLE_DIR", portable);
            }

            match cmd.spawn() {
                Ok(child) => {
                    if let Ok(mut guard) = handle.state::<BackendGuard>().0.lock() {
                        guard.child = Some(child);
                        guard.port = port;
                    }
                    let win_handle = handle.clone();
                    std::thread::spawn(move || {
                        if wait_for_health(port, Duration::from_secs(20)) {
                            if let Some(window) = win_handle.get_webview_window("main") {
                                let url_str = format!("http://127.0.0.1:{}", port);
                                if let Ok(url) = url_str.parse() {
                                    let _ = window.navigate(url);
                                }
                            }
                        }
                    });
                }
                Err(e) => {
                    eprintln!(
                        "Failed to launch AI4Edu Python backend ({:?}): {}",
                        python_bin, e
                    );
                }
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building AI4Edu Tauri application");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            app_handle.state::<BackendGuard>().stop();
        }
    });
}
