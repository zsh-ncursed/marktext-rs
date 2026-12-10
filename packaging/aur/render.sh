#!/usr/bin/env bash
# Перегенерирует PKGBUILD и .SRCINFO для marktext-rs-bin.
# Использование: packaging/aur/render.sh <версия> <sha256 архива>
set -euo pipefail

version="${1:?укажите версию}"
sha="${2:?укажите sha256 архива}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

cat > "$root/PKGBUILD" <<'EOF'
# Maintainer: zsh-ncursed <zsh.ncursed@gmail.com>
pkgname=marktext-rs-bin
pkgver=@VERSION@
pkgrel=1
pkgdesc='Быстрый редактор Markdown на Rust и WebKitGTK'
arch=('x86_64')
url='https://github.com/zsh-ncursed/marktext-rs'
license=('MIT')
depends=('gtk3' 'webkit2gtk-4.1')
provides=('marktext-rs=@VERSION@')
conflicts=('marktext-rs')
options=(!strip !debug)
source_x86_64=("marktext-rs-@VERSION@-x86_64.tar.gz::https://github.com/zsh-ncursed/marktext-rs/releases/download/v@VERSION@/marktext-rs-@VERSION@-x86_64.tar.gz")
sha256sums_x86_64=('@SHA@')

package() {
  install -Dm755 "$srcdir/marktext-rs-@VERSION@-x86_64/marktext-rs" \
    "$pkgdir/usr/bin/marktext-rs"
  install -Dm644 "$srcdir/marktext-rs-@VERSION@-x86_64/marktext-rs.desktop" \
    "$pkgdir/usr/share/applications/marktext-rs.desktop"
  install -Dm644 "$srcdir/marktext-rs-@VERSION@-x86_64/marktext-rs.svg" \
    "$pkgdir/usr/share/icons/hicolor/scalable/apps/marktext-rs.svg"
  install -Dm644 "$srcdir/marktext-rs-@VERSION@-x86_64/LICENSE" \
    "$pkgdir/usr/share/licenses/$pkgname/LICENSE"
  install -Dm644 "$srcdir/marktext-rs-@VERSION@-x86_64/README.md" \
    "$pkgdir/usr/share/doc/$pkgname/README.md"
}
EOF

cat > "$root/.SRCINFO" <<'EOF'
pkgbase = marktext-rs-bin
	pkgdesc = Быстрый редактор Markdown на Rust и WebKitGTK
	pkgver = @VERSION@
	pkgrel = 1
	url = https://github.com/zsh-ncursed/marktext-rs
	arch = x86_64
	license = MIT
	depends = gtk3
	depends = webkit2gtk-4.1
	provides = marktext-rs=@VERSION@
	conflicts = marktext-rs
	options = !strip
	options = !debug
	source_x86_64 = marktext-rs-@VERSION@-x86_64.tar.gz::https://github.com/zsh-ncursed/marktext-rs/releases/download/v@VERSION@/marktext-rs-@VERSION@-x86_64.tar.gz
	sha256sums_x86_64 = @SHA@

pkgname = marktext-rs-bin
EOF

sed -i "s/@VERSION@/$version/g; s/@SHA@/$sha/g" "$root/PKGBUILD" "$root/.SRCINFO"
echo "обновлены: $root/PKGBUILD, $root/.SRCINFO"
