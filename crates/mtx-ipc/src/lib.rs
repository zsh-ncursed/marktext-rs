//! Typed IPC envelope between the Rust core and the TypeScript UI.
//!
//! Request: `{ "id": 1, "method": "doc.open", "params": { ... } }`
//! Reply:   `{ "id": 1, "ok": { ... } }` or `{ "id": 1, "error": { "code", "message" } }`
//! Event:   `{ "event": "doc.opened", "payload": { ... } }`
//!
//! This crate only describes and parses the protocol: no filesystem, no dialogs, no
//! window handles. The platform crate executes what `parse` accepts.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Deserialize)]
pub struct Request {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Reply {
    pub id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ok: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorBody>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
}

impl Reply {
    pub fn ok(id: u64, value: Value) -> Self {
        Self {
            id,
            ok: Some(value),
            error: None,
        }
    }

    pub fn err(id: u64, code: &str, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: None,
            error: Some(ErrorBody {
                code: code.to_owned(),
                message: message.into(),
            }),
        }
    }
}

/// Push message from the core to the UI; the UI routes it by `event`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Event {
    pub event: &'static str,
    pub payload: Value,
}

impl Event {
    pub fn document_opened(path: &str, text: String, reason: &str) -> Self {
        Self {
            event: "doc.opened",
            payload: json!({ "path": path, "text": text, "reason": reason }),
        }
    }

    pub fn document_saved(path: &str) -> Self {
        Self {
            event: "doc.saved",
            payload: json!({ "path": path }),
        }
    }
}

/// A parsed, executable request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Command {
    pub id: u64,
    pub kind: Kind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    /// The UI mounted and accepts input.
    AppReady {
        renderer_ms: u64,
    },
    /// Markdown highlighting attached after the editor became usable.
    AppLanguageReady {
        renderer_ms: u64,
    },
    AppPing,
    /// Show the open dialog and read the chosen file.
    DocOpen,
    /// Show the save dialog, then write.
    DocSaveAs {
        text: String,
    },
    /// Write to a known path without a dialog.
    DocSave {
        path: String,
        text: String,
    },
    /// Результат замеров спайка (§9.2), пришедший из WebView.
    BenchReport {
        payload: Value,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Parsed {
    Command(Command),
    /// The request could not be understood; answer it and carry on.
    Rejected(Reply),
}

fn number(params: &Value, key: &str) -> u64 {
    params.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn text(params: &Value, key: &str) -> Result<String, Reply> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| Reply::err(0, "BAD_PARAMS", format!("missing string param: {key}")))
}

/// Parses one envelope. A malformed message becomes `Parsed::Rejected`, never a panic.
pub fn parse(raw: &str) -> Parsed {
    let request: Request = match serde_json::from_str(raw) {
        Ok(request) => request,
        Err(error) => {
            return Parsed::Rejected(Reply::err(
                0,
                "BAD_REQUEST",
                format!("malformed envelope: {error}"),
            ))
        }
    };

    let id = request.id;
    let kind = match request.method.as_str() {
        "app.ready" => Kind::AppReady {
            renderer_ms: number(&request.params, "rendererMs"),
        },
        "app.languageReady" => Kind::AppLanguageReady {
            renderer_ms: number(&request.params, "rendererMs"),
        },
        "app.ping" => Kind::AppPing,
        "doc.open" => Kind::DocOpen,
        "doc.saveAs" => match text(&request.params, "text") {
            Ok(text) => Kind::DocSaveAs { text },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "doc.save" => {
            let path = match text(&request.params, "path") {
                Ok(path) => path,
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            };
            match text(&request.params, "text") {
                Ok(text) => Kind::DocSave { path, text },
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            }
        }
        "bench.report" => Kind::BenchReport {
            payload: request.params.clone(),
        },
        other => {
            return Parsed::Rejected(Reply::err(
                id,
                "UNKNOWN_METHOD",
                format!("unknown method: {other}"),
            ))
        }
    };

    Parsed::Command(Command { id, kind })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(raw: &str) -> Command {
        match parse(raw) {
            Parsed::Command(command) => command,
            Parsed::Rejected(reply) => panic!("rejected: {reply:?}"),
        }
    }

    #[test]
    fn app_ready_carries_renderer_timing() {
        let command = command(r#"{"id":7,"method":"app.ready","params":{"rendererMs":412}}"#);
        assert_eq!(command.id, 7);
        assert_eq!(command.kind, Kind::AppReady { renderer_ms: 412 });
    }

    #[test]
    fn save_without_path_is_rejected_with_its_id() {
        let Parsed::Rejected(reply) =
            parse(r#"{"id":9,"method":"doc.save","params":{"text":"a"}}"#)
        else {
            panic!("expected rejection");
        };
        assert_eq!(reply.id, 9);
        assert_eq!(reply.error.unwrap().code, "BAD_PARAMS");
    }

    #[test]
    fn unknown_method_is_an_error_reply() {
        let Parsed::Rejected(reply) = parse(r#"{"id":1,"method":"nope"}"#) else {
            panic!("expected rejection");
        };
        assert_eq!(reply.error.unwrap().code, "UNKNOWN_METHOD");
    }

    #[test]
    fn malformed_json_does_not_panic() {
        let Parsed::Rejected(reply) = parse("{ not json") else {
            panic!("expected rejection")
        };
        assert_eq!(reply.error.unwrap().code, "BAD_REQUEST");
    }

    #[test]
    fn save_keeps_path_and_text() {
        let command =
            command(r#"{"id":2,"method":"doc.save","params":{"path":"/a.md","text":"hi"}}"#);
        assert_eq!(
            command.kind,
            Kind::DocSave {
                path: "/a.md".into(),
                text: "hi".into()
            }
        );
    }

    #[test]
    fn reply_serializes_without_null_fields() {
        let json = serde_json::to_string(&Reply::ok(3, json!({ "a": 1 }))).unwrap();
        assert_eq!(json, r#"{"id":3,"ok":{"a":1}}"#);
    }

    #[test]
    fn event_has_event_and_payload() {
        let json = serde_json::to_string(&Event::document_saved("/a.md")).unwrap();
        assert_eq!(json, r#"{"event":"doc.saved","payload":{"path":"/a.md"}}"#);
    }
}
