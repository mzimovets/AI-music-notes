import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { execFile } from "node:child_process";
import { dirname } from "node:path";
import { promisify } from "node:util";
import { readFileSync, existsSync, statSync } from "node:fs";

const run = promisify(execFile);
const APP_DIR = "/mnt/ssd/AI-music-notes";
const LOG_FILE = "/tmp/git-update.log";
const branch = "feature/offline-first";
const onBoard = () => process.env.IS_LOCAL_SERVER === "true" && process.cwd() === APP_DIR;
const git = async (...args: string[]) => (await run("git", args, {
  cwd: APP_DIR, timeout: 15000, env: {...process.env,GIT_TERMINAL_PROMPT:"0"}
})).stdout.trim();
const clean = (line: string) => line.replace(/https?:\/\/[^\s@/]+@/g,"https://***@");
let checking: Promise<string> | undefined;
function fetchBranch() {
  return checking ??= git("fetch","--no-tags","origin",
    "refs/heads/"+branch+":refs/remotes/origin/"+branch).finally(() => { checking = undefined; });
}

/**
 * Последние строки журнала обновления — то, что реально печатают git и npm.
 *
 * Без них застрявший процент ничего не объясняет: «5%» одинаково выглядит и
 * когда плата не достучалась до GitHub, и когда не хватило места на диске.
 * Шум вроде полосы загрузки npm выкидываем, иначе за ним не видно ошибок.
 */
function readLogTail(limit = 40): string[] {
  try {
    return clean(readFileSync(LOG_FILE, "utf8"))
      .split("\n")
      .map((line) => line.replace(/\r.*$/, "").trimEnd())
      .filter((line) => line && !/^[\s|/\\\-=*]+$/.test(line))
      .slice(-limit);
  } catch {
    return [];
  }
}

/**
 * Человеческая причина остановки вместо «застряло на 5%».
 *
 * Разбираем то, что печатают git и npm: чаще всего у платы просто нет
 * интернета, и по одной цифре процента это не отличить от любой другой беды.
 */
