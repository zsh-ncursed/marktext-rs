//! Один экземпляр на пользователя: второй запуск передаёт пути первому.
//! Флаг `--new` (§7.10) вместо этого просит первый экземпляр открыть новое окно.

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

/// Сообщение второго запуска: пути для вкладок и/или просьба о новом окне.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct Handoff {
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub new_window: bool,
}

/// Передаёт пути (и/или `--new`) уже работающему экземпляру. `false` — его нет.
pub fn forward(paths: &[PathBuf], new_window: bool) -> bool {
    if paths.is_empty() && !new_window {
        return false;
    }
    let Some(path) = socket_path() else {
        return false;
    };
    let Ok(mut stream) = UnixStream::connect(path) else {
        return false;
    };
    let handoff = Handoff {
        paths: paths
            .iter()
            .map(|path| path.display().to_string())
            .collect(),
        new_window,
    };
    let Ok(payload) = serde_json::to_vec(&handoff) else {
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
            let Ok(handoff) = serde_json::from_str::<Handoff>(&raw) else {
                continue;
            };
            let paths: Vec<PathBuf> = handoff.paths.into_iter().map(PathBuf::from).collect();
            if handoff.new_window {
                // §7.10 `--new`: новое окно, пути (если есть) — его вкладками.
                let _ = proxy.send_event(UserEvent::NewWindow(paths));
            } else if !paths.is_empty() {
                let _ = proxy.send_event(UserEvent::Open(paths));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handoff_roundtrips_paths_and_flag() {
        let handoff = Handoff {
            paths: vec!["/tmp/a.md".into()],
            new_window: true,
        };
        let raw = serde_json::to_string(&handoff).expect("serialize");
        let back: Handoff = serde_json::from_str(&raw).expect("deserialize");
        assert_eq!(back.paths, vec!["/tmp/a.md"]);
        assert!(back.new_window);

        // Старый формат (голый массив путей) больше не читается — оба
        // экземпляра всегда обновляются вместе, версия сокета одна.
        assert!(serde_json::from_str::<Handoff>(r#"["/tmp/b.md"]"#).is_err());
    }

    #[test]
    fn forward_without_listener_is_false() {
        // Слушателя нет: forward обязан вернуть false, второй запуск живёт сам.
        assert!(!forward(&[PathBuf::from("/tmp/нет-такого.md")], false));
        assert!(!forward(&[], true));
        assert!(!forward(&[], false));
    }
}
