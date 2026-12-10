//! Геометрия окна между запусками: размер, позиция и признак развёрнутости.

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

    pub fn to_json(&self) -> String {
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

pub fn load() -> Option<Geometry> {
    let text = fs::read_to_string(path()?).ok()?;
    Geometry::parse(&text)
}

pub fn save(window: &Window) {
    let size = window.inner_size().to_logical::<f64>(window.scale_factor());
    let position = window.outer_position().ok();
    let geometry = Geometry {
        width: size.width.round() as i32,
        height: size.height.round() as i32,
        x: position.map(|p| p.x),
        y: position.map(|p| p.y),
    };
    write(geometry);
}

fn write(geometry: Geometry) {
    let Some(path) = path() else { return };
    if let Some(parent) = path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    let _ = fs::write(path, geometry.to_json());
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
}
