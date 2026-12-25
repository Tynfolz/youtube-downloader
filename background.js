// Service worker: контекстное меню + запуск скачиваний и склейки.
importScripts("video.js");

// googlevideo отдаёт потоки только запросам «со страницы YouTube»:
// подменяем Origin/Referer у запросов к googlevideo, чтобы fetch из
// расширения (вкладка склейки) не получал 403.
async function setupGooglevideoRules() {
  const base = {
    id: 1001,
    priority: 1,
    condition: {
      urlFilter: "||googlevideo.com/",
      resourceTypes: ["xmlhttprequest", "media", "other"],
    },
  };
  const both = [
    { header: "Origin", operation: "set", value: "https://www.youtube.com" },
    { header: "Referer", operation: "set", value: "https://www.youtube.com/" },
  ];
  for (const headers of [both, [{ header: "Referer", operation: "set", value: "https://www.youtube.com/" }]]) {
    try {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [1001],
        addRules: [{ ...base, action: { type: "modifyHeaders", requestHeaders: headers } }],
      });
      return;
    } catch (e) {
      // какие-то заголовки менять нельзя — пробуем следующий набор
    }
  }
}
setupGooglevideoRules();

// Запускает скачивание выбранного варианта.
async function startDownload(download, saveAs) {
  if (download.merge) {
    // Склейка идёт на отдельной вкладке расширения: offscreen API есть
    // не во всех Chromium-браузерах, а обычная страница работает везде.
    await chrome.storage.local.set({
      mergeJob: {
        videoUrl: download.videoUrl,
        audioUrl: download.audioUrl,
        container: download.container,
        filename: download.filename,
        saveAs: !!saveAs,
        ts: Date.now(),
      },
    });
    await chrome.tabs.create({
      url: chrome.runtime.getURL("merge.html"),
      active: true,
    });
  } else {
    await chrome.downloads.download({
      url: download.url,
      filename: download.filename,
      saveAs: !!saveAs,
    });
  }
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== "download") return;
  startDownload(msg.download, msg.saveAs).catch((e) => {
    chrome.runtime
      .sendMessage({
        type: "download-error",
        message: (e && e.message) || String(e),
      })
      .catch(() => {});
  });
});

// Контекстное меню: правый клик по странице видео.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "yt-download",
      title: "Скачать видео с YouTube",
      contexts: ["page"],
      documentUrlPatterns: [
        "*://*.youtube.com/watch*",
        "*://*.youtube.com/shorts/*",
      ],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "yt-download" || !tab || !tab.url) return;
  try {
    const st = await chrome.storage.local.get("saveAs");
    const videoInfo = await YTDL.getVideoInfoSmart(tab, tab.url);
    if (!videoInfo) throw new Error("не понял, что это за страница");
    const choices = YTDL.buildChoices(videoInfo);
    if (!choices.length) throw new Error("Ничего не найдено для скачивания");
    await startDownload(choices[0].download, !!st.saveAs);
  } catch (e) {
    chrome.runtime
      .sendMessage({
        type: "download-error",
        message: (e && e.message) || String(e),
      })
      .catch(() => {});
  }
});
