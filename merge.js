// Страница склейки: открывается на вкладке расширения, склеивает видео + звук
// через ffmpeg.wasm и отдаёт готовый файл в загрузки.
"use strict";

const $ = (s) => document.querySelector(s);
const statusEl = $("#status");
const fillEl = $("#fill");
const hintEl = $("#hint");

let ffmpeg = null;
let lastLog = "";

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
    chrome.runtime.sendMessage(msg).catch(() => {});
  } catch (e) {
    // попап закрыт — не страшно
  }
}

async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  const ff = new FFmpegWASM.FFmpeg();
  ff.on("progress", ({ progress }) => {
    const p = Math.max(0, Math.min(1, progress || 0));
    setStatus("Склеиваю видео и звук… " + Math.round(p * 100) + "%", p);
    notify({ type: "merge-progress", progress: p });
  });
  ff.on("log", ({ message }) => {
    const s = String(message);
    if (s.includes("Error") || s.includes("error")) lastLog = s;
  });
  await ff.load({
    coreURL: chrome.runtime.getURL("ffmpeg/ffmpeg-core.js"),
    wasmURL: chrome.runtime.getURL("ffmpeg/ffmpeg-core.wasm"),
  });
  ffmpeg = ff;
  return ff;
}

// Диагностика: какие диапазоны/варианты запроса проходят со страницы.
async function diagTab(tab, url) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      args: [url],
      func: async (u) => {
        const out = [];
        const tests = [
          ["1024б", { Range: "bytes=0-1023" }],
          ["1МБ", { Range: "bytes=0-1048575" }],
          ["8МБ", { Range: "bytes=0-8388607" }],
          ["без Range", {}],
        ];
        for (const [name, headers] of tests) {
          try {
            const r = await fetch(u, { headers });
            let snippet = "";
            if (!r.ok) {
              try {
                snippet = (await r.text()).slice(0, 100).replace(/\s+/g, " ");
              } catch (e) {}
            }
            out.push(name + ": " + r.status + (snippet ? " («" + snippet + "»)" : ""));
          } catch (e) {
            out.push(name + ": ошибка " + ((e && e.message) || e));
          }
        }
        return out;
      },
    });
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

// --- Скачивание через контекст вкладки YouTube ---
// googlevideo отдаёт потоки только запросам со страницы youtube.com,
// поэтому при 403 качаем через executeScript на открытой вкладке YouTube.

async function getYoutubeTab() {
  try {
    const tabs = await chrome.tabs.query({ url: "*://*.youtube.com/*" });
    return tabs.find((t) => t.id != null) || null;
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

async function fetchBytesViaTab(url) {
  const tab = await getYoutubeTab();
  if (!tab) throw new Error("нет открытой вкладки YouTube");
  // googlevideo режет большие диапазоны (8 МБ → 403), поэтому подбираем
  // размер куска: при 403/413/416 уменьшаем его вдвое.
  let chunk = 4 * 1024 * 1024;
  const MIN_CHUNK = 262144;
  let out = null;
  let off = 0;
  let total = null;
  while (true) {
    const end = total !== null ? Math.min(off + chunk, total) - 1 : off + chunk - 1;
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      args: [url, off, end],
      func: async (u, start, stop) => {
        try {
          const r = await fetch(u, {
            headers: { Range: "bytes=" + start + "-" + stop },
          });
          if (r.status !== 200 && r.status !== 206) return { error: "HTTP " + r.status };
          const buf = new Uint8Array(await r.arrayBuffer());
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
          return { b64: btoa(s), total };
        } catch (e) {
          return { error: (e && e.message) || String(e) };
        }
      },
    });
    const info = res && res.result;
    if (info && info.error && /^HTTP (403|413|416)/.test(info.error) && chunk > MIN_CHUNK) {
      chunk = Math.floor(chunk / 2);
      setStatus("Скачиваю потоки… (кусок " + Math.round(chunk / 1024) + " КБ)", null);
      continue;
    }
    if (!info || info.error) {
      let diag = [];
      if (off === 0) diag = await diagTab(tab, url);
      throw new Error(
        ((info && info.error) || "нет ответа") +
          (diag.length ? " [" + diag.join(" | ") + "]" : "")
      );
    }
    const part = b64ToU8(info.b64);
    if (total === null) {
      total =
        info.total !== null && info.total !== undefined ? info.total : part.length;
      out = new Uint8Array(total);
    }
    out.set(part, off);
    off += part.length;
    setStatus(
      "Скачиваю потоки… " + (total ? Math.round((off / total) * 100) : 0) + "%",
      total ? off / total : null
    );
    if (part.length === 0 || off >= total) break;
  }
  return out.subarray(0, off);
}

