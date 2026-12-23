#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export PATH="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:$PATH"
export COPYFILE_DISABLE=1
branch=feature/offline-first
sha=$(git rev-parse HEAD)
base=aec41fb648e46a8f36006765b8167440e8949778
dir=$(git rev-parse --absolute-git-dir)/board-$sha
host=${PI_HOST:-pi@192.168.4.1}
case ${1:-send} in
  prepare)
    test "$(git branch --show-current)" = "$branch"
    read -r deployed build sw < "$(git rev-parse --git-path music-vps-build)"
    test "$sha" = "$deployed" && test "$build" = "$(cat .next/BUILD_ID)" &&
      test "$sw" = "$(shasum -a 256 public/sw.js | cut -d' ' -f1)" || { echo "Сначала выполните bash deploy-offline.sh"; exit 1; }
    mkdir -p "$dir"
    git bundle create "$dir/code.bundle" "$base..refs/heads/$branch"
    cp scripts/board-release.sh package.json package-lock.json "$dir/"
    echo 'Получаю зависимости Raspberry Pi (Linux ARM64)'
    (cd "$dir" && npm ci --ignore-scripts --include=dev --include=optional --os=linux --cpu=arm64 --libc=glibc --no-audit --no-fund)
    test -d "$dir/node_modules/@img/sharp-linux-arm64"
    test -d "$dir/node_modules/@next/swc-linux-arm64-gnu"
    tar --exclude=.next/cache --exclude=.next/dev -cf "$dir/runtime.tar" .next public/sw.js -C "$dir" node_modules
    (cd "$dir" && shasum -a 256 runtime.tar code.bundle board-release.sh > SHA256SUMS)
    echo "Готово для передачи по локальной сети. Сборка $build"
    ;;
  send)
    test -s "$dir/SHA256SUMS" || { echo 'Сначала выполните bash deploy-board.sh prepare'; exit 1; }
    remote="/mnt/ssd/AI-music-notes/.git/incoming-$sha"
    socket=$(mktemp -d /tmp/notespi.XXXXXXXX)
    opts="-o ControlMaster=auto -o ControlPersist=10m -o ControlPath=$socket/s"
    trap 'ssh -O exit -o ControlPath="$socket/s" "$host" 2>/dev/null || true; rmdir "$socket" || true' EXIT
    ssh $opts "$host" "set -e; test \"\$(uname -m)\" = aarch64; cd /mnt/ssd/AI-music-notes; test -d .git; mkdir -p -m 700 '$remote'"
    rsync -azh --partial --progress -e "ssh $opts" "$dir"/{runtime.tar,code.bundle,board-release.sh,SHA256SUMS} "$host:$remote/"
    ssh $opts "$host" "set -e; cd '$remote'; sha256sum -c SHA256SUMS; export NVM_DIR=\$HOME/.nvm; if [ -s \$NVM_DIR/nvm.sh ]; then . \$NVM_DIR/nvm.sh; fi; node -v; nohup bash '$remote/board-release.sh' bundle '$remote' </dev/null >launch.log 2>&1 &"
    echo "Проверяю запуск на плате"
    ssh $opts "$host" "cd '$remote'; for i in {1..100}; do
      if grep -q '^Проверена сборка ' /tmp/git-update.log && grep -q '^DONE' /tmp/git-update.log && test \"\$(git -C /mnt/ssd/AI-music-notes rev-parse HEAD)\" = '$sha'; then
        tail -2 /tmp/git-update.log; exit 0
      fi
      if test -s launch.log || grep -q '^FAILED' /tmp/git-update.log; then break; fi
      sleep 2
    done; cat launch.log; tail -15 /tmp/git-update.log | sed -E 's#https?://[^ ]+#<URL>#g'; exit 1"
    ;;
  *) exit 2 ;;
esac
