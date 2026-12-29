// Вкладка загрузки: открывается расширением, скачивает потоки через контекст
// вкладки YouTube (googlevideo режет прямые запросы и большие Range-запросы),
// при склейке соединяет видео + звук через ffmpeg.wasm и отдаёт файл в загрузки.
"use strict";

const ext = globalThis.browser || globalThis.chrome;

const $ = (s) => document.querySelector(s);
const statusEl = $("#status");
const fillEl = $("#fill");
const hintEl = $("#hint");
const logEl = $("#log");

let ffmpeg = null;
let lastProgressAt = 0;
let lastProgressLog = 0;
let lastLog = "";
let activeTabId = null;

function fmtBytes(n) {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + " МБ";
  if (n >= 1024) return Math.round(n / 1024) + " КБ";
  return n + " Б";
}

function ts() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}

function logStep(text) {
  const line = "[" + ts() + "] " + text;
  if (logEl) {
    logEl.textContent += (logEl.textContent ? "\n" : "") + line;
    const lines = logEl.textContent.split("\n");
    if (lines.length > 80) logEl.textContent = lines.slice(-80).join("\n");
    logEl.scrollTop = logEl.scrollHeight;
  }
  try {
    (window.__ytdlSteps = window.__ytdlSteps || []).push(line);
  } catch (e) {
    // не критично
  }
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("таймаут " + Math.round(ms / 1000) + " с: " + label));
    }, ms);
    Promise.resolve(promise).then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

function setStatus(text, percent, isError) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", !!isError);
  if (percent === null || percent === undefined) {
    fillEl.classList.add("indeterminate");
    fillEl.style.width = "";
  } else {
    fillEl.classList.remove("indeterminate");
    fillEl.style.width = Math.round(Math.max(0, Math.min(1, percent)) * 100) + "%";
  }
}

function notify(msg) {
  try {
    const p = ext.runtime.sendMessage(msg);
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch (e) {
    // попап закрыт — не страшно
  }
}

async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  const ff = new FFmpegWASM.FFmpeg();
  ff.on("progress", ({ progress }) => {
    const p = Math.max(0, Math.min(1, progress || 0));
    lastProgressAt = Date.now();
    setStatus("Склеиваю видео и звук… " + Math.round(p * 100) + "%", p);
    notify({ type: "merge-progress", phase: "merge", progress: p });
    if (Date.now() - lastProgressLog > 2000) {
      lastProgressLog = Date.now();
      logStep("ffmpeg: " + Math.round(p * 100) + "%");
    }
  });
  ff.on("log", ({ message }) => {
    const s = String(message);
    if (s.includes("Error") || s.includes("error")) lastLog = s;
  });
  logStep("Загружаю ffmpeg…");
  await withTimeout(
    ff.load({
      coreURL: ext.runtime.getURL("ffmpeg/ffmpeg-core.js"),
      wasmURL: ext.runtime.getURL("ffmpeg/ffmpeg-core.wasm"),
    }),
    120000,
    "загрузка ffmpeg"
  );
  logStep("ffmpeg загружен");
  ffmpeg = ff;
  return ff;
}

// Диагностика: какие диапазоны/варианты запроса проходят со страницы.
async function diagTab(tab, url) {
  try {
    const [res] = await ext.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      args: [url, withRangeParam(url, 0, 1023), withRangeParam(url, 0, 1048575)],
      func: async (rawUrl, u1024, u1mb) => {
        const out = [];
        const tests = [
          ["1024б", u1024, { Range: "bytes=0-1023" }],
          ["1МБ", u1mb, { Range: "bytes=0-1048575" }],
          ["без Range", rawUrl, {}],
        ];
        try {
          const own = (window.__ytdlOwnUrls = window.__ytdlOwnUrls || new Set());
          for (const t of tests) own.add(t[1]);
        } catch (e) {}
        for (const [name, u, headers] of tests) {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 12000);
          try {
            const r = await fetch(u, {
              headers,
              credentials: "omit",
              signal: ctrl.signal,
            });
            clearTimeout(timer);
            let snippet = "";
            if (!r.ok) {
              try {
                snippet = (await r.text()).slice(0, 100).replace(/\s+/g, " ");
              } catch (e) {}
            }
            out.push(name + ": " + r.status + (snippet ? " («" + snippet + "»)" : ""));
          } catch (e) {
            clearTimeout(timer);
            const msg =
              e && e.name === "AbortError" ? "таймаут 12 с" : (e && e.message) || e;
            out.push(name + ": ошибка " + msg);
          }
        }
        return out;
      },
    });
    if (res && res.error) {
      return ["диагностика: " + ((res.error && res.error.message) || res.error)];
    }
    return (res && res.result) || [];
  } catch (e) {
    return ["диагностика: " + ((e && e.message) || e)];
  }
}

