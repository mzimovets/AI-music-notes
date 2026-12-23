#!/bin/bash
set -euo pipefail
umask 077
cd /home/AI-music-notes
base=aec41fb648e46a8f36006765b8167440e8949778
original=/home/.music-offline-backup
state=$original
exec 9>/home/.music-release.lock
flock -n 9 || exit 1
# Каждой сборке соответствует своя точка возврата. После отката
# снова доступна предыдущая. Первые две папки сохраняют прежние имена.
level=0
while [ -f "$state/target" ]; do
  previous=$state
  previousBase=$base
  base=$(cat "$state/target")
  level=$((level+1))
  state=$original.patch
  if [ "$level" -gt 1 ]; then state=$original.patch-$level; fi
done
if [ "$1" = rollback ] && [ "$level" -gt 0 ]; then
  state=$previous
  base=$previousBase
fi
front=ai-music-front
restart_api() {
  if [ -f "$state/api" ]; then
    pm2 restart ai-music-back >/dev/null
    for attempt in {1..15}; do
      if curl -fsS --max-time 3 http://127.0.0.1:4000/categories | grep -q '"status":"ok"'; then return 0; fi
      sleep 1
    done
    return 1
  fi
}
verify_release() {
  local url i
  for url in http://127.0.0.1:3000 https://songs.nevsky-sobor.ru; do
    for i in {1..12}; do
      if curl -fsS --max-time 5 "$url/api/build-id?check=$1" | grep -Fq "\"buildId\":\"$1\"" &&
        curl -fsS --max-time 10 "$url/sw.js" | sha256sum | grep -q "^$2 "; then break; fi
      sleep 2
    done
    if [ "$i" = 12 ]; then
      curl -fsS --max-time 5 "$url/api/build-id?check=$1" | grep -Fq "\"buildId\":\"$1\"" || return 1
      curl -fsS --max-time 10 "$url/sw.js" | sha256sum | grep -q "^$2 " || return 1
    fi
  done
}
restore_release() {
  trap - EXIT
  local current back item
  current=$(git rev-parse HEAD)
  back=$(cat "$state/branch")
  [[ "$current" = "$base" || "$current" = "$(cat "$state/target")" ]] || { echo 'Версия на VPS уже изменилась'; exit 1; }
  test "$(git rev-parse "$back")" = "$base"
  pm2 stop "$front" >/dev/null
  git checkout "$back"
  for item in .next node_modules public/sw.js; do
    if [ -e "$state/old/$item" ]; then
      if [ -e "$item" ]; then mv "$item" "$state/failed/$item"; fi
      mv "$state/old/$item" "$item"
    fi
  done
  if [ -f "$state/lock" ]; then cp -p "$state/lock" package-lock.json; fi
  restart_api
  pm2 restart "$front" >/dev/null
  verify_release "$(cat .next/BUILD_ID)" "$(sha256sum public/sw.js | cut -d' ' -f1)"
  mv "$state" "$state.restored-$(date +%s)"
  echo 'Прежняя сборка восстановлена и проверена'
}
if [ "$1" = rollback ]; then
  test -f "$state/target" || { echo 'Нет сохранённой выкладки'; exit 1; }
  restore_release
  exit
fi
target=$2
stage=/home/.music-$target
test ! -e "$state" || { echo 'Уже есть выкладка с резервной копией'; exit 1; }
test "$(git rev-parse HEAD)" = "$base" || { echo "Другая версия на VPS: $(git rev-parse --short HEAD). Остановлено"; exit 1; }
git fetch origin feature/offline-first
test "$(git rev-parse FETCH_HEAD)" = "$target"
git merge-base --is-ancestor "$base" "$target"
git diff --quiet --cached HEAD
git diff --quiet HEAD -- app components config lib next.config.mjs package.json .nvmrc scripts || { echo 'На VPS есть правки исходников'; exit 1; }
test -s .next/BUILD_ID && test -s public/sw.js && test -d node_modules || exit 1
test "$(cat "$stage/new/.next/BUILD_ID")" = "$3"
echo "$4  $stage/new/sw.js" | sha256sum -c -
items=(.next public/sw.js)
if ! git diff --quiet "$base" "$target" -- package.json package-lock.json; then
git archive "$target" package.json package-lock.json | tar -x -C "$stage/new"
(cd "$stage/new" && npm ci --include=dev --ignore-scripts --no-audit --no-fund && node -e "require('next');require('fs').accessSync('node_modules/pdfjs-dist/legacy/build/pdf.min.mjs')") || exit 1
items+=(node_modules)
fi
pm2 describe "$front" >/dev/null
mkdir -p "$state"/{old,failed}/public
git symbolic-ref --short -q HEAD > "$state/branch" || echo "$base" > "$state/branch"
if ! git diff --quiet "$base" "$target" -- server; then
  pm2 describe ai-music-back >/dev/null
  touch "$state/api"
fi
echo "$target" > "$state/target"
trap 'echo "Ошибка переключения. Возвращаю прежнюю сборку"; restore_release; exit 1' EXIT
if ! git diff --quiet -- package-lock.json; then
  cp -p package-lock.json "$state/lock"
  git restore --worktree -- package-lock.json
fi
pm2 stop "$front" >/dev/null
git checkout --detach "$target"
for item in "${items[@]}"; do
  mv "$item" "$state/old/$item"
  mv "$stage/new/${item#public/}" "$item"
done
restart_api
pm2 restart "$front" >/dev/null
verify_release "$3" "$4"
trap - EXIT
echo "Готово. Сборка $3 и sw.js проверены на сайте."
