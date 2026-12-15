//! Встроенные темы (§4.10): метаданные читаются из `resources/themes/*.json`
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
    Theme {
        id: "atom-dark",
        name: "Atom Dark",
        kind: "dark",
        title: "#1e2229",
    },
    Theme {
        id: "ayu-dark",
        name: "Ayu Dark",
        kind: "dark",
        title: "#0d1017",
    },
    Theme {
        id: "ayu-light",
        name: "Ayu Light",
        kind: "light",
        title: "#f2f2f0",
    },
    Theme {
        id: "catppuccin-frappe",
        name: "Catppuccin Frappé",
        kind: "dark",
        title: "#292c3c",
    },
    Theme {
        id: "catppuccin-latte",
        name: "Catppuccin Latte",
        kind: "light",
        title: "#e6e9ef",
    },
    Theme {
        id: "catppuccin-mocha",
        name: "Catppuccin Mocha",
        kind: "dark",
        title: "#181825",
    },
    Theme {
        id: "dark",
        name: "Dark",
        kind: "dark",
        title: "#26262b",
    },
    Theme {
        id: "dracula",
        name: "Dracula",
        kind: "dark",
        title: "#21222c",
    },
    Theme {
        id: "github-dark",
        name: "GitHub Dark",
        kind: "dark",
        title: "#010409",
    },
    Theme {
        id: "github-light",
        name: "GitHub Light",
        kind: "light",
        title: "#f6f8fa",
    },
    Theme {
        id: "gruvbox-dark",
        name: "Gruvbox Dark",
        kind: "dark",
        title: "#1d2021",
    },
    Theme {
        id: "gruvbox-light",
        name: "Gruvbox Light",
        kind: "light",
        title: "#ebdbb2",
    },
    Theme {
        id: "gruvbox-material-dark",
        name: "Gruvbox Material Dark",
        kind: "dark",
        title: "#282828",
    },
    Theme {
        id: "kanagawa",
        name: "Kanagawa",
        kind: "dark",
        title: "#16161d",
    },
    Theme {
        id: "kanagawa-light",
        name: "Kanagawa Light",
        kind: "light",
        title: "#e5d7c3",
    },
    Theme {
        id: "light",
        name: "Light",
        kind: "light",
        title: "#f0f0ee",
    },
    Theme {
        id: "material-dark",
        name: "Material Dark",
        kind: "dark",
        title: "#2b2b2b",
    },
    Theme {
        id: "material-light",
        name: "Material Light",
        kind: "light",
        title: "#f0f0f0",
    },
    Theme {
        id: "monokai-pro",
        name: "Monokai Pro",
        kind: "dark",
        title: "#221f22",
    },
    Theme {
        id: "night-owl",
        name: "Night Owl",
        kind: "dark",
        title: "#01111d",
    },
    Theme {
        id: "nord",
        name: "Nord",
        kind: "dark",
        title: "#3b4252",
    },
    Theme {
        id: "nord-light",
        name: "Nord Light",
        kind: "light",
        title: "#d8dee9",
    },
    Theme {
        id: "obsidian",
        name: "Obsidian",
        kind: "dark",
        title: "#1e1e1e",
    },
    Theme {
        id: "one-dark",
        name: "One Dark",
        kind: "dark",
        title: "#21252b",
    },
    Theme {
        id: "one-light",
        name: "One Light",
        kind: "light",
        title: "#f0f0f1",
    },
    Theme {
        id: "plain-dark",
        name: "Plain Dark",
        kind: "dark",
        title: "#1f1f1f",
    },
    Theme {
        id: "plain-light",
        name: "Plain Light",
        kind: "light",
        title: "#ececec",
    },
    Theme {
        id: "rose-pine",
        name: "Rosé Pine",
        kind: "dark",
        title: "#1f1d2e",
    },
    Theme {
        id: "rose-pine-dawn",
        name: "Rosé Pine Dawn",
        kind: "light",
        title: "#f2e9de",
    },
    Theme {
        id: "slate-light",
        name: "Slate Light",
        kind: "light",
        title: "#eef2f5",
    },
    Theme {
        id: "solarized-dark",
        name: "Solarized Dark",
        kind: "dark",
        title: "#073642",
    },
    Theme {
        id: "solarized-light",
        name: "Solarized Light",
        kind: "light",
        title: "#eee8d5",
    },
    Theme {
        id: "synthwave",
        name: "Synthwave",
        kind: "dark",
        title: "#241b2f",
    },
    Theme {
        id: "tokyo-night",
        name: "Tokyo Night",
        kind: "dark",
        title: "#16161e",
    },
    Theme {
        id: "tokyo-night-light",
        name: "Tokyo Night Light",
        kind: "light",
        title: "#cbccd1",
    },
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
