#!/usr/bin/env python3
"""Генерирует resources/themes/<id>.json (метаданные для Rust) и
ui/src/themes.css (палитры для WebView) из одной таблицы (§4.10, 35 тем).

Токены CSS-тем: --mtx-bg/--mtx-fg/--mtx-bar/--mtx-line/--mtx-muted/--mtx-caret
/--mtx-accent. Метаданные: id, kind (light|dark), name (самоназвание),
title (цвет рамки окна для нативного заголовка).

Происхождение значений: 19 тем перекалиброваны по оригиналу marktext
(apps/themes в github.com/marktext/marktext): bg/fg/accent/caret точные,
bar <- sideBarBgColor, muted <- iconColor, line <- rgba(fg, 0.15) граница.
Остальные 16 тем (нет в оригинале) — приблизительные, помечены comment.
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# id: (kind, name, title, {bg, fg, bar, line, muted, caret, accent})
THEMES = {
    "dark": ("dark", "Dark", "#26262b", {"bg": "#1e1f22", "fg": "#e6e6e6", "bar": "#26272b", "line": "#35363b", "muted": "#9aa0a6", "caret": "#e6e6e6", "accent": "#2f6feb"}),  # приблиз. (нет в оригинале)
    "material-dark": ("dark", "Material Dark", "#2b2b2b", {"bg": "#34393f", "fg": "rgba(171, 178, 191, 0.8)", "bar": "rgba(39, 45, 52, 0.95)", "line": "rgba(171, 178, 191, 0.15)", "muted": "rgba(255, 255, 255, 0.56)", "caret": "#f48237", "accent": "#f48237"}),
    "one-dark": ("dark", "One Dark", "#21252b", {"bg": "#282c34", "fg": "#9da5b4", "bar": "#24282f", "line": "rgba(157, 165, 180, 0.15)", "muted": "rgba(255, 255, 255, 0.56)", "caret": "rgba(77, 120, 204, 1)", "accent": "rgba(77, 120, 204, 1)"}),
    "dracula": ("dark", "Dracula", "#21222c", {"bg": "#282a36", "fg": "#f8f8f2", "bar": "#242631", "line": "rgba(248, 248, 242, 0.15)", "muted": "rgba(248, 248, 242, 0.56)", "caret": "#bd93f9", "accent": "#bd93f9"}),
    "nord": ("dark", "Nord", "#3b4252", {"bg": "#2e3440", "fg": "#d8dee9", "bar": "#2b313c", "line": "rgba(216, 222, 233, 0.15)", "muted": "rgba(216, 222, 233, 0.56)", "caret": "#81a1c1", "accent": "#81a1c1"}),
    "tokyo-night": ("dark", "Tokyo Night", "#16161e", {"bg": "#1a1b26", "fg": "#c0caf5", "bar": "#181822", "line": "rgba(192, 202, 245, 0.15)", "muted": "rgba(192, 202, 245, 0.56)", "caret": "#7aa2f7", "accent": "#7aa2f7"}),
    "rose-pine": ("dark", "Rosé Pine", "#1f1d2e", {"bg": "#191724", "fg": "#e0def4", "bar": "#161421", "line": "rgba(224, 222, 244, 0.15)", "muted": "rgba(224, 222, 244, 0.56)", "caret": "#c4a7e7", "accent": "#c4a7e7"}),
    "kanagawa": ("dark", "Kanagawa", "#16161d", {"bg": "#1f1f28", "fg": "#dcd7ba", "bar": "#1a1a22", "line": "rgba(220, 215, 186, 0.15)", "muted": "rgba(220, 215, 186, 0.56)", "caret": "#7e9cd8", "accent": "#7e9cd8"}),
    "monokai-pro": ("dark", "Monokai Pro", "#221f22", {"bg": "#2d2a2e", "fg": "#fcfcfa", "bar": "#272428", "line": "rgba(252, 252, 250, 0.15)", "muted": "rgba(252, 252, 250, 0.56)", "caret": "#ffd866", "accent": "#ffd866"}),
    "gruvbox-dark": ("dark", "Gruvbox Dark", "#1d2021", {"bg": "#282828", "fg": "#ebdbb2", "bar": "#222424", "line": "rgba(235, 219, 178, 0.15)", "muted": "rgba(235, 219, 178, 0.56)", "caret": "#83a598", "accent": "#83a598"}),
    "solarized-dark": ("dark", "Solarized Dark", "#073642", {"bg": "#002b36", "fg": "#839496", "bar": "#00242e", "line": "rgba(131, 148, 150, 0.15)", "muted": "rgba(131, 148, 150, 0.56)", "caret": "#268bd2", "accent": "#268bd2"}),
    "catppuccin-mocha": ("dark", "Catppuccin Mocha", "#181825", {"bg": "#1e1e2e", "fg": "#cdd6f4", "bar": "#1b1b29", "line": "rgba(205, 214, 244, 0.15)", "muted": "rgba(205, 214, 244, 0.56)", "caret": "#89b4fa", "accent": "#89b4fa"}),
    "catppuccin-frappe": ("dark", "Catppuccin Frappé", "#292c3c", {"bg": "#303446", "fg": "#c6d0f5", "bar": "#292c3c", "line": "#414559", "muted": "#a5adce", "caret": "#f2d5cf", "accent": "#8caaee"}),  # приблиз. (нет в оригинале)
    "ayu-dark": ("dark", "Ayu Dark", "#0d1017", {"bg": "#0a0e14", "fg": "#b3b1ad", "bar": "#070a0e", "line": "rgba(179, 177, 173, 0.15)", "muted": "rgba(179, 177, 173, 0.56)", "caret": "#39bae6", "accent": "#39bae6"}),
    "github-dark": ("dark", "GitHub Dark", "#010409", {"bg": "#0d1117", "fg": "#e6edf3", "bar": "#010409", "line": "#21262d", "muted": "#848d97", "caret": "#ff7b72", "accent": "#58a6ff"}),  # приблиз. (нет в оригинале)
    "night-owl": ("dark", "Night Owl", "#01111d", {"bg": "#011627", "fg": "#d6deeb", "bar": "#01111d", "line": "#1d3b53", "muted": "#637777", "caret": "#7fdbca", "accent": "#82aaff"}),  # приблиз. (нет в оригинале)
    "atom-dark": ("dark", "Atom Dark", "#1e2229", {"bg": "#21252b", "fg": "#c8ccd4", "bar": "#1e2229", "line": "#333842", "muted": "#7f848e", "caret": "#c8ccd4", "accent": "#4d78cc"}),  # приблиз. (нет в оригинале)
    "synthwave": ("dark", "Synthwave", "#241b2f", {"bg": "#262335", "fg": "#ffffff", "bar": "#221e2f", "line": "rgba(255, 255, 255, 0.15)", "muted": "rgba(255, 255, 255, 0.56)", "caret": "#ff7edb", "accent": "#ff7edb"}),
    "obsidian": ("dark", "Obsidian", "#1e1e1e", {"bg": "#1e1e1e", "fg": "#e0e0e0", "bar": "#151515", "line": "#2e2e2e", "muted": "#8c8c8c", "caret": "#e0e0e0", "accent": "#7f9fd2"}),  # приблиз. (нет в оригинале)
    "gruvbox-material-dark": ("dark", "Gruvbox Material Dark", "#282828", {"bg": "#282828", "fg": "#d4be98", "bar": "#222222", "line": "#3c3836", "muted": "#928374", "caret": "#d8a657", "accent": "#d8a657"}),  # приблиз. (нет в оригинале)
    "plain-dark": ("dark", "Plain Dark", "#1f1f1f", {"bg": "#1f1f1f", "fg": "#dcdcdc", "bar": "#262626", "line": "#333333", "muted": "#8c8c8c", "caret": "#dcdcdc", "accent": "#4c9aff"}),  # приблиз. (нет в оригинале)
    "light": ("light", "Light", "#f0f0ee", {"bg": "#fbfbfa", "fg": "#1f2328", "bar": "#f0f0ee", "line": "#d8d8d4", "muted": "#6b7280", "caret": "#2f6feb", "accent": "#2f6feb"}),  # приблиз. (нет в оригинале)
    "material-light": ("light", "Material Light", "#f0f0f0", {"bg": "#fafafa", "fg": "#1d1f21", "bar": "#f0f0f0", "line": "#dedede", "muted": "#727273", "caret": "#00897b", "accent": "#00897b"}),  # приблиз. (нет в оригинале)
    "one-light": ("light", "One Light", "#f0f0f1", {"bg": "#fafafa", "fg": "#383a42", "bar": "#f0f0f1", "line": "#e5e5e6", "muted": "#a0a1a7", "caret": "#526eff", "accent": "#4078f2"}),  # приблиз. (нет в оригинале)
    "solarized-light": ("light", "Solarized Light", "#eee8d5", {"bg": "#fdf6e3", "fg": "#657b83", "bar": "#f5efdc", "line": "rgba(101, 123, 131, 0.15)", "muted": "rgba(101, 123, 131, 0.56)", "caret": "#268bd2", "accent": "#268bd2"}),
    "gruvbox-light": ("light", "Gruvbox Light", "#ebdbb2", {"bg": "#fbf1c7", "fg": "#3c3836", "bar": "#f3e6bc", "line": "rgba(60, 56, 54, 0.15)", "muted": "rgba(60, 56, 54, 0.56)", "caret": "#458588", "accent": "#458588"}),
    "catppuccin-latte": ("light", "Catppuccin Latte", "#e6e9ef", {"bg": "#eff1f5", "fg": "#4c4f69", "bar": "#eaedf2", "line": "rgba(76, 79, 105, 0.15)", "muted": "rgba(76, 79, 105, 0.56)", "caret": "#1e66f5", "accent": "#1e66f5"}),
    "ayu-light": ("light", "Ayu Light", "#f2f2f0", {"bg": "#fafafa", "fg": "#575f66", "bar": "#f5f5f5", "line": "rgba(87, 95, 102, 0.15)", "muted": "rgba(87, 95, 102, 0.56)", "caret": "#399ee6", "accent": "#399ee6"}),
    "rose-pine-dawn": ("light", "Rosé Pine Dawn", "#f2e9de", {"bg": "#faf4ed", "fg": "#575279", "bar": "#f6eee7", "line": "rgba(87, 82, 121, 0.15)", "muted": "rgba(87, 82, 121, 0.56)", "caret": "#907aa9", "accent": "#907aa9"}),
    "tokyo-night-light": ("light", "Tokyo Night Light", "#cbccd1", {"bg": "#d5d6db", "fg": "#343b58", "bar": "#d0d1d6", "line": "rgba(52, 59, 88, 0.15)", "muted": "rgba(52, 59, 88, 0.56)", "caret": "#34548a", "accent": "#34548a"}),
    "github-light": ("light", "GitHub Light", "#f6f8fa", {"bg": "#ffffff", "fg": "#1f2328", "bar": "#f6f8fa", "line": "#d0d7de", "muted": "#6e7781", "caret": "#0969da", "accent": "#0969da"}),  # приблиз. (нет в оригинале)
    "nord-light": ("light", "Nord Light", "#d8dee9", {"bg": "#e5e9f0", "fg": "#2e3440", "bar": "#d8dee9", "line": "#c2c8d4", "muted": "#68718d", "caret": "#5e81ac", "accent": "#5e81ac"}),  # приблиз. (нет в оригинале)
    "kanagawa-light": ("light", "Kanagawa Light", "#e5d7c3", {"bg": "#f4e6c8", "fg": "#4a402e", "bar": "#e5d7c3", "line": "#d3c6a0", "muted": "#8a7b6b", "caret": "#4a402e", "accent": "#5a7a55"}),  # приблиз. (нет в оригинале)
    "plain-light": ("light", "Plain Light", "#ececec", {"bg": "#f7f7f7", "fg": "#24292f", "bar": "#ececec", "line": "#d4d4d6", "muted": "#6f7880", "caret": "#24292f", "accent": "#6f42c1"}),  # приблиз. (нет в оригинале)
    "slate-light": ("light", "Slate Light", "#eef2f5", {"bg": "#f6f8fa", "fg": "#24292f", "bar": "#eef2f5", "line": "#d8dee4", "muted": "#68839a", "caret": "#24292f", "accent": "#0e639c"}),  # приблиз. (нет в оригинале)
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
    """Эмитит crates/mtx-platform/src/themes.rs — метаданные для нативной рамки.
    Выдаёт код в формате rustfmt (многострочные литералы), чтобы регенерация
    не ломала `cargo fmt --check`."""
    rows = []
    for tid in sorted(themes):
        kind, name, title, _ = themes[tid]
        rows.append(
            f"    Theme {{\n"
            f"        id: \"{tid}\",\n"
            f"        name: \"{name}\",\n"
            f"        kind: \"{kind}\",\n"
            f"        title: \"{title}\",\n"
            f"    }},"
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
{rows}
];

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