function expireInfo(url) {
  try {
    const exp = parseInt(new URL(url).searchParams.get("expire"), 10);
    if (!exp) return "";
    const left = Math.round(exp - Date.now() / 1000);
    return " [expire через " + left + " с]";
  } catch (e) {
    return "";
  }
}

function urlInfo(url) {
  try {
    const u = new URL(url);
    return {
      range: u.searchParams.get("range"),
      clen: parseInt(u.searchParams.get("clen"), 10) || null,
      c: u.searchParams.get("c") || "",
      hasPot: u.searchParams.has("pot"),
      hasN: u.searchParams.has("n"),
    };
  } catch (e) {
    return { range: null, clen: null, c: "", hasPot: false, hasN: false };
  }
}

// googlevideo разрешает скачивать только тот диапазон, который записан в
// параметре range самой ссылки (плеер кладёт туда range=0-…), и отвечает 403
// на Range-заголовок за его пределами. Поэтому на каждый кусок подставляем
// свой range=start-end — так же делает yt-dlp для фрагментов DASH.
function withRangeParam(url, start, end) {
  const r = "range=" + start + "-" + end;
  const hashAt = url.indexOf("#");
  const hash = hashAt === -1 ? "" : url.slice(hashAt);
  const base = hashAt === -1 ? url : url.slice(0, hashAt);
  if (/([?&])range=[^&]*/.test(base)) {
    return base.replace(/([?&])range=[^&]*/, "$1" + r) + hash;
  }
  return base + (base.includes("?") ? "&" : "?") + r + hash;
}

function isGooglevideo(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === "googlevideo.com" || h.endsWith(".googlevideo.com");
  } catch (e) {
    return false;
  }
}

// --- Скачивание через контекст вкладки YouTube ---
// googlevideo отдаёт потоки только запросам со страницы youtube.com
// и с заголовком Range, поэтому качаем через executeScript на вкладке.

const YOUTUBE_RE = /^https:\/\/(www\.|m\.|music\.)?youtube\.com\//;
const WATCH_RE = /^https:\/\/(www\.|m\.)?youtube\.com\/(watch\?|shorts\/)/;

async function getYoutubeTab() {
  if (activeTabId != null) {
    try {
      const t = await ext.tabs.get(activeTabId);
      if (t && t.id != null && YOUTUBE_RE.test(t.url || "")) return t;
    } catch (e) {
      // вкладка закрыта или недоступна
    }
  }
  try {
    const tabs = await ext.tabs.query({ url: "*://*.youtube.com/*" });
    return (
      tabs.find((t) => t.id != null && WATCH_RE.test(t.url || "")) ||
      tabs.find((t) => t.id != null) ||
      null
    );
  } catch (e) {
    return null;
  }
}

