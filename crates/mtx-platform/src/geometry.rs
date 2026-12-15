//! Геометрия окон между запусками: размер и позиция каждого окна (§4.5).
//!
//! `window.json` хранит список окон: `[{width,height,x,y}, …]`. Первое окно —
//! основное; остальные создаются при восстановлении сессии. Старый формат
//! (один объект) читается как список из одного окна.

use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};
use tao::window::Window;

const MIN_WIDTH: i32 = 480;
const MIN_HEIGHT: i32 = 320;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Geometry {
    pub width: i32,
    pub height: i32,
    pub x: Option<i32>,
    pub y: Option<i32>,
}

impl Default for Geometry {
    fn default() -> Self {
        Self {
            width: 1200,
            height: 800,
            x: None,
            y: None,
        }
    }
}

impl Geometry {
    /// Разбирает сохранённое состояние и чинит размеры вне допустимых границ.
    pub fn parse(text: &str) -> Option<Self> {
        let value: Value = serde_json::from_str(text).ok()?;
        let width = value.get("width")?.as_i64()? as i32;
        let height = value.get("height")?.as_i64()? as i32;
        let x = value.get("x").and_then(Value::as_i64).map(|v| v as i32);
        let y = value.get("y").and_then(Value::as_i64).map(|v| v as i32);
        Some(Self {
            width: width.max(MIN_WIDTH),
            height: height.max(MIN_HEIGHT),
            x,
            y,
        })
    }

    #[cfg(test)]
    pub fn to_json(self) -> String {
        json!({
            "width": self.width,
            "height": self.height,
            "x": self.x,
            "y": self.y,
        })
        .to_string()
    }
}

/// `$XDG_CONFIG_HOME/marktext-rs/window.json` или `~/.config/marktext-rs/window.json`.
pub fn path() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?;
    Some(base.join("marktext-rs").join("window.json"))
}

/// Читает список геометрий окон. Старый формат (один объект) — список из одного.
pub fn load_all() -> Vec<Geometry> {
    let Some(path) = path() else {
        return Vec::new();
    };
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return Vec::new();
    };
    if value.is_array() {
        return value
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| Geometry::parse(&item.to_string()))
                    .collect()
            })
            .unwrap_or_default();
    }
    Geometry::parse(&text).into_iter().collect()
}

/// Снимает геометрию окна.
pub fn capture(window: &Window) -> Geometry {
    let size = window.inner_size().to_logical::<f64>(window.scale_factor());
    let position = window.outer_position().ok();
    Geometry {
        width: size.width.round() as i32,
        height: size.height.round() as i32,
        x: position.map(|p| p.x),
        y: position.map(|p| p.y),
    }
}

/// Сохраняет геометрии всех окон.
pub fn write_all(geometries: &[Geometry]) {
    let Some(path) = path() else { return };
    if let Some(parent) = path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    let items: Vec<Value> = geometries
        .iter()
        .map(|geometry| {
            json!({
                "width": geometry.width,
                "height": geometry.height,
                "x": geometry.x,
                "y": geometry.y,
            })
        })
        .collect();
    let _ = fs::write(path, json!(items).to_string());
}

#[cfg(test)]
mod tests {
    use super::Geometry;

    #[test]
    fn parses_round_trip() {
        let geometry = Geometry {
            width: 1440,
            height: 900,
            x: Some(40),
            y: Some(60),
        };
        assert_eq!(Geometry::parse(&geometry.to_json()), Some(geometry));
    }

    #[test]
    fn clamps_small_sizes() {
        let parsed = Geometry::parse(r#"{"width":100,"height":50}"#).expect("json");
        assert_eq!(parsed.width, 480);
        assert_eq!(parsed.height, 320);
    }

    #[test]
    fn rejects_broken_json() {
        assert_eq!(Geometry::parse("{"), None);
        assert_eq!(Geometry::parse(r#"{"height":800}"#), None);
    }

    #[test]
    fn parses_list_of_windows() {
        let list = r#"[{"width":1200,"height":800,"x":10,"y":20},{"width":900,"height":700}]"#;
        let value: serde_json::Value = serde_json::from_str(list).expect("json");
        let items: Vec<Geometry> = value
            .as_array()
            .expect("array")
            .iter()
            .filter_map(|item| Geometry::parse(&item.to_string()))
            .collect();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].x, Some(10));
        assert_eq!(items[1].width, 900);
        assert_eq!(items[1].x, None);
    }
}
