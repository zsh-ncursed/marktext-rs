# AUR: marktext-rs-bin

Пакет ставит готовый бинарник из GitHub Releases, без сборки из исходников.

## Первая публикация

1. Создайте на AUR пакет `marktext-rs-bin` (имя свободно на момент добавления).
2. Склонируйте его:

   ```sh
   git clone ssh://aur@aur.archlinux.org/marktext-rs-bin.git
   ```

3. Скопируйте `PKGBUILD` и `.SRCINFO` из этого каталога и отправьте коммит.
4. Для новой версии запустите релизный workflow: он пересчитает `sha256sums`
   и приложит готовые `PKGBUILD`/`.SRCINFO` к GitHub Release.

## Локальная проверка

```sh
makepkg --printsrcinfo -p PKGBUILD
makepkg -p PKGBUILD
namcap marktext-rs-bin-*.pkg.tar.zst
```

Проверка без скачивания: положите собранный архив в `SRCDEST` и запустите
`makepkg --nodeps -p PKGBUILD`.