function b64ToU8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function fetchBytesViaTab(url, label, knownSize, withDiag) {
  const tab = await getYoutubeTab();
  if (!tab) throw new Error("нет открытой вкладки YouTube");
  logStep(
    "Вкладка YouTube: id=" + tab.id + ", " + (tab.url || "url неизвестен")
  );

  const ui = urlInfo(url);
  const linkBits = [];
  if (ui.c) linkBits.push("c=" + ui.c);
  if (ui.range) {
    linkBits.push("range=" + ui.range + " → подставляю range под каждый кусок");
  } else {
    linkBits.push("без range");
  }
  if (ui.hasPot) linkBits.push("есть pot");
  if (ui.hasN) linkBits.push("есть n");
  logStep(label + ": ссылка (" + linkBits.join(", ") + ")");

  // googlevideo режет большие диапазоны (8 МБ → 403), поэтому подбираем
  // размер куска: при 403/413/416 уменьшаем его вдвое.
  let chunk = 4 * 1024 * 1024;
  const MIN_CHUNK = 262144;
  let off = 0;
  let total =
    (typeof knownSize === "number" && knownSize > 0 ? knownSize : null) ||
    ui.clen ||
    null;
  let out = null;
  const parts = [];
  if (total) {
    out = new Uint8Array(total);
    logStep(label + ": ожидаемый размер " + fmtBytes(total));
  }
  let lastLogged = 0;

  while (true) {
    const end = total !== null ? Math.min(off + chunk, total) - 1 : off + chunk - 1;
    if (end < off) break;
    const requested = end - off + 1;
    const reqUrl = withRangeParam(url, off, end);
    let res;
    try {
      [res] = await withTimeout(
        ext.scripting.executeScript({
          target: { tabId: tab.id },
          world: "MAIN",
          args: [reqUrl, off, end],
          func: async (u, start, stop) => {
            // Помечаем свои запросы, чтобы проба не принимала их за потоки плеера.
            try {
              (window.__ytdlOwnUrls = window.__ytdlOwnUrls || new Set()).add(u);
            } catch (e) {}
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 40000);
            try {
              const r = await fetch(u, {
                headers: { Range: "bytes=" + start + "-" + stop },
                credentials: "omit",
                signal: ctrl.signal,
              });
              if (r.status !== 200 && r.status !== 206) {
                clearTimeout(timer);
                return { error: "HTTP " + r.status, status: r.status };
              }
              const buf = new Uint8Array(await r.arrayBuffer());
              clearTimeout(timer);
              let total = null;
              const cr = r.headers.get("content-range");
              if (cr) {
                const m = cr.match(/\/(\d+)\s*$/);
                if (m) total = parseInt(m[1], 10);
              }
              let s = "";
              const step = 0x8000;
              for (let i = 0; i < buf.length; i += step) {
                s += String.fromCharCode.apply(null, buf.subarray(i, i + step));
              }
              return { b64: btoa(s), total, status: r.status };
            } catch (e) {
              clearTimeout(timer);
              const msg =
                e && e.name === "AbortError"
                  ? "таймаут 40 с"
                  : (e && e.message) || String(e);
              return { error: msg };
            }
          },
        }),
        60000,
        "запрос куска " + off
      );
    } catch (e) {
      throw new Error("вкладка: " + ((e && e.message) || e));
    }

    let info = res && res.result;
    if (!info && res && res.error) {
      info = {
        error:
          "ошибка вкладки: " + ((res.error && res.error.message) || res.error),
      };
    }

    const effectiveTotal =
      info && typeof info.total === "number" && info.total > 0
        ? info.total
        : total;
    const desc = info
      ? info.error
        ? info.error
        : "HTTP " +
          info.status +
          ", " +
          fmtBytes(Math.floor(((info.b64 || "").length * 3) / 4)) +
          ", размер " +
          (effectiveTotal ? fmtBytes(effectiveTotal) : "неизвестен")
      : "нет ответа";
    logStep(
      label +
        ": кусок " +
        fmtBytes(off) +
        "–" +
        fmtBytes(end) +
        " → " +
        desc
    );

    if (info && info.error) {
      // 416 при начале куска не с нуля = файл закончился раньше.
      const http416AtEnd = /^HTTP 416/.test(info.error) && off > 0;
      if (http416AtEnd) break;
      if (/^HTTP (403|413|416)/.test(info.error) && chunk > MIN_CHUNK) {
        chunk = Math.floor(chunk / 2);
        setStatus(
          label + "… (кусок " + Math.round(chunk / 1024) + " КБ)",
          null
        );
        notify({ type: "merge-status", status: "downloading" });
        continue;
      }
      let diag = [];
      if (off === 0 && withDiag) {
        try {
          diag = await withTimeout(diagTab(tab, url), 30000, "диагностика");
        } catch (e) {
          diag = ["диагностика: " + ((e && e.message) || e)];
        }
        if (diag.length) logStep(label + ": диагностика — " + diag.join(" | "));
      }
      throw new Error(
        ((info && info.error) || "нет ответа") +
          (diag.length ? " [" + diag.join(" | ") + "]" : "")
      );
    }

    const part = b64ToU8(info.b64);

    // Если размер файла стал известен — переходим на заранее выделенный буфер.
    if (total === null && typeof info.total === "number" && info.total > 0) {
      total = info.total;
      out = new Uint8Array(total);
      if (parts.length) {
        let pos = 0;
        for (const p of parts) {
          out.set(p, pos);
          pos += p.length;
        }
        parts.length = 0;
      }
    }
    if (out) {
      if (off + part.length > out.length) {
        const grown = new Uint8Array(off + part.length);
        grown.set(out.subarray(0, off));
        out = grown;
      }
      out.set(part, off);
    } else {
      // Content-Range может быть недоступен из-за CORS — тогда копим куски
      // и определяем конец файла по неполному последнему куску.
      parts.push(part);
    }
    off += part.length;

    const p = total ? off / total : null;
    setStatus(
      label +
        "… " +
        (p !== null ? Math.round(p * 100) + "% (" : "") +
        fmtBytes(off) +
        (p !== null ? ")" : ""),
      p
    );
    if (p !== null) {
      notify({ type: "merge-progress", phase: "download", progress: p });
    }
    if (off - lastLogged >= 4 * 1024 * 1024) {
      lastLogged = off;
      logStep(label + ": " + fmtBytes(off) + (total ? " / " + fmtBytes(total) : ""));
    }

    if (part.length === 0) break;
    if (info.status === 200) break; // сервер отдал файл целиком
    if (part.length > requested) break; // пришло больше, чем просили
    if (total !== null) {
      if (off >= total) break;
      // Кусок короче запрошенного при известном размере: либо файл кончился
      // раньше, либо сервер режет ответ — идём дальше со следующего байта
      // (в конце придёт 416 или пустой кусок).
    } else if (part.length < requested) {
      // Короткий кусок = конец файла (Content-Range недоступен).
      total = off;
      break;
    }
  }

  let buf;
  if (out) {
    buf = out.length === off ? out : out.subarray(0, off);
  } else {
    buf = new Uint8Array(off);
    let pos = 0;
    for (const p of parts) {
      buf.set(p, pos);
      pos += p.length;
    }
  }
  logStep(label + " готов: " + fmtBytes(off));
  return buf;
}

