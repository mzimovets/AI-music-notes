#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
host=root@4678e4d48708.vps.myjino.ru
tmp=$(mktemp -d /tmp/notes.XXXXXXXX)
opts="-o ControlMaster=auto -o ControlPath=$tmp/socket -o ControlPersist=15m -p 49190"
remote_notes() { ssh $opts "$host" "$@"; }
finish_notes() {
  ssh -O exit -o ControlPath="$tmp/socket" -p 49190 "$host" 2>/dev/null || true
  rm -rf "$tmp"
}
trap finish_notes EXIT
case ${1:-deploy} in
 rollback) remote_notes bash -s -- rollback < scripts/offline-release.sh; exit ;;
 deploy) ;;
 *) exit 2 ;;
esac
export PATH="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:$PATH"
node -e 'if (+process.versions.node.split(".")[0] !== 24) throw Error("Нужна Node 24")'
branch=feature/offline-first
sha=$(git rev-parse HEAD)
repo="$HOME/Documents/Projects/AI-music-notes"
test "$(git branch --show-current)" = "$branch"
test -z "$(git status --porcelain)" || { echo "Есть локальные изменения, остановка"; exit 1; }
echo 'Получаю публичные настройки с VPS'
remote_notes 'cd /home/AI-music-notes && for f in .env .env.production .env.local .env.production.local; do if test -f "$f"; then grep -E "^[[:space:]]*NEXT_PUBLIC_[A-Z0-9_]+=" "$f" || true; echo; fi; done' > "$tmp/env"
node - "$tmp/env" <<'JS'
const env = require('dotenv').parse(require('fs').readFileSync(process.argv[2]))
const url = env.NEXT_PUBLIC_BROWSER_BACK_URL || env.NEXT_PUBLIC_BASIC_BACK_URL
if (!env.NEXT_PUBLIC_BASIC_BACK_URL || !/^https:\/\//.test(url || '') || /localhost|127\.0\.0\.1/.test(url))
  throw Error("Проверьте адрес API на VPS")
for (const k of Object.keys(process.env)) if(k.startsWith('NEXT_PUBLIC_')) delete process.env[k]
console.log('API браузера',new URL(url).origin)
require('child_process').execFileSync('npm',['run','build'],{stdio:'inherit',env:{...process.env,...env,NEXT_PUBLIC_BASIC_BACK_URL:'http://127.0.0.1:4000',NEXT_PUBLIC_BROWSER_BACK_URL:url,BUILD_ID:String(Date.now())}})
JS
git diff --exit-code --quiet HEAD
echo 'Отправляю только отдельную ветку'
git -C "$repo" fetch --no-tags "$PWD" "refs/heads/$branch:refs/heads/$branch"
git -C "$repo" push --quiet origin "$sha:refs/heads/$branch"
stage="/home/.music-$sha"
remote_notes "umask 077; mkdir -p '$stage/new/.next'"
rsync -az --delete --exclude=/cache/ -e "ssh $opts" .next/ "$host:$stage/new/.next/"
rsync -az -e "ssh $opts" public/sw.js "$host:$stage/new/sw.js"
remote_notes bash -s -- deploy "$sha" "$(cat .next/BUILD_ID)" "$(shasum -a 256 public/sw.js | cut -d' ' -f1)" < scripts/offline-release.sh

printf '%s %s %s\n' "$sha" "$(cat .next/BUILD_ID)" "$(shasum -a 256 public/sw.js | cut -d' ' -f1)" > "$(git rev-parse --git-path music-vps-build)"
