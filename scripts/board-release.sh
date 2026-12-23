#!/bin/bash
# Запуск вне cgroup music-frontend, чтобы пережить перезапуск Next.
set -eEo pipefail
umask 077
cd /mnt/ssd/AI-music-notes
exec 9>.git/music-release.lock
flock -n 9 || { echo "Обновление уже выполняется"; exit 1; }
log=/tmp/git-update.log
exec >"$log" 2>&1
echo "START $(date)"
export GIT_TERMINAL_PROMPT=0
branch=feature/offline-first
root=$PWD
state=$root/.git/music-releases
mkdir -p "$state"
old=$(git rev-parse HEAD)
restore() {
  trap - ERR
  echo "Возвращаю прежнюю сборку"
  git checkout --detach "$(cat "$backup/head")" || return 1
  for item in .next node_modules public/sw.js; do
    if [ -e "$backup/$item" ]; then
      if [ -e "$item" ]; then mv "$item" "$backup/failed/$item" || return 1; fi
      mv "$backup/$item" "$item" || return 1
    fi
  done
  cp -p "$backup/lock" package-lock.json || return 1
  sudo -n systemctl restart music-backend || return 1
  sudo -n systemctl restart music-frontend || return 1
}
switching=0
failed() {
  trap - ERR
  if [ "$switching" = 1 ]; then restore || echo "Ошибка восстановления"; fi
  echo FAILED
  exit 1
}
trap failed ERR
if [ "$1" = rollback ]; then
  backup=$(cat "$state/latest")
  test "$old" = "$(cat "$backup/target")"
  git diff --quiet HEAD -- . ':(exclude)package-lock.json'
  restore || failed
  echo DONE
  exit
fi
# systemd не читает профиль интерактивного SSH. Используем тот же Node,
# что у работающего приложения, затем проверяем установленные версии NVM.
if [ "$1" != bundle ]; then
  runtime=
  find_runtime() {
    local dir
    for dir in "$@"; do
      [ -x "$dir/node" ] && [ -x "$dir/npm" ] || continue
      "$dir/node" -e 'process.exit(+process.versions.node.split(".")[0] === 24 ? 0 : 1)' || continue
      PATH="$dir:$PATH" "$dir/npm" --version >/dev/null 2>&1 || continue
      runtime=$dir
      return 0
    done
    return 1
  }
  node_bin=$(command -v node || true)
  if ! find_runtime "${node_bin%/*}" "${NVM_DIR:-$HOME/.nvm}"/versions/node/v24.*/bin /usr/local/bin /usr/bin; then
    echo "error: Не найдена рабочая пара Node.js 24 и npm"
    failed
  fi
  export PATH="$runtime:$PATH"
  echo "Node $(node -v), npm $(npm -v)"
fi
echo PULLING
if [ "$1" = bundle ]; then
  git fetch --no-tags "$2/code.bundle" "refs/heads/$branch"
else
  timeout 120 git fetch --no-tags origin "refs/heads/$branch"
fi
target=$(git rev-parse FETCH_HEAD)
if [ "$old" != "$target" ] && git merge-base --is-ancestor "$target" "$old"; then
  echo 'error: На плате уже установлена более новая версия'
  failed
fi
git merge-base --is-ancestor "$old" "$target" || { echo 'error: Ветка расходится с установленной версией'; failed; }
git diff --quiet --cached HEAD
git diff --quiet HEAD -- . ':(exclude)package-lock.json' || { echo 'error: Your local changes'; failed; }
git diff --quiet "$old" "$target" -- server/package.json server/package-lock.json server/node_modules || { echo 'error: Смена зависимостей API требует отдельной установки'; failed; }
test -s .next/BUILD_ID && test -s public/sw.js && test -d node_modules || failed
backup=$(mktemp -d "$state/release.XXXXXXXX")
mkdir -p "$backup"/{public,failed/public,new}
echo "$old" > "$backup/head"
echo "$target" > "$backup/target"
cp -p package-lock.json "$backup/lock"
echo INSTALLING
stage=$backup/new
git archive "$target" | tar -xf - -C "$stage"
for f in .env .env.production .env.local .env.production.local; do
  if [ -f "$f" ]; then cp -p "$f" "$stage/"; fi
done
(
  trap - ERR
  cd "$stage"
  if [ "$1" = bundle ]; then
    tar -xf "$2/runtime.tar"
    echo BUILDING
  else
    npm ci --include=dev --ignore-scripts --no-audit --no-fund --prefer-offline
    echo BUILDING
    NEXT_PUBLIC_BASIC_BACK_URL=http://127.0.0.1:4000 npm run build
  fi
  node -e "require('next'); require('ws'); require('sharp')"
  test -s .next/BUILD_ID
  test -s public/sw.js
)
echo "$target" > "$stage/.next/MUSIC_COMMIT"
build=$(cat "$stage/.next/BUILD_ID")
echo RESTARTING
test "$(git rev-parse HEAD)" = "$old"
git diff --quiet HEAD -- . ':(exclude)package-lock.json'
cmp package-lock.json "$backup/lock"
switching=1
git restore --worktree -- package-lock.json
git checkout --detach "$target"
for item in .next node_modules public/sw.js; do
  mv "$item" "$backup/$item"
  mv "$stage/$item" "$item"
done
sudo -n systemctl restart music-backend
sudo -n systemctl restart music-frontend
for i in {1..30}; do
  if curl -fsS --max-time 3 http://127.0.0.1:3000/api/build-id | grep -Fq "\"buildId\":\"$build\"" &&
     curl -fsS --max-time 3 http://127.0.0.1:3000/api/local-server | grep -q '"isLocal":true' &&
     curl -fsS --max-time 3 http://127.0.0.1:4000/categories | grep -q '"local":true' &&
     curl -fsS --max-time 5 http://127.0.0.1:3000/sw.js | cmp - public/sw.js; then
    echo "$backup" > "$state/latest"
    echo "Проверена сборка $build"
    echo DONE
    exit 0
  fi
  sleep 2
done
failed
