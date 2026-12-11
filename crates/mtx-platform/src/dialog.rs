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

fn dialog(
    parent: &Window,
    title: &str,
    action: FileChooserAction,
    accept: &str,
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
    dialog.add_filter(markdown_filter());
    dialog
}

/// Открыть диалог выбора файла; `None` — пользователь отменил.
pub fn pick_open(parent: &Window) -> Option<PathBuf> {
    let dialog = dialog(parent, "Открыть файл", FileChooserAction::Open, "Открыть");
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
    let dialog = dialog(
        parent,
        "Сохранить файл",
        FileChooserAction::Save,
        "Сохранить",
    );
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
