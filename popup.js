// Логика попапа: показывает видео и варианты скачивания.
"use strict";

const $ = (sel) => document.querySelector(sel);
const STATES = ["state-loading", "state-error", "state-nowatch", "content"];

function showState(id) {
  for (const s of STATES) $("#" + s).classList.toggle("hidden", s !== id);
}

// --- Статус и прогресс ---
const activeDownloads = new Map(); // downloadId -> percent (0..1)
let mergeState = null; // { text, percent | null }
let errorMsg = null;

function refreshStatus() {
  const box = $("#status");
  const fill = $("#progress-fill");
  const text = $("#status-text");
  box.classList.remove("error");

  if (activeDownloads.size) {
    const percents = [...activeDownloads.values()].filter((p) => p > 0);
    const p = percents.length ? Math.max(...percents) : 0;
    text.textContent = percents.length
      ? "Скачивание… " + Math.round(p * 100) + "%"
      : "Скачивание…";
    fill.classList.toggle("indeterminate", !percents.length);
    fill.style.width = percents.length ? p * 100 + "%" : "";
    box.classList.remove("hidden");
    return;
  }
  if (mergeState) {
    text.textContent = mergeState.text;
    fill.classList.toggle("indeterminate", mergeState.percent === null);
    fill.style.width =
      mergeState.percent === null ? "" : Math.round(mergeState.percent * 100) + "%";
    box.classList.remove("hidden");
    return;
  }
  if (errorMsg) {
    text.textContent = errorMsg;
    box.classList.add("error");
    fill.classList.remove("indeterminate");
    fill.style.width = "0%";
    box.classList.remove("hidden");
    return;
  }
  box.classList.add("hidden");
}

chrome.downloads.onCreated.addListener((item) => {
  activeDownloads.set(item.id, item.percentComplete || 0);
  refreshStatus();
});

chrome.downloads.onChanged.addListener((delta) => {
  if (!activeDownloads.has(delta.id)) return;
  if (delta.progress && typeof delta.progress.current === "number") {
    activeDownloads.set(delta.id, delta.progress.current);
  }
  if (
    delta.state &&
    (delta.state.current === "complete" || delta.state.current === "interrupted")
  ) {
    activeDownloads.delete(delta.id);
  }
  refreshStatus();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg) return;
  switch (msg.type) {
    case "merge-status":
      mergeState = {
        text:
          msg.status === "prep"
            ? "Готовлю склейку…"
            : msg.status === "queued"
            ? "Передаю задачу склейки…"
            : msg.status === "loading"
            ? "Загружаю ffmpeg (при первом запуске — пара секунд)…"
            : "Склеиваю видео и звук…",
        percent: null,
      };
      refreshStatus();
      break;
    case "merge-progress":
      mergeState = {
        text: "Склеиваю видео и звук… " + Math.round(msg.progress * 100) + "%",
        percent: msg.progress,
      };
      refreshStatus();
      break;
    case "merge-done":
      mergeState = null;
      refreshStatus();
      break;
    case "merge-error":
      mergeState = null;
      errorMsg = "Ошибка склейки: " + msg.message;
      refreshStatus();
      break;
    case "download-error":
      mergeState = null;
      errorMsg = "Ошибка: " + msg.message;
      refreshStatus();
      break;
  }
});

// --- Варианты скачивания ---
function renderChoices(info) {
  const choices = YTDL.buildChoices(info);
  const box = $("#choices");
  box.innerHTML = "";
  for (const c of choices) {
    const btn = document.createElement("button");
    btn.className = "choice" + (c.id === "merge-best" ? " primary" : "");

    const label = document.createElement("span");
    label.textContent = "⬇ " + c.label;

    const note = document.createElement("span");
    note.className = "note";
    note.textContent = c.note;

    btn.append(label, note);
    btn.addEventListener("click", () => startDownload(c));
    box.appendChild(btn);
  }
}

function startDownload(choice) {
  errorMsg = null;
  if (choice.download.merge) {
    mergeState = { text: "Готовлю склейку…", percent: null };
    refreshStatus();
  }
  chrome.runtime.sendMessage({
    type: "download",
    download: choice.download,
    saveAs: $("#saveas").checked,
  });
}

// Достаёт info о видео: проба на странице (плеер + InnerTube с origin
// youtube.com), иначе — запрос из расширения / HTML.
async function loadInfo(tab, url) {
  return YTDL.getVideoInfoSmart(tab, url);
}

// --- Инициализация ---
async function init() {
  const st = await chrome.storage.local.get("saveAs");
  const saveAsBox = $("#saveas");
  saveAsBox.checked = !!st.saveAs;
  saveAsBox.addEventListener("change", () => {
    chrome.storage.local.set({ saveAs: saveAsBox.checked });
  });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab && tab.url;
  if (!url || !/^https:\/\/(www\.|m\.)?youtube\.com\/(watch\?|shorts\/)/.test(url)) {
    showState("state-nowatch");
    return;
  }

  showState("state-loading");
  try {
    const info = await loadInfo(tab, url);
    if (!info) throw new Error("не понял, что это за страница");
    $("#thumb").src = info.thumbnail;
    $("#title").textContent = info.title;
    $("#duration").textContent = info.duration
      ? "Длительность: " + YTDL.formatDuration(info.duration)
      : "";
    renderChoices(info);
    showState("content");
    // Показываем прогресс уже идущих скачиваний (фильтр на нашей стороне:
    // некоторые браузеры не принимают status в query).
    const running = await chrome.downloads.search({});
    for (const item of running) {
      if ((item.state || item.status) === "in_progress") {
        activeDownloads.set(item.id, item.percentComplete || 0);
      }
    }
    if (running.length) refreshStatus();
  } catch (e) {
    $("#error-text").textContent =
      "Не получилось получить видео: " + ((e && e.message) || e);
    showState("state-error");
  }
}

init();
