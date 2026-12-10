#!/usr/bin/env bash
# Собирает воспроизводимый архив релиза из уже собранного бинарника.
# Использование: packaging/build-release.sh <версия> [каталог-вывода]
set -euo pipefail

version="${1:?укажите версию, например 0.1.0}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="${2:-$root/dist-release}"
binary="${MTX_BINARY:-$root/target/release/marktext-rs}"
archive_name="marktext-rs-$version-x86_64"
stage="$out/$archive_name"
archive="$out/$archive_name.tar.gz"

[[ -x "$binary" ]] || { echo "нет бинарника: $binary" >&2; exit 1; }

rm -rf "$stage" "$archive" "$archive.sha256" "$out/$archive_name" "$out/$archive_name.sha256"
mkdir -p "$stage"
install -m755 "$binary" "$stage/marktext-rs"
install -m644 "$root/LICENSE" "$stage/LICENSE"
install -m644 "$root/README.md" "$stage/README.md"
install -m644 "$root/packaging/marktext-rs.desktop" "$stage/marktext-rs.desktop"
install -m644 "$root/packaging/marktext-rs.svg" "$stage/marktext-rs.svg"

epoch="${SOURCE_DATE_EPOCH:-$(git -C "$root" log -1 --format=%ct 2>/dev/null || date +%s)}"
tar --sort=name --mtime="@$epoch" --owner=0 --group=0 --numeric-owner \
    -cf - -C "$out" "$archive_name" | gzip -9n > "$archive"
rm -rf "$stage"
install -m755 "$binary" "$out/$archive_name"
(
  cd "$out"
  sha256sum "$archive_name.tar.gz" > "$archive_name.tar.gz.sha256"
  sha256sum "$archive_name" > "$archive_name.sha256"
)
echo "архив: $archive"
echo "бинарник: $out/$archive_name"
echo "sha256: $(cut -d" " -f1 "$archive.sha256")"
