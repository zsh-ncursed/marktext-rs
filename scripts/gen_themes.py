#!/usr/bin/env python3
"""Генерирует resources/themes/<id>.json (метаданные для Rust) и
ui/src/themes.css (палитры для WebView) из одной таблицы (§4.10, 35 тем).

Токены CSS-тем: --mtx-bg/--mtx-fg/--mtx-bar/--mtx-line/--mtx-muted/--mtx-caret
/--mtx-accent. Метаданные: id, kind (light|dark), name (самоназвание),
title (цвет рамки окна для нативного заголовка).
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# id: (kind, name, title, {bg, fg, bar, line, muted, caret, accent})
THEMES = {
    # ---- Тёмные ----
    "dark": ("dark", "Dark", "#26262b", {"bg": "#1e1f22", "fg": "#e6e6e6", "bar": "#26272b", "line": "#35363b", "muted": "#9aa0a6", "caret": "#e6e6e6", "accent": "#2f6feb"}),
    "material-dark": ("dark", "Material Dark", "#2b2b2b", {"bg": "#212121", "fg": "#eeffff", "bar": "#2b2b2b", "line": "#3a3a3a", "muted": "#90a4ae", "caret": "#80cbc4", "accent": "#80cbc4"}),
    "one-dark": ("dark", "One Dark", "#21252b", {"bg": "#282c34", "fg": "#abb2bf", "bar": "#21252b", "line": "#3e4451", "muted": "#7f848e", "caret": "#528bff", "accent": "#61afef"}),
    "dracula": ("dark", "Dracula", "#21222c", {"bg": "#282a36", "fg": "#f8f8f2", "bar": "#21222c", "line": "#44475a", "muted": "#6272a4", "caret": "#bd93f9", "accent": "#bd93f9"}),
    "nord": ("dark", "Nord", "#3b4252", {"bg": "#2e3440", "fg": "#d8dee9", "bar": "#3b4252", "line": "#434c5e", "muted": "#7b88a1", "caret": "#88c0d0", "accent": "#88c0d0"}),
    "tokyo-night": ("dark", "Tokyo Night", "#16161e", {"bg": "#1a1b26", "fg": "#c0caf5", "bar": "#16161e", "line": "#2f334d", "muted": "#565f89", "caret": "#c0caf5", "accent": "#7aa2f7"}),
    "rose-pine": ("dark", "Rosé Pine", "#1f1d2e", {"bg": "#191724", "fg": "#e0def4", "bar": "#1f1d2e", "line": "#2a2837", "muted": "#6e6a86", "caret": "#ebbcba", "accent": "#ebbcba"}),
    "kanagawa": ("dark", "Kanagawa", "#16161d", {"bg": "#1f1f28", "fg": "#dcd7ba", "bar": "#16161d", "line": "#2c2c34", "muted": "#76946a", "caret": "#dcd7ba", "accent": "#7e9cd8"}),
    "monokai-pro": ("dark", "Monokai Pro", "#221f22", {"bg": "#2d2a2e", "fg": "#fcfcfa", "bar": "#221f22", "line": "#403e41", "muted": "#727072", "caret": "#ffd866", "accent": "#ffd866"}),
    "gruvbox-dark": ("dark", "Gruvbox Dark", "#1d2021", {"bg": "#282828", "fg": "#ebdbb2", "bar": "#1d2021", "line": "#3c3836", "muted": "#928374", "caret": "#fabd2f", "accent": "#fabd2f"}),
    "solarized-dark": ("dark", "Solarized Dark", "#073642", {"bg": "#002b36", "fg": "#839496", "bar": "#073642", "line": "#073642", "muted": "#657b83", "caret": "#268bd2", "accent": "#268bd2"}),
    "catppuccin-mocha": ("dark", "Catppuccin Mocha", "#181825", {"bg": "#1e1e2e", "fg": "#cdd6f4", "bar": "#181825", "line": "#313244", "muted": "#a6adc8", "caret": "#f5e0dc", "accent": "#89b4fa"}),
    "catppuccin-frappe": ("dark", "Catppuccin Frappé", "#292c3c", {"bg": "#303446", "fg": "#c6d0f5", "bar": "#292c3c", "line": "#414559", "muted": "#a5adce", "caret": "#f2d5cf", "accent": "#8caaee"}),
    "ayu-dark": ("dark", "Ayu Dark", "#0d1017", {"bg": "#0b0e14", "fg": "#bfbdb6", "bar": "#0d1017", "line": "#1a1f29", "muted": "#565b66", "caret": "#ffb454", "accent": "#ffb454"}),
    "github-dark": ("dark", "GitHub Dark", "#010409", {"bg": "#0d1117", "fg": "#e6edf3", "bar": "#010409", "line": "#21262d", "muted": "#848d97", "caret": "#ff7b72", "accent": "#58a6ff"}),
    "night-owl": ("dark", "Night Owl", "#01111d", {"bg": "#011627", "fg": "#d6deeb", "bar": "#01111d", "line": "#1d3b53", "muted": "#637777", "caret": "#7fdbca", "accent": "#82aaff"}),
    "atom-dark": ("dark", "Atom Dark", "#1e2229", {"bg": "#21252b", "fg": "#c8ccd4", "bar": "#1e2229", "line": "#333842", "muted": "#7f848e", "caret": "#c8ccd4", "accent": "#4d78cc"}),
    "synthwave": ("dark", "Synthwave", "#241b2f", {"bg": "#241b2f", "fg": "#f8f8f2", "bar": "#1b1424", "line": "#3b2f52", "muted": "#a28fa8", "caret": "#f72c7c", "accent": "#f72c7c"}),
    "obsidian": ("dark", "Obsidian", "#1e1e1e", {"bg": "#1e1e1e", "fg": "#e0e0e0", "bar": "#151515", "line": "#2e2e2e", "muted": "#8c8c8c", "caret": "#e0e0e0", "accent": "#7f9fd2"}),
    "gruvbox-material-dark": ("dark", "Gruvbox Material Dark", "#282828", {"bg": "#282828", "fg": "#d4be98", "bar": "#222222", "line": "#3c3836", "muted": "#928374", "caret": "#d8a657", "accent": "#d8a657"}),
    "plain-dark": ("dark", "Plain Dark", "#1f1f1f", {"bg": "#1f1f1f", "fg": "#dcdcdc", "bar": "#262626", "line": "#333333", "muted": "#8c8c8c", "caret": "#dcdcdc", "accent": "#4c9aff"}),
    # ---- Светлые ----
    "light": ("light", "Light", "#f0f0ee", {"bg": "#fbfbfa", "fg": "#1f2328", "bar": "#f0f0ee", "line": "#d8d8d4", "muted": "#6b7280", "caret": "#2f6feb", "accent": "#2f6feb"}),
    "material-light": ("light", "Material Light", "#f0f0f0", {"bg": "#fafafa", "fg": "#1d1f21", "bar": "#f0f0f0", "line": "#dedede", "muted": "#727273", "caret": "#00897b", "accent": "#00897b"}),
    "one-light": ("light", "One Light", "#f0f0f1", {"bg": "#fafafa", "fg": "#383a42", "bar": "#f0f0f1", "line": "#e5e5e6", "muted": "#a0a1a7", "caret": "#526eff", "accent": "#4078f2"}),
    "solarized-light": ("light", "Solarized Light", "#eee8d5", {"bg": "#fdf6e3", "fg": "#657b83", "bar": "#eee8d5", "line": "#e0dcc5", "muted": "#93a1a1", "caret": "#268bd2", "accent": "#268bd2"}),
    "gruvbox-light": ("light", "Gruvbox Light", "#ebdbb2", {"bg": "#fbf1c7", "fg": "#3c3836", "bar": "#ebdbb2", "line": "#d5c4a1", "muted": "#928374", "caret": "#b57614", "accent": "#b57614"}),
    "catppuccin-latte": ("light", "Catppuccin Latte", "#e6e9ef", {"bg": "#eff1f5", "fg": "#4c4f69", "bar": "#e6e9ef", "line": "#ccd0da", "muted": "#8c8fa1", "caret": "#dc8a78", "accent": "#1e66f5"}),
    "ayu-light": ("light", "Ayu Light", "#f2f2f0", {"bg": "#fafafa", "fg": "#5c6773", "bar": "#f2f2f0", "line": "#e6e6e4", "muted": "#8a9199", "caret": "#ff9940", "accent": "#ff9940"}),
    "rose-pine-dawn": ("light", "Rosé Pine Dawn", "#f2e9de", {"bg": "#faf4ed", "fg": "#575279", "bar": "#f2e9de", "line": "#e1d8d0", "muted": "#9893a5", "caret": "#b4637a", "accent": "#b4637a"}),
    "tokyo-night-light": ("light", "Tokyo Night Light", "#cbccd1", {"bg": "#d5d6db", "fg": "#343b58", "bar": "#cbccd1", "line": "#a8aecb", "muted": "#565a6e", "caret": "#343b58", "accent": "#34548a"}),
    "github-light": ("light", "GitHub Light", "#f6f8fa", {"bg": "#ffffff", "fg": "#1f2328", "bar": "#f6f8fa", "line": "#d0d7de", "muted": "#6e7781", "caret": "#0969da", "accent": "#0969da"}),
    "nord-light": ("light", "Nord Light", "#d8dee9", {"bg": "#e5e9f0", "fg": "#2e3440", "bar": "#d8dee9", "line": "#c2c8d4", "muted": "#68718d", "caret": "#5e81ac", "accent": "#5e81ac"}),
    "kanagawa-light": ("light", "Kanagawa Light", "#e5d7c3", {"bg": "#f4e6c8", "fg": "#4a402e", "bar": "#e5d7c3", "line": "#d3c6a0", "muted": "#8a7b6b", "caret": "#4a402e", "accent": "#5a7a55"}),
    "plain-light": ("light", "Plain Light", "#ececec", {"bg": "#f7f7f7", "fg": "#24292f", "bar": "#ececec", "line": "#d4d4d6", "muted": "#6f7880", "caret": "#24292f", "accent": "#6f42c1"}),
    "slate-light": ("light", "Slate Light", "#eef2f5", {"bg": "#f6f8fa", "fg": "#24292f", "bar": "#eef2f5", "line": "#d8dee4", "muted": "#68839a", "caret": "#24292f", "accent": "#0e639c"}),
}

assert len(THEMES) >= 35, f"нужно не менее 35 тем, сейчас {len(THEMES)}"
assert len(THEMES) == 35, f"ровно 35: {len(THEMES)}"


def main() -> None:
    themes_dir = os.path.join(ROOT, "resources", "themes")
    os.makedirs(themes_dir, exist_ok=True)

    css_lines = [
        "/* Сгенерировано scripts/gen_themes.py — не редактировать вручную (§4.10).",
        "   35 встроенных тем: по одной палитре на `--mtx-*` токен на `:root[data-theme=...]`. */"
    ]
    for tid in sorted(THEMES):
        kind, name, title, pal = THEMES[tid]
        meta = {"id": tid, "name": name, "kind": kind, "title": title}
        with open(os.path.join(themes_dir, f"{tid}.json"), "w", encoding="utf-8") as fh:
            json.dump(meta, fh, ensure_ascii=False, indent=2)
        block = [f':root[data-theme="{tid}"] {{']
        block.append(f"  color-scheme: {kind};")
        for key, value in pal.items():
            block.append(f"  --mtx-{key}: {value};")
        block.append("}")
        css_lines.append(" ".join(block))

    css = "\n".join(css_lines) + "\n"
    css_path = os.path.join(ROOT, "ui", "src", "themes.css")
    with open(css_path, "w", encoding="utf-8") as fh:
        fh.write(css)
    print(f"themes: {len(THEMES)} -> {themes_dir}, css -> {css_path}")

    emit_rust(THEMES)


def emit_rust(themes: dict) -> None:
    """Эмитит crates/mtx-platform/src/themes.rs — метаданные для нативной рамки."""
    rows = []
    for tid in sorted(themes):
        kind, name, title, _ = themes[tid]
        rows.append(
            f'    Theme {{ id: "{tid}", name: "{name}", kind: "{kind}", '
            f'title: "{title}" }},'
        )
    body = """//! Встроенные темы (§4.10): метаданные читаются из `resources/themes/*.json`
