# Сборка релиза и AUR

## Что получает пользователь

В GitHub Release публикуются:

- `marktext-rs-<версия>-x86_64` — готовый бинарник одним файлом;
- `marktext-rs-<версия>-x86_64.tar.gz` — бинарник, `.desktop`, SVG-иконка,
  `LICENSE` и `README.md`;
- файлы `.sha256` с контрольными суммами бинарника и архива;
- `PKGBUILD` и `marktext-rs-bin.SRCINFO` с уже подставленной суммой.

Пользователю не нужны Rust, Node.js и сборочные зависимости: AUR-пакет
`marktext-rs-bin` скачивает этот архив и распаковывает готовый бинарник.

## Запуск с файлами

Ярлыки рабочих столов передают файл по-разному: `%f` — путь, `%u` —
`file://`-URL (так делают Thunar и Exo в Xfce). Приложение принимает обе формы:
`file://`-аргумент превращается в путь с раскрытием `%20` и подобных
последовательностей. Ассоциация `text/plain` добавляет файлы `.txt` в список
программ «Открыть с помощью», но не делает редактор программой по умолчанию:
Markdown удобнее оставить в нём, а `.txt` — в текстовом редакторе.

## Рендеринг окна

WebKitGTK на X11 рисует страницу через GPU-буферы (DMABUF/GBM). Если
видеодрайвер буферов не даёт — программный рендеринг Mesa, часть сессий в
ветке, — WebKit пишет `Failed to create GBM buffer` и оставляет окно пустым.
Приложение само выставляет `WEBKIT_DISABLE_DMABUF_RENDERER=1`, когда сессия
не Wayland, и переменная ещё не задана: пользователю не нужно подбирать
обходной путь. Явно заданное значение (в том числе `=0`) не переопределяется;
в логе `MTX_TRACE=1` обход виден строкой `[boot] dmabuf-disabled`.

## Локальная проверка

```bash
packaging/build-release.sh 0.1.0 /tmp/mtx-release
cp /tmp/mtx-release/marktext-rs-0.1.0-x86_64.tar.gz /tmp/mtx-srcdest/
cd packaging/aur
SRCDEST=/tmp/mtx-srcdest PKGDEST=/tmp/mtx-pkg makepkg --nodeps
namcap /tmp/mtx-pkg/marktext-rs-bin-0.1.0-1-x86_64.pkg.tar.zst
```

`makepkg --printsrcinfo` должен совпадать с `.SRCINFO`. После изменения шаблона
перегенерируйте оба файла:

```bash
packaging/aur/render.sh <версия> <sha256>
```

## Выпуск версии

1. Обновите версию в `Cargo.toml` (`[workspace.package]`) и `ui/package.json`.
2. Закоммитьте изменения и поставьте тег: `git tag v0.1.0`.
3. Отправьте коммит и тег: `git push origin main --tags`.

Workflow `Release` соберёт проект на Ubuntu 22.04 (совместимый glibc),
проверит версию, создаст архив и GitHub Release. После этого он обновит
`PKGBUILD`/`.SRCINFO` в `main` с фактической SHA-256.

## Публикация в AUR

Для автоматической отправки в AUR добавьте в GitHub Secrets приватный SSH-ключ
`AUR_SSH_PRIVATE_KEY`, привязанный к аккаунту AUR. Workflow отправит
`PKGBUILD` и `.SRCINFO` в `ssh://aur@aur.archlinux.org/marktext-rs-bin.git`.
Без секрета шаг пропускается, а файлы всё равно обновляются в репозитории
и прикладываются к релизу.

Первая публикация вручную:

```bash
git clone ssh://aur@aur.archlinux.org/marktext-rs-bin.git
cp packaging/aur/PKGBUILD packaging/aur/.SRCINFO marktext-rs-bin/
cd marktext-rs-bin
git add PKGBUILD .SRCINFO
git commit -m 'marktext-rs-bin 0.1.0-1'
git push
```
