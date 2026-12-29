// Фон: в Chrome — service worker, в Firefox/Zen — event page.
// Контекстное меню + запуск загрузок через вкладку загрузки.
if (typeof importScripts === "function") importScripts("video.js");
const ext = globalThis.browser || globalThis.chrome;

// Запускает скачивание выбранного варианта через вкладку загрузки:
// так работают и склейка, и прямые форматы (googlevideo отдаёт потоки
// только в контексте страницы YouTube и с заголовком Range).
async function startDownload(download, saveAs, tabId) {
  const base = {
    filename: download.filename,
    saveAs: !!saveAs,
    tabId: tabId != null ? tabId : null,
    source: download.source || "",
    probe: download.probe || "",
    needLogin: !!download.needLogin,
  };
  const job = download.merge
    ? {
        ...base,
        merge: true,
        videoUrl: download.videoUrl,
        audioUrl: download.audioUrl,
        container: download.container,
        videoSize: download.videoSize || null,
        audioSize: download.audioSize || null,
        videoAlts: download.videoAlts || [],
        audioAlts: download.audioAlts || [],
      }
    : {
        ...base,
        direct: true,
        url: download.url,
        mime: download.mime || "",
        size: download.size || null,
        alts: download.alts || [],
      };

  // У каждой задачи свой ключ, чтобы две вкладки загрузки не перезаписали друг друга.
  const jobId = "j" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  await ext.storage.local.set({ ["mergeJob_" + jobId]: job });
  await ext.tabs.create({
    url: ext.runtime.getURL("merge.html") + "?id=" + encodeURIComponent(jobId),
    active: true,
  });
}

function reportError(e) {
  ext.runtime
    .sendMessage({
      type: "download-error",
      message: (e && e.message) || String(e),
    })
    .catch(() => {});
}

ext.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== "download") return;
  startDownload(msg.download, msg.saveAs, msg.tabId).catch(reportError);
});

// Контекстное меню: правый клик по странице видео.
ext.runtime.onInstalled.addListener(async () => {
  try {
    await ext.contextMenus.removeAll();
  } catch (e) {
    // меню ещё не создавалось
  }
  try {
    ext.contextMenus.create({
      id: "yt-download",
      title: "Скачать видео с YouTube",
      contexts: ["page"],
      documentUrlPatterns: [
        "*://*.youtube.com/watch*",
        "*://*.youtube.com/shorts/*",
      ],
    });
  } catch (e) {
    // пункт уже есть
  }
});

ext.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "yt-download" || !tab || !tab.url) return;
  try {
    const st = await ext.storage.local.get("saveAs");
    const videoInfo = await YTDL.getVideoInfoSmart(tab, tab.url);
    if (!videoInfo) throw new Error("не понял, что это за страница");
    const choices = YTDL.buildChoices(videoInfo);
    if (!choices.length) throw new Error("Ничего не найдено для скачивания");
    await startDownload(choices[0].download, !!st.saveAs, tab.id);
  } catch (e) {
    reportError(e);
  }
});