//! (сгенерировано `scripts/gen_themes.py`, не редактировать вручную).
//! `kind` — `light`/`dark` для выбора цветовой схемы, `title` — цвет рамки
//! окна, который нативный заголовок показывает до загрузки интерфейса.

/// Метаданные одной темы.
pub struct Theme {
    pub id: &'static str,
    /// Самоназвание в исходном языке (Dracula, Nord…).
    pub name: &'static str,
    /// `light` | `dark`.
    pub kind: &'static str,
    /// Цвет рамки окна (hex) для нативного заголовка.
    pub title: &'static str,
}

/// Все встроенные темы.
pub const THEMES: &[Theme] = &[
{rows}];

/// Есть ли тема с таким id (для валидации настроек и команд меню).
pub fn has(id: &str) -> bool {
    THEMES.iter().any(|theme| theme.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn at_least_thirty_five_light_and_dark_themes() {
        assert!(THEMES.len() >= 35, "не менее 35 тем: {}", THEMES.len());
        assert!(THEMES.iter().any(|t| t.kind == "light"));
        assert!(THEMES.iter().any(|t| t.kind == "dark"));
        assert!(THEMES.iter().all(|t| matches!(t.kind, "light" | "dark")));
    }

    #[test]
    fn ids_are_unique() {
        let mut ids: Vec<&str> = THEMES.iter().map(|t| t.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), THEMES.len());
    }

    #[test]
    fn has_checks_membership() {
        assert!(has("dracula"));
        assert!(!has("нет-такой"));
    }
}
"""
    path = os.path.join(ROOT, "crates", "mtx-platform", "src", "themes.rs")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(body.replace("{rows}", "\n".join(rows)))
    print(f"rust -> {path}")


if __name__ == "__main__":
    main()
