//! Мост между обработчиком сообщений WebView и типизированным протоколом.

use mtx_ipc::Parsed;

use crate::host::Host;

pub fn on_message(raw: &str, host: &Host) {
    if std::env::var_os("MTX_TRACE").is_some() {
        let shown: String = raw.chars().take(240).collect();
        eprintln!("[ipc] <- {shown}");
    }

    let reply = match mtx_ipc::parse(raw) {
        Parsed::Command(command) => host.handle(command),
        Parsed::Rejected(reply) => reply,
    };

    let Ok(payload) = serde_json::to_string(&reply) else {
        eprintln!("[ipc] ответ не сериализуется");
        return;
    };
    host.evaluate(&format!(
        "window.__mtx_receive && window.__mtx_receive({payload});"
    ));
}