function explainFailure(log: string, stale: boolean): { reason: string; fix: string } {
  if (/npm: command not found|node: command not found|Не найдена рабочая пара/.test(log))
    return {
      reason: "Служба обновления не нашла Node.js 24 и npm",
      fix: "Проверьте установку Node.js и npm у пользователя pi. Текущая версия продолжает работать.",
    };
  if (/Could not resolve host|Temporary failure in name resolution/.test(log))
    return {
      reason: "Плата не видит github.com: нет интернета или не работает DNS",
      fix: "На вкладке «Сеть» проверьте подключение USB-адаптера к сети с интернетом. Локальная сеть планшетов работает отдельно.",
    };
  if (/Authentication failed|could not read Username|Permission denied \(publickey/.test(log))
    return {
      reason: "GitHub не пустил: не приняты логин и пароль или ключ доступа",
      fix: "Зайдите на плату по SSH и выполните git pull вручную — git скажет, чего именно ему не хватает. Возможно, истёк токен доступа.",
    };
  if (/no space left on device|ENOSPC/i.test(log))
    return {
      reason: "На диске платы закончилось место",
      fix: "Освободите место: на плате в папке приложения выполните npm run cleanup — он удалит неиспользуемые PDF и старые записи. Загруженность диска видна на вкладке «Система».",
    };
  if (/Your local changes|would be overwritten|Merge conflict/.test(log))
    return {
      reason: "На плате есть свои правки, и обновление не ложится поверх них",
      fix: "Сохраните изменения отдельно и проверьте git status перед обновлением.",
    };
  if (/unable to access|Connection timed out|Failed to connect/.test(log))
    return {
      reason: "Не удалось достучаться до репозитория",
      fix: "Проверьте интернет на плате и повторите. Если сеть в порядке, GitHub может быть временно недоступен — попробуйте через несколько минут.",
    };
  if (/npm ERR!/.test(log))
    return {
      reason: "Не установились зависимости",
      fix: "Чаще всего виноват оборвавшийся интернет. Проверьте связь и повторите обновление. Если повторяется — на плате выполните npm install и посмотрите полную ошибку.",
    };
  if (/sudo:|systemctl/.test(log) && /error|failed/i.test(log))
    return {
      reason: "Код обновился, но службы не перезапустились",
      fix: "Перезапустите вручную на плате: sudo systemctl restart music-backend music-frontend. Если не поможет — перезагрузите плату.",
    };

  const line = log
    .split("\n")
    .reverse()
    .find((l) => /fatal:|error:|npm ERR!/.test(l));
  if (line)
    return {
      reason: line.replace(/^(fatal|error|npm ERR!):?\s*/i, "").trim(),
      fix: "Разверните подробности ниже и покажите последние строки — по ним будет понятно, что делать дальше.",
    };

  return stale
    ? {
        reason: "Обновление остановилось и больше ничего не пишет в журнал",
        fix: "Скорее всего оборвалась связь во время загрузки. Запустите обновление заново. Если плата с тех пор не отвечает — перезагрузите её.",
      }
    : {
        reason: "Обновление прервалось",
        fix: "Запустите обновление заново. Если повторится — разверните подробности ниже.",
      };
}

export async function GET(req: NextRequest) {
  if (!onBoard()) return NextResponse.json({error:"Доступно только на плате"}, {status:404});
  let processStatus: "idle" | "running" | "restarting" | "done" = "idle";
  let updateProgress = 0;
  let updateStage = "";
  let updateError = "";
  let updateFix = "";
  const logTail = readLogTail();

  if (existsSync(LOG_FILE)) {
    const { mtimeMs } = statSync(LOG_FILE);
    const log = clean(readFileSync(LOG_FILE, "utf8"));

    // Во время сборки Next.js на RPi паузы могут быть 10–15 мин — даём больше времени
    const isBuilding = log.includes("BUILDING") && !log.includes("DONE");
    const staleMs = isBuilding ? 20 * 60_000 : 3 * 60_000;
    const stale = Date.now() - mtimeMs > staleMs;

    // Явные признаки ошибки git pull (нет интернета, нет доступа и т.д.)
    const hasPullError =
      log.includes("PULLING") &&
      !log.includes("INSTALLING") &&
      (log.includes("fatal:") || log.includes("error:") || log.includes("Could not") || stale);

    if (log.includes("FAILED")) {
      // Сценарий сам отметил провал — причину берём из его же вывода
      processStatus = "idle"; updateProgress = 0; updateStage = "";
      ({ reason: updateError, fix: updateFix } = explainFailure(log, stale));
    } else if (hasPullError) {
      // git pull упал — показываем ошибку, не крутим спиннер
      processStatus = "idle"; updateProgress = 0; updateStage = "";
      ({ reason: updateError, fix: updateFix } = explainFailure(log, stale));
    } else if (stale && !log.includes("DONE")) {
      // Журнал давно не пополняется, а до готовности дело не дошло. Раньше
      // это молча считалось простоем: на экране навсегда оставался последний
      // процент, и человек не понимал, идёт ли ещё что-то
      processStatus = "idle"; updateProgress = 0; updateStage = "";
      ({ reason: updateError, fix: updateFix } = explainFailure(log, stale));
    } else if (log.includes("DONE")) {
      processStatus = "done"; updateProgress = 100; updateStage = "Готово";
    } else if (log.includes("RESTARTING")) {
      processStatus = "restarting"; updateProgress = 90; updateStage = "Перезапуск сервисов";
    } else if (log.includes("BUILDING")) {
      if (log.includes("Route (app)") || log.includes("✓ Compiled")) {
        processStatus = "running"; updateProgress = 85; updateStage = "Финализация сборки";
      } else if (log.includes("Creating an optimized") || log.includes("▲ Next.js")) {
        processStatus = "running"; updateProgress = 70; updateStage = "Сборка приложения";
      } else {
        processStatus = "running"; updateProgress = 60; updateStage = "Сборка приложения";
      }
    } else if (log.includes("INSTALLING")) {
      processStatus = "running"; updateProgress = 35; updateStage = "Установка зависимостей";
    } else if (log.includes("PULLING")) {
      processStatus = "running"; updateProgress = 15; updateStage = "Загрузка кода";
    } else if (log.includes("START")) {
      processStatus = "running"; updateProgress = 5; updateStage = "Запуск";
    }
  }

  const progress = {processStatus, updateProgress, updateStage, updateError, updateFix, logTail};
  if (processStatus === "running" || processStatus === "restarting" || req.nextUrl.searchParams.has("status"))
    return NextResponse.json(progress);
  try {
    await fetchBranch();
    const [sha, remote, history] = await Promise.all([
      git("rev-parse","HEAD"), git("rev-parse","origin/"+branch),
      git("log","origin/"+branch,"-10","--pretty=format:%h|%aI|%s"),
    ]);
    const recentCommits = history.split("\n").map(line => {
      const [sha,date,...message] = line.split("|");
      return {sha,date,message:message.join("|")};
    });
    const [ahead, behind] = (await git("rev-list","--left-right","--count",sha+"..."+remote))
      .split(/\s+/).map(Number);
    const info = {remote:recentCommits[0],localSha:sha.slice(0,7),recentCommits};
    if (ahead && behind) {
      return NextResponse.json({...progress,...info,hasUpdate:false,
        error:"На плате и в GitHub есть разные изменения. Требуется сверка версий."});
    }
    const installed = readFileSync(APP_DIR+"/.next/BUILD_ID","utf8").trim();
    const revision = APP_DIR+"/.next/MUSIC_COMMIT";
    const builtSha = existsSync(revision) ? readFileSync(revision,"utf8").trim() : "";
    // Серверная правка не требует пересборки Next. Сравниваем исходники интерфейса.
    let rebuild = !installed || process.env.NEXT_PUBLIC_BUILD_ID !== installed || !builtSha;
    if (!rebuild && builtSha !== sha) {
      rebuild = !/^[0-9a-f]{40}$/.test(builtSha) || !!await git("diff","--name-only",builtSha,sha,
        "--",".",":(exclude)server",":(exclude)tests",":(exclude)docs",":(exclude)*.sh");
    }
    const note = ahead ? "Версия на плате новее версии в GitHub"
      : !behind && rebuild ? "Установленная сборка требует обновления" : "";
    const hasUpdate = !ahead && (behind > 0 || rebuild);
    return NextResponse.json({...progress,...info,hasUpdate,note,
      updateError:hasUpdate ? updateError : "", updateFix:hasUpdate ? updateFix : ""});
  } catch {
    return NextResponse.json({...progress,error:"Не удалось проверить ветку " + branch});
  }
}

export async function POST(req: NextRequest) {
  if (!onBoard()) return NextResponse.json({error:"Доступно только на плате"},{status:404});
  const token = await getToken({req,secret:process.env.NEXTAUTH_SECRET});
  if (token?.role !== "регент") return NextResponse.json({error:"Войдите на плате как регент"},{status:403});
  const uid = process.getuid?.();
  try {
    // Отдельная служба переживает разрыв связи с планшетом и перезапуск фронтенда.
    await run("systemd-run", ["--user","--collect","--unit=music-update",
      "--setenv=PATH="+dirname(process.execPath)+":"+(process.env.PATH || "/usr/bin:/bin"),"/bin/bash",APP_DIR+"/scripts/board-release.sh","online"],
      {env:{...process.env,XDG_RUNTIME_DIR:"/run/user/"+uid},timeout:8000});
    return NextResponse.json({ok:true});
  } catch {
    return NextResponse.json({error:"Проверьте запущенное обновление и службу systemd пользователя pi"},{status:409});
  }
}