async function fetchBytesOne(url, label, knownSize, withDiag) {
  let why = "";
  if (!isGooglevideo(url)) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(url, { credentials: "include", signal: ctrl.signal });
        if (res.ok) {
          const data = new Uint8Array(await res.arrayBuffer());
          clearTimeout(timer);
          logStep("Прямой fetch: HTTP " + res.status + ", " + fmtBytes(data.length));
          return data;
        }
        why = "HTTP " + res.status;
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      why =
        e && e.name === "AbortError"
          ? "таймаут 15 с"
          : "ошибка " + ((e && e.message) || e);
    }
    logStep("Прямой fetch: " + why + " → качаю через вкладку YouTube");
  } else {
    // Из расширения googlevideo либо отвечает 403, либо запрос висит до
    // таймаута, поэтому сразу идём через вкладку YouTube.
    logStep(label + ": качаю через вкладку YouTube (googlevideo)");
  }
  try {
    return await fetchBytesViaTab(url, label, knownSize, withDiag);
  } catch (e) {
    throw new Error(
      "Поток не скачался: " +
        (why ? why + "; " : "") +
        "вкладка: " +
        ((e && e.message) || e) +
        expireInfo(url)
    );
  }
}

// Качает поток по основной ссылке, а если она не сработала (например, 403) —
// пробует запасные ссылки на тот же поток из других ответов плеера.
async function fetchBytes(url, label, knownSize, alts) {
  const list = [{ url, source: "" }];
  if (Array.isArray(alts)) {
    for (const a of alts) {
      const au = typeof a === "string" ? a : a && a.url;
      if (!au || list.some((x) => x.url === au)) continue;
      list.push({ url: au, source: (a && a.source) || "" });
    }
  }
  let lastErr = null;
  for (let i = 0; i < list.length; i++) {
    const cand = list[i];
    if (list.length > 1) {
      logStep(
        label +
          ": ссылка " +
          (i + 1) +
          " из " +
          list.length +
          (cand.source ? " (источник " + cand.source + ")" : "")
      );
    }
    try {
      return await fetchBytesOne(cand.url, label, knownSize, i === 0);
    } catch (e) {
      lastErr = e;
      const msg = (e && e.message) || String(e);
      if (i < list.length - 1) {
        logStep(
          label +
            ": ссылка " +
            (i + 1) +
            " не сработала" +
            (cand.source ? " (" + cand.source + ")" : "") +
            ", пробую запасную"
        );
        continue;
      }
      if (list.length > 1) {
        throw new Error(
          "все ссылки не сработали (" + list.length + "): " + msg
        );
      }
      throw e;
    }
  }
  throw lastErr || new Error("нет ссылок для скачивания");
}

