use std::fs;
use std::path::{Path, PathBuf};

/// Copies the built frontend (`ui/dist`) into OUT_DIR so the binary can embed it.
/// When `ui/dist` is missing, ships a minimal skeleton page instead of failing the build.
fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let dist = manifest.join("../../ui/dist");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("ui");
    println!("cargo:rerun-if-changed={}", dist.display());
    let _ = fs::remove_dir_all(&out);
    fs::create_dir_all(&out).unwrap();
    if dist.is_dir() {
        copy_tree(&dist, &out);
    } else {
        fs::write(
            out.join("index.html"),
            "<!doctype html><meta charset=\"utf-8\"><title>maektext-rs</title>\
             <body style=\"font:14px system-ui;padding:24px\">UI не собрана.
             Выполните <code>pnpm --dir ui build</code> и пересоберите проект.</body>",
        )
        .unwrap();
    }
}

fn copy_tree(from: &Path, to: &Path) {
    for entry in fs::read_dir(from).unwrap().flatten() {
        let path = entry.path();
        let target = to.join(entry.file_name());
        if path.is_dir() {
            fs::create_dir_all(&target).unwrap();
            copy_tree(&path, &target);
        } else {
            fs::copy(&path, &target).unwrap();
        }
    }
}
