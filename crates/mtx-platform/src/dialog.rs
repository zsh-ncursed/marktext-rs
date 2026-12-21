//! Нативные диалоги выбора файла на GTK: тот же тулкит, что у окна и WebView.

use std::path::PathBuf;

use gtk::prelude::*;
use gtk::{FileChooserAction, FileChooserDialog, FileFilter, ResponseType, Window};

fn markdown_filter() -> FileFilter {
    let filter = FileFilter::new();
    filter.set_name(Some("Markdown"));
    for pattern in ["*.md", "*.markdown", "*.mdown", "*.mkd", "*.txt"] {
        filter.add_pattern(pattern);
    }
    filter
}

fn image_filter() -> FileFilter {
    let filter = FileFilter::new();
    filter.set_name(Some("Картинки"));
    for pattern in [
        "*.png", "*.jpg", "*.jpeg", "*.gif", "*.webp", "*.svg", "*.bmp",
    ] {
        filter.add_pattern(pattern);
    }
    filter
}

/// Фильтр по шаблонам: имя для списка в диалоге и сами шаблоны.
fn pattern_filter(name: &str, patterns: &[&str]) -> FileFilter {
    let filter = FileFilter::new();
    filter.set_name(Some(name));
    for pattern in patterns {
        filter.add_pattern(pattern);
    }
    filter
}

fn html_filter() -> FileFilter {
    let filter = FileFilter::new();
    filter.set_name(Some("HTML"));
    for pattern in ["*.html", "*.htm"] {
        filter.add_pattern(pattern);
    }
    filter
}

fn pdf_filter() -> FileFilter {
    let filter = FileFilter::new();
    filter.set_name(Some("PDF"));
    filter.add_pattern("*.pdf");
    filter
}

fn dialog(
    parent: &Window,
    title: &str,
    action: FileChooserAction,
    accept: &str,
    filter: FileFilter,
) -> FileChooserDialog {
    let dialog = FileChooserDialog::builder()
        .title(title)
        .action(action)
        .modal(true)
        .build();
    dialog.set_transient_for(Some(parent));
    dialog.set_destroy_with_parent(true);
    dialog.add_button("Отмена", ResponseType::Cancel);
    dialog.add_button(accept, ResponseType::Accept);
    dialog.set_default_response(ResponseType::Accept);
    dialog.add_filter(filter);
    dialog
}

/// Открыть диалог выбора файла; `None` — пользователь отменил.
pub fn pick_open(parent: &Window) -> Option<PathBuf> {
    let dialog = dialog(
        parent,
        "Открыть файл",
        FileChooserAction::Open,
        "Открыть",
        markdown_filter(),
    );
    let response = dialog.run();
    let chosen = dialog.filename();
    dialog.close();
    if response == ResponseType::Accept {
        chosen
    } else {
        None
    }
}

/// Общая часть диалогов сохранения: предлагаемое имя и подтверждение перезаписи.
fn save_dialog(
    parent: &Window,
    title: &str,
    accept: &str,
    filter: FileFilter,
    suggested: Option<&str>,
) -> Option<PathBuf> {
    let dialog = dialog(parent, title, FileChooserAction::Save, accept, filter);
    dialog.set_do_overwrite_confirmation(true);
    if let Some(name) = suggested {
        dialog.set_current_name(name);
    }
    let response = dialog.run();
    let chosen = dialog.filename();
    dialog.close();
    if response == ResponseType::Accept {
        chosen
    } else {
        None
    }
}

/// Открыть диалог сохранения; `suggested` — имя по умолчанию.
pub fn pick_save(parent: &Window, suggested: Option<&str>) -> Option<PathBuf> {
    save_dialog(
        parent,
        "Сохранить файл",
        "Сохранить",
        markdown_filter(),
        suggested,
    )
}

/// Диалог экспорта в HTML (§4.8): имя `note.html` и фильтр `*.html`.
pub fn pick_save_html(parent: &Window, suggested: Option<&str>) -> Option<PathBuf> {
    save_dialog(
        parent,
        "Экспорт в HTML",
        "Экспортировать",
        html_filter(),
        suggested,
    )
}

/// Диалог экспорта в PDF (§4.8): имя `note.pdf` и фильтр `*.pdf`.
pub fn pick_save_pdf(parent: &Window, suggested: Option<&str>) -> Option<PathBuf> {
    save_dialog(
        parent,
        "Экспорт в PDF",
        "Экспортировать",
        pdf_filter(),
        suggested,
    )
}

/// Диалог растрового экспорта (§4.8): `note.png` или `note.jpeg`.
pub fn pick_save_image(parent: &Window, suggested: Option<&str>, jpeg: bool) -> Option<PathBuf> {
    let (title, accept, name, pattern) = if jpeg {
        ("Экспорт в JPEG", "Экспортировать", "JPEG", "*.jpeg")
    } else {
        ("Экспорт в PNG", "Экспортировать", "PNG", "*.png")
    };
    save_dialog(
        parent,
        title,
        accept,
        pattern_filter(name, &[pattern, "*.jpg"]),
        suggested,
    )
}

/// Диалог экспорта через pandoc (§4.8): расширение и подпись формата.
pub fn pick_save_document(
    parent: &Window,
    title: &str,
    format_title: &str,
    extension: &str,
    suggested: Option<&str>,
) -> Option<PathBuf> {
    let pattern = format!("*.{extension}");
    save_dialog(
        parent,
        title,
        "Экспортировать",
        pattern_filter(format_title, &[&pattern]),
        suggested,
    )
}

/// Диалог выбора папки проекта (§4.6); `None` — пользователь отменил.
pub fn pick_folder(parent: &Window) -> Option<PathBuf> {
    let dialog = FileChooserDialog::builder()
        .title("Открыть папку")
        .action(FileChooserAction::SelectFolder)
        .modal(true)
        .build();
    dialog.set_transient_for(Some(parent));
    dialog.set_destroy_with_parent(true);
    dialog.add_button("Отмена", ResponseType::Cancel);
    dialog.add_button("Открыть", ResponseType::Accept);
    dialog.set_default_response(ResponseType::Accept);
    let response = dialog.run();
    let chosen = dialog.filename();
    dialog.close();
    if response == ResponseType::Accept {
        chosen
    } else {
        None
    }
}

/// Диалог выбора картинки для вставки/замены пути (FR-EDIT-10).
pub fn pick_image(parent: &Window) -> Option<PathBuf> {
    let dialog = FileChooserDialog::builder()
        .title("Выбрать картинку")
        .action(FileChooserAction::Open)
        .modal(true)
        .build();
    dialog.set_transient_for(Some(parent));
    dialog.set_destroy_with_parent(true);
    dialog.add_button("Отмена", ResponseType::Cancel);
    dialog.add_button("Выбрать", ResponseType::Accept);
    dialog.set_default_response(ResponseType::Accept);
    dialog.add_filter(image_filter());
    let response = dialog.run();
    let chosen = dialog.filename();
    dialog.close();
    if response == ResponseType::Accept {
        chosen
    } else {
        None
    }
}