// Отдаёт Blob в загрузки браузера. Если downloads.download не принял blob:,
// сохраняем через обычную ссылку <a download>.
async function saveBlob(blob, filename, saveAs) {
  const url = URL.createObjectURL(blob);
  let id;
  try {
    id = await ext.downloads.download({
      url,
      filename,
      saveAs: !!saveAs,
    });
    logStep("downloads.download → id " + id);
  } catch (e) {
    try {
      logStep(
        "downloads.download не сработал (" +
          ((e && e.message) || e) +
          "), сохраняю через <a download>"
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 120000);
      return;
    } catch (e2) {
      URL.revokeObjectURL(url);
      throw new Error("Не удалось сохранить файл: " + ((e && e.message) || e));
    }
  }

  const onChanged = (delta) => {
    if (delta.id !== id) return;
    const state = delta.state && delta.state.current;
    if (state === "complete" || state === "interrupted") {
      URL.revokeObjectURL(url);
      ext.downloads.onChanged.removeListener(onChanged);
    }
  };
  ext.downloads.onChanged.addListener(onChanged);
}

async function handleJob(job) {
  const isMerge = !!job.merge;
  try {
    const heading = isMerge ? "Склейка видео и звука" : "Загрузка видео";
    document.title = heading + " — YouTube Downloader";
    $("#heading").textContent = heading;
    $("#name").textContent = job.filename || "";
    activeTabId = job.tabId != null ? job.tabId : null;
    logStep(
      "Задача: " +
        (isMerge ? "склейка" : "загрузка") +
        ", файл: " +
        (job.filename || "?") +
        ", id вкладки: " +
        activeTabId +
        ", источник: " +
        (job.source || "?")
    );
    if (job.probe) {
      logStep("Проба: " + job.probe);
    }

    if (!isMerge) {
      notify({ type: "merge-status", status: "downloading" });
      setStatus("Скачиваю поток…", null);
      const buf = await fetchBytes(job.url, "Скачиваю поток", job.size, job.alts);
      const name = job.filename || "video";
      const type =
        job.mime ||
        (/\.webm$/i.test(name)
          ? "video/webm"
          : /\.m4a$/i.test(name)
          ? "audio/mp4"
          : "video/mp4");
      const blob = new Blob([buf], { type });
      setStatus("Сохраняю файл…", null);
      logStep("Сохраняю файл (" + fmtBytes(blob.size) + ")…");
      await saveBlob(blob, name, job.saveAs);
      setStatus("Готово! Файл сохраняется: " + name, 1);
      hintEl.textContent = "Эту вкладку можно закрыть.";
      notify({ type: "merge-done" });
      logStep("Готово");
      return;
    }

    // Сначала качаем потоки (ссылки свежие), а ffmpeg грузится параллельно.
    const ffPromise = getFFmpeg();
    ffPromise.catch(() => {});
    notify({ type: "merge-status", status: "downloading" });
    setStatus("Скачиваю потоки видео и звука…", null);

    const isWebm = job.container === "webm";
    const vName = "input_v." + (isWebm ? "webm" : "mp4");
    const aName = "input_a." + (isWebm ? "webm" : "m4a");
    const outName = "output." + (isWebm ? "webm" : "mp4");

    const vBuf = await fetchBytes(
      job.videoUrl,
      "Скачиваю видео",
      job.videoSize,
      job.videoAlts
    );
    logStep("Видео скачано: " + fmtBytes(vBuf.length));
    setStatus("Скачиваю звуковую дорожку…", null);
    const aBuf = await fetchBytes(
      job.audioUrl,
      "Скачиваю звук",
      job.audioSize,
      job.audioAlts
    );
    logStep("Звук скачан: " + fmtBytes(aBuf.length));

    setStatus("Загружаю ffmpeg (при первом запуске — пара секунд)…", null);
    notify({ type: "merge-status", status: "loading" });
    const ff = await ffPromise;

    logStep("Передаю файлы в ffmpeg…");
    await withTimeout(ff.writeFile(vName, vBuf), 90000, "запись видео в ffmpeg");
    await withTimeout(ff.writeFile(aName, aBuf), 90000, "запись звука в ffmpeg");
    logStep("Файлы переданы, запускаю ffmpeg");

    setStatus("Склеиваю видео и звук…", 0);
    notify({ type: "merge-status", status: "ffmpeg" });
    lastProgressAt = Date.now();
    const execPromise = ff.exec(["-i", vName, "-i", aName, "-c", "copy", outName]);
    execPromise.catch(() => {});
    let stallTimer = null;
    const watchdog = new Promise((_, reject) => {
      stallTimer = setInterval(() => {
        if (Date.now() - lastProgressAt > 90000) {
          clearInterval(stallTimer);
          reject(
            new Error(
              "ffmpeg завис: нет прогресса 90 с (возможно, не хватило памяти или поток повреждён)"
            )
          );
        }
      }, 5000);
    });
    let code;
    try {
      code = await Promise.race([execPromise, watchdog]);
    } finally {
      clearInterval(stallTimer);
    }
    logStep("ffmpeg завершился, код " + code);
    if (code !== 0) {
      throw new Error(
        "ffmpeg завершился с кодом " + code + (lastLog ? ": " + lastLog : "")
      );
    }

    const data = await withTimeout(
      ff.readFile(outName),
      60000,
      "чтение результата ffmpeg"
    );
    const blob = new Blob([data], {
      type: isWebm ? "video/webm" : "video/mp4",
    });
    logStep("Результат ffmpeg: " + fmtBytes(blob.size));

    // Освобождаем память ffmpeg.
    Promise.all([
      ff.deleteFile(vName).catch(() => {}),
      ff.deleteFile(aName).catch(() => {}),
      ff.deleteFile(outName).catch(() => {}),
    ]);

    setStatus("Сохраняю файл…", null);
    logStep("Сохраняю файл…");
    await saveBlob(blob, job.filename, job.saveAs);
    setStatus("Готово! Файл сохраняется: " + job.filename, 1);
    hintEl.textContent = "Эту вкладку можно закрыть.";
    notify({ type: "merge-done" });
    logStep("Готово");
  } catch (e) {
    let message = (e && e.message) || String(e);
    if (job && job.needLogin) {
      message +=
        " — YouTube требует вход в аккаунт (проверка «вы не бот»). Войди в YouTube в этом браузере или смени VPN-сервер, обнови страницу с видео и попробуй снова.";
    }
    logStep("ОШИБКА: " + message);
    setStatus("Ошибка: " + message, null, true);
    hintEl.textContent = job && job.needLogin
      ? "Войди в YouTube в этом браузере или смени VPN-сервер, обнови страницу и попробуй снова."
      : "Попробуй другое качество или перезагрузи страницу с видео.";
    notify({ type: "merge-error", message });
  }
}

(async () => {
  try {
    const id = new URLSearchParams(location.search).get("id");
    const key = id ? "mergeJob_" + id : "mergeJob";
    const st = await ext.storage.local.get(key);
    const job = st && st[key];
    if (job && id) {
      Promise.resolve(ext.storage.local.remove(key)).catch(() => {});
    }
    if (!job) {
      logStep("Задача не найдена: " + key);
      setStatus(
        "Нет задачи для загрузки. Открой видео и нажми на значок расширения.",
        null,
        true
      );
      return;
    }
    await handleJob(job);
  } catch (e) {
    logStep("ОШИБКА: " + ((e && e.message) || e));
    setStatus("Ошибка: " + ((e && e.message) || e), null, true);
  }
})();
