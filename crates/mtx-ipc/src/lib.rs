//! Typed IPC envelope between the Rust core and the TypeScript UI.
//!
//! Request:  `{ "id": 1, "method": "app.ready", "params": { ... } }`
//! Reply:    `{ "id": 1, "ok": { ... } }` or `{ "id": 1, "error": { "code", "message" } }`

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Deserialize)]
pub struct Request {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct Reply {
    pub id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ok: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorBody>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
}

impl Reply {
    pub fn ok(id: u64, value: Value) -> Self {
        Self { id, ok: Some(value), error: None }
    }

    pub fn err(id: u64, code: &str, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: None,
            error: Some(ErrorBody { code: code.to_owned(), message: message.into() }),
        }
    }
}

/// What the core observed while handling a request; the caller decides how to log it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// The UI mounted and is ready for input.
    AppReady { renderer_ms: u64 },
    Ping,
}

/// Parses and dispatches one envelope. Recoverable errors are returned as `Reply::err`,
/// so a broken message can never take the core down.
pub fn dispatch(raw: &str) -> (Reply, Option<Event>) {
    let request: Request = match serde_json::from_str(raw) {
        Ok(request) => request,
        Err(error) => {
            return (Reply::err(0, "BAD_REQUEST", format!("malformed envelope: {error}")), None)
        }
    };

    let id = request.id;
    match request.method.as_str() {
        "app.ready" => {
            let renderer_ms = request.params.get("rendererMs").and_then(Value::as_u64).unwrap_or(0);
            (
                Reply::ok(id, json!({ "editorReady": true })),
                Some(Event::AppReady { renderer_ms }),
            )
        }
        "app.ping" => (Reply::ok(id, json!({ "pong": true })), Some(Event::Ping)),
        other => (
            Reply::err(id, "UNKNOWN_METHOD", format!("unknown method: {other}")),
            None,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_ready_carries_renderer_timing() {
        let (reply, event) = dispatch(r#"{"id":7,"method":"app.ready","params":{"rendererMs":412}}"#);
        assert_eq!(reply.id, 7);
        assert!(reply.error.is_none());
        assert_eq!(event, Some(Event::AppReady { renderer_ms: 412 }));
    }

    #[test]
    fn unknown_method_is_an_error_reply() {
        let (reply, event) = dispatch(r#"{"id":1,"method":"nope"}"#);
        assert!(event.is_none());
        assert_eq!(reply.error.unwrap().code, "UNKNOWN_METHOD");
    }

    #[test]
    fn malformed_json_does_not_panic() {
        let (reply, _) = dispatch("{ not json");
        assert_eq!(reply.error.unwrap().code, "BAD_REQUEST");
    }

    #[test]
    fn reply_serializes_without_null_fields() {
        let json = serde_json::to_string(&Reply::ok(3, json!({ "a": 1 }))).unwrap();
        assert_eq!(json, r#"{"id":3,"ok":{"a":1}}"#);
    }
}
