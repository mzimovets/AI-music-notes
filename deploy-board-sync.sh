#!/bin/bash
# Установка исправления синхронизации поверх конкретной версии приложения.
set -euo pipefail
cd "$(dirname "$0")"
base=2e77e65be9c4bc03d1760272ed18e989038d2cf8
target=$(git rev-parse HEAD)
git merge-base --is-ancestor "$base" HEAD
git diff --quiet "$base" HEAD -- . ':(exclude)server/push-remote.js' ':(exclude)server/sync-client.js' ':(exclude)tests/library-sync.mjs' ':(exclude)deploy-board-sync.sh'
git diff --quiet HEAD
tmp=$(mktemp -d /tmp/notespi.XXXXXXXX)
host=${PI_HOST:-pi@192.168.4.1}
opts="-o ControlMaster=auto -o ControlPersist=5m -o ControlPath=$tmp/s"
trap 'ssh -O exit -o ControlPath="$tmp/s" "$host" 2>/dev/null || true; rm -f "$tmp/sync.bundle"; rmdir "$tmp" || true' EXIT
git bundle create "$tmp/sync.bundle" "$base..HEAD"
scp $opts "$tmp/sync.bundle" "$host:/mnt/ssd/AI-music-notes/.git/sync-$target.bundle"
ssh $opts "$host" bash -s -- "$base" "$target" <<'PI'
set -eu -o pipefail
umask 077
cd /mnt/ssd/AI-music-notes
exec 9>.git/music-release.lock
flock -n 9
installed=$(git rev-parse HEAD)
case "$installed" in
  "$1"|860a0aea0888b72e6c6c2d76d3f6b8df67307150) ;;
  *) echo "Другая версия на плате: $installed"; exit 1 ;;
esac
test "$(cat .next/BUILD_ID)" = 1798027262668
git diff --quiet HEAD -- server/push-remote.js server/sync-client.js
git fetch --no-tags ".git/sync-$2.bundle" HEAD
test "$(git rev-parse FETCH_HEAD)" = "$2"
backup=$(mktemp -d "$PWD/.git/before-sync.XXXXXXXX")
echo "Резервная копия $backup"
cp -a server/database.db server/uploads "$backup/"
for file in push-outbox.json sync-state.json; do
  if test -f server/$file; then cp -p "server/$file" "$backup/"; fi
done
release=$(cat .git/music-releases/latest)
test "$(cat "$release/target")" = "$installed"
restore() {
  trap - EXIT
  git checkout --detach "$installed"
  echo "$installed" > "$release/target"
  sudo -n systemctl restart music-backend
  echo "Возвращён прежний код API"
  exit 1
}
review=server/backups/sync-review
if [ -s "$backup/push-outbox.json" ]; then
  mkdir -p "$review"
  if [ ! -e "$review/before.json" ]; then cp -p "$backup/push-outbox.json" "$review/before.json"; fi
fi
trap restore EXIT
git checkout --detach "$2"
sudo -n systemctl restart music-backend
for i in {1..20}; do
  if curl -fs --max-time 3 http://127.0.0.1:4000/categories | grep -q '"local":true'; then
    echo "$2" > "$release/target"
    trap - EXIT
    echo 'API запущен. Начинается сверка с сайтом.'
    for attempt in {1..120}; do
      if [ -f "$review/pending.jsonl" ] && [ ! -e "$backup/displayed" ]; then
        echo 'Сохранены отдельно для проверки'
        cat "$review/pending.jsonl"
        touch "$backup/displayed"
      fi
      if [ -s server/sync-state.json ] && grep -q '"verifiedCovers":true' server/sync-state.json &&
          ! cmp -s server/sync-state.json "$backup/sync-state.json"; then
        echo 'Сверка с сайтом завершена. Проверьте индикатор на планшете.'
        exit 0
      fi
      if (( attempt % 6 == 0 )); then echo "Ожидаю завершения сверки ($((attempt*5)) с)"; fi
      sleep 5
    done
    echo 'Код установлен, завершение сверки пока не подтверждено.'
    exit 2
  fi
  sleep 1
done
exit 1
PI
