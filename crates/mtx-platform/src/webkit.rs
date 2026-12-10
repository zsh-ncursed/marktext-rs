//! Настройки WebKitGTK, которые надо выставить до создания WebView.
//!
//! WebKit на X11 рисует страницу через GPU-буферы (DMABUF/GBM). Если драйвер
//! их не даёт — программный рендеринг, старый видеодрайвер, часть сессий в
//! ветке, — WebKit печатает `Failed to create GBM buffer` и оставляет окно
//! пустым. Переменная `WEBKIT_DISABLE_DMABUF_RENDERER=1` переключает WebKit
//! на программный вывод; приложение ставит её само, чтобы пользователю не
//! приходилось подбирать обходной путь вручную.

/// Выставляет переменную окружения, как это делает `set_var`.
fn set_var(key: &str, value: impl AsRef<std::ffi::OsStr>) {
    // SAFETY: вызывается из `main` до запуска потоков и из единственного теста.
    unsafe { std::env::set_var(key, value) }
}

/// Отключает рендеринг через DMABUF. Возвращает `true`, если переменная
/// выставлена этим вызовом.
///
/// Под Wayland WebKit отображает страницу без GBM, поэтому там обходной путь
/// не нужен. Явно заданное пользователем значение не переопределяется.
pub fn disable_dmabuf_on_x11() -> bool {
    let key = "WEBKIT_DISABLE_DMABUF_RENDERER";
    if std::env::var_os(key).is_some() {
        return false;
    }
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        return false;
    }
    set_var(key, "1");
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    // Переменные процесса меняет только этот тест, поэтому он один.
    #[test]
    fn respects_existing_value_and_skips_wayland() {
        let key = "WEBKIT_DISABLE_DMABUF_RENDERER";
        let orig_dmabuf = std::env::var_os(key);
        let orig_wayland = std::env::var_os("WAYLAND_DISPLAY");

        set_var(key, "0");
        assert!(!disable_dmabuf_on_x11());
        assert_eq!(std::env::var(key).expect("value").as_str(), "0");

        std::env::remove_var(key);
        set_var("WAYLAND_DISPLAY", "wayland-0");
        assert!(!disable_dmabuf_on_x11());
        assert!(std::env::var_os(key).is_none());

        std::env::remove_var("WAYLAND_DISPLAY");
        assert!(disable_dmabuf_on_x11());
        assert_eq!(std::env::var(key).expect("value").as_str(), "1");

        std::env::remove_var(key);
        restore(key, orig_dmabuf);
        restore("WAYLAND_DISPLAY", orig_wayland);
    }

    fn restore(key: &str, value: Option<std::ffi::OsString>) {
        match value {
            Some(value) => set_var(key, &value),
            None => std::env::remove_var(key),
        }
    }
}