async function fetchBytes(url) {
  let why = "";
  try {
    const res = await fetch(url, { credentials: "include" });
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    why = "HTTP " + res.status;
  } catch (e) {
    why = "ошибка " + ((e && e.message) || e);
  }
  try {
    return await fetchBytesViaTab(url);
  } catch (e) {
    throw new Error(
      "Поток не скачался: " + why + " (вкладка: " + ((e && e.message) || e) + ")" + expireInfo(url)
    );
  }
}

async function handleMerge(job) {
  try {
    $("#name").textContent = job.filename;

    // Сначала качаем потоки (ссылки свежие), а ffmpeg грузится параллельно.
    const ffPromise = getFFmpeg();
    ffPromise.catch(() => {});
    notify({ type: "merge-status", status: "merging" });
    setStatus("Скачиваю потоки видео и звука…", null);

    const isWebm = job.container === "webm";
    const vName = "input_v." + (isWebm ? "webm" : "mp4");
    const aName = "input_a." + (isWebm ? "webm" : "m4a");
    const outName = "output." + (isWebm ? "webm" : "mp4");

    // Последовательно: при скачивании через вкладку используется общий буфер.
    const vBuf = await fetchBytes(job.videoUrl);
    const aBuf = await fetchBytes(job.audioUrl);

    setStatus("Загружаю ffmpeg (при первом запуске — пара секунд)…", null);
    notify({ type: "merge-status", status: "loading" });
    const ff = await ffPromise;
    await ff.writeFile(vName, vBuf);
    await ff.writeFile(aName, aBuf);

    setStatus("Склеиваю видео и звук…", 0);
    const code = await ff.exec(["-i", vName, "-i", aName, "-c", "copy", outName]);
    if (code !== 0) {
      throw new Error(
        "ffmpeg завершился с кодом " + code + (lastLog ? ": " + lastLog : "")
      );
    }

    const data = await ff.readFile(outName);
    const blob = new Blob([data], { type: isWebm ? "video/webm" : "video/mp4" });

    // Освобождаем память ffmpeg.
    Promise.all([
      ff.deleteFile(vName).catch(() => {}),
      ff.deleteFile(aName).catch(() => {}),
      ff.deleteFile(outName).catch(() => {}),
    ]);

    const url = URL.createObjectURL(blob);
    const id = await chrome.downloads.download({
      url,
      filename: job.filename,
      saveAs: !!job.saveAs,
    });

    // Освобождаем blob, когда скачивание закончится.
    const onChanged = (delta) => {
      if (delta.id !== id) return;
      const state = delta.state && delta.state.current;
      if (state === "complete" || state === "interrupted") {
        URL.revokeObjectURL(url);
        chrome.downloads.onChanged.removeListener(onChanged);
      }
    };
    chrome.downloads.onChanged.addListener(onChanged);

    setStatus("Готово! Файл скачивается: " + job.filename, 1);
    hintEl.textContent = "Эту вкладку можно закрыть.";
    notify({ type: "merge-done" });
  } catch (e) {
    const message = (e && e.message) || String(e);
    setStatus("Ошибка: " + message, null, true);
    hintEl.textContent = "Попробуй другое качество или перезагрузи страницу с видео.";
    notify({ type: "merge-error", message });
  }
}

(async () => {
  try {
    const st = await chrome.storage.local.get("mergeJob");
    const job = st && st.mergeJob;
    if (!job) {
      setStatus("Нет задачи для склейки. Открой видео и нажми на значок расширения.", null, true);
      return;
    }
    await handleMerge(job);
  } catch (e) {
    setStatus("Ошибка: " + ((e && e.message) || e), null, true);
  }
})();
