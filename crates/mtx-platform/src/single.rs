//! Один экземпляр на пользователя: второй запуск передаёт пути первому.

use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::thread;

use tao::event_loop::EventLoopProxy;

use crate::UserEvent;

/// `$XDG_RUNTIME_DIR/marktext-rs.sock` или `/tmp/marktext-rs-<uid>.sock`.
fn socket_path() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("XDG_RUNTIME_DIR") {
        return Some(PathBuf::from(dir).join("marktext-rs.sock"));
    }
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let uid = fs::metadata(home).ok()?.uid();
    Some(PathBuf::from("/tmp").join(format!("marktext-rs-{uid}.sock")))
}

/// Передаёт пути уже работающему экземпляру. `false` — его нет.
pub fn forward(paths: &[PathBuf]) -> bool {
    let Some(path) = socket_path() else {
        return false;
    };
    let Ok(mut stream) = UnixStream::connect(path) else {
        return false;
    };
    let paths: Vec<String> = paths
        .iter()
        .map(|path| path.display().to_string())
        .collect();
    let Ok(payload) = serde_json::to_vec(&paths) else {
        return false;
    };
    stream.write_all(&payload).is_ok()
}

/// Слушает сокет и отправляет пути в цикл событий.
pub fn listen(proxy: EventLoopProxy<UserEvent>) {
    let Some(path) = socket_path() else {
        return;
    };
    if let Ok(metadata) = fs::metadata(&path) {
        if metadata.file_type().is_socket() {
            let _ = fs::remove_file(&path);
        }
    }
    let Ok(listener) = UnixListener::bind(&path) else {
        return;
    };
    let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut raw = String::new();
            if stream.take(1024 * 1024).read_to_string(&mut raw).is_err() {
                continue;
            }
            let Ok(paths) = serde_json::from_str::<Vec<String>>(&raw) else {
                continue;
            };
            let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
            if !paths.is_empty() {
                let _ = proxy.send_event(UserEvent::Open(paths));
            }
        }
    });
}
