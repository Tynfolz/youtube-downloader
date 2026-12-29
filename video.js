// Общая логика: получение информации о видео и разбор форматов.
// Используется и попапом (<script src="video.js">), и service worker (importScripts).
(function () {
  "use strict";

  const ext = globalThis.browser || globalThis.chrome;

  const QUALITY_LABELS = {
    tiny: "144p",
    small: "240p",
    medium: "360p",
    large: "480p",
    hd720: "720p",
    hd1080: "1080p",
    hd1440: "1440p",
    hd2160: "2160p",
    hd3072: "3072p",
    hd4320: "4320p",
  };

  // Порядок убывания качества для сортировки списка.
  const QUALITY_ORDER = [
    "hd4320", "hd3072", "hd2160", "hd1440", "hd1080",
    "hd720", "large", "medium", "small", "tiny",
  ];

  function qualityLabel(format) {
    if (format.quality && QUALITY_LABELS[format.quality]) {
      return QUALITY_LABELS[format.quality];
    }
    if (format.height) return format.height + "p";
    return null;
  }

  function normalizeFormat(f) {
    if (!f || !f.url || !f.mimeType) return null;
    const isVideo = f.mimeType.startsWith("video/");
    const isAudio = f.mimeType.startsWith("audio/");
    if (!isVideo && !isAudio) return null;
    return {
      itag: f.itag,
      url: f.url,
      mime: f.mimeType || "",
      isVideo,
      isAudio,
      // Есть ли в этом потоке звук (объединённый формат progressive).
      hasAudio: isVideo && !!f.audioQuality && f.audioQuality !== "AUDIO_QUALITY_NONE",
      container: f.mimeType.includes("webm") ? "webm" : "mp4",
      quality: f.quality || null,
      height: f.height || null,
      label: qualityLabel(f),
      bitrate: f.bitrate || 0,
      contentLength: parseInt(f.contentLength, 10) || null,
    };
  }

  // Достаёт ytInitialPlayerResponse из HTML страницы watch.
  function extractPlayerResponse(html) {
    const marker = "ytInitialPlayerResponse";
    let i = html.indexOf(marker);
    while (i !== -1) {
      const eq = html.indexOf("=", i + marker.length);
      if (eq === -1 || eq - i > marker.length + 3) {
        i = html.indexOf(marker, i + 1);
        continue;
      }
      const start = html.indexOf("{", eq);
      if (start === -1) break;
      const json = matchBraces(html, start);
      if (json) {
        try {
          return JSON.parse(json);
        } catch (e) {
          // битый JSON — пробуем следующее вхождение
        }
      }
      i = html.indexOf(marker, i + 1);
    }
    return null;
  }

  // Сканирует balanced-фигурные скобки с учётом строк и экранирования.
  function matchBraces(html, start) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < html.length; i++) {
      const c = html[i];
      if (esc) { esc = false; continue; }
      if (c === "\\") { if (inStr) esc = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) return html.slice(start, i + 1);
      }
    }
    return null;
  }

  const INNERTUBE_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";

  // Разные клиенты InnerTube: если один отдаёт урезанный список (только 360p),
  // пробуем следующий. Порядок — от самых щедрых к обычному вебу.
  const PLAYER_CLIENTS = [
    {
      name: "ANDROID_VR",
      client: {
        clientName: "ANDROID_VR",
        clientVersion: "1.62.27",
        androidSdkVersion: 32,
        osName: "Android",
        osVersion: "12L",
        deviceMake: "Oculus",
        deviceModel: "Quest 3",
        hl: "ru",
        gl: "RU",
      },
    },
    {
      name: "IOS",
      client: {
        clientName: "IOS",
        clientVersion: "20.10.4",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        osName: "iPhone",
        osVersion: "18.3.2.22D82",
        hl: "ru",
        gl: "RU",
      },
    },
    {
      name: "TVHTML5",
      client: {
        clientName: "TVHTML5",
        clientVersion: "7.20250311.16.00",
        hl: "ru",
        gl: "RU",
      },
    },
    {
      name: "WEB",
      client: {
        clientName: "WEB",
        clientVersion: "2.20250601.00.00",
        hl: "ru",
        gl: "RU",
      },
    },
  ];

  function maxHeight(info) {
    let h = 0;
    for (const f of info.formats) {
      if (f.isVideo && (f.height || 0) > h) h = f.height;
    }
    return h;
  }

  let clientLog = [];
  function getClientLog() {
    return clientLog;
  }

  async function postPlayer(videoId, c, withKey) {
    const url =
      "https://www.youtube.com/youtubei/v1/player" +
      (withKey ? "?key=" + INNERTUBE_KEY : "");
    return fetch(url, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        context: { client: c.client },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      }),
    });
  }

  async function fetchFromClient(videoId, c) {
    try {
      let res = await postPlayer(videoId, c, true);
      if (!res.ok) {
        const s1 = res.status;
        res = await postPlayer(videoId, c, false);
        if (!res.ok) {
          clientLog.push(c.name + ": HTTP " + s1 + "/" + res.status);
          return null;
        }
      }
      const pr = await res.json();
      if (!pr || !pr.streamingData) {
        const ps = pr && pr.playabilityStatus;
        clientLog.push(
          c.name + ": " + ((ps && (ps.status + (ps.reason ? " " + ps.reason : ""))) || "нет streamingData")
        );
        return null;
      }
      const info = infoFromPlayerResponse(pr);
      if (!info) {
        const total =
          ((pr.streamingData.formats || []).length +
            (pr.streamingData.adaptiveFormats || []).length);
        clientLog.push(c.name + ": " + total + " форматов без url");
        return null;
      }
      clientLog.push(c.name + ": " + info.formats.length + " потоков");
      info.source = c.name;
      return info;
    } catch (e) {
      clientLog.push(c.name + ": ошибка " + ((e && e.message) || e));
      return null;
    }
  }

  // Пробуем всех клиентов и возвращаем ответ с самым высоким доступным качеством.
  async function fetchInfoFromClients(videoId) {
    clientLog = [];
    let best = null;
    for (const c of PLAYER_CLIENTS) {
      const info = await fetchFromClient(videoId, c);
      if (!info) continue;
      if (!best || maxHeight(info) > maxHeight(best)) best = info;
      if (maxHeight(best) >= 2160) break;
    }
    return best;
  }

  // Собирает info из ytInitialPlayerResponse (общий код для всех источников).
  function infoFromPlayerResponse(pr) {
    if (!pr || !pr.videoDetails) return null;
    const vd = pr.videoDetails;
    const formats = []
      .concat((pr.streamingData && pr.streamingData.formats) || [])
      .concat((pr.streamingData && pr.streamingData.adaptiveFormats) || [])
      .map(normalizeFormat)
      .filter(Boolean);
    if (!formats.length) return null;

    const thumb =
      (vd.thumbnail && vd.thumbnail.thumbnails && vd.thumbnail.thumbnails.length
        ? vd.thumbnail.thumbnails[vd.thumbnail.thumbnails.length - 1].url
        : "https://i.ytimg.com/vi/" + vd.videoId + "/hqdefault.jpg");

    return {
      videoId: vd.videoId,
      title: vd.title || "video",
      thumbnail: thumb,
      duration: vd.lengthSeconds || null,
      formats,
    };
  }

  function extractVideoId(pageUrl) {
    let u;
    try {
      u = new URL(pageUrl);
    } catch (e) {
      return null;
    }
    if (!/^(www\.|m\.|music\.)?youtube\.com$/.test(u.hostname)) return null;
    if (u.pathname === "/watch") return u.searchParams.get("v") || null;
    if (u.pathname.startsWith("/shorts/")) return u.pathname.split("/")[2] || null;
    return null;
  }

  // Код, который исполняется прямо на странице YouTube (main world).
  // 1) забирает ответ плеера; 2) если качества мало — запрашивает InnerTube
  // от имени разных клиентов с origin youtube.com (из расширения Ютуб даёт 403).
  async function tabProbe(videoId, clients, fallbackKey) {
    const log = [];
    let best = null;
    let bestH = -1;

    function consider(name, pr) {
      const sd = (pr && pr.streamingData) || {};
      const fmts = [].concat(sd.formats || [], sd.adaptiveFormats || []);
      let h = 0;
      let usable = 0;
      for (const f of fmts) {
        // Потоки с signatureCipher (без прямой ссылки) нам не годятся.
        if (!f.url) continue;
        usable++;
        if (String(f.mimeType || "").startsWith("video/") && (f.height || 0) > h) {
          h = f.height || 0;
        }
      }
      log.push(
        name + ": " + fmts.length + " пот., " + usable + " с url" + (h ? ", до " + h + "p" : "")
      );
      if (usable && h > bestH) {
        bestH = h;
        best = pr;
      }
    }

    // Возвращаем строкой: так результат точно переносится между мирами
    // в Chrome и Firefox (structured clone / JSON).
    function pack() {
      let bestJson = null;
      if (best) {
        try {
          bestJson = JSON.stringify(best);
        } catch (e) {
          log.push("ответ плеера: " + ((e && e.message) || e));
        }
      }
      return { bestJson, log };
    }

    try {
      const mp = document.getElementById("movie_player");
      const pr =
        mp && typeof mp.getPlayerResponse === "function" ? mp.getPlayerResponse() : null;
      if (pr) consider("плеер", pr);
    } catch (e) {
      log.push("плеер: " + ((e && e.message) || e));
    }

    if (bestH >= 2160) return pack();

    const cfg = (window.ytcfg && window.ytcfg.data_) || {};
    const key = cfg.INNERTUBE_API_KEY || fallbackKey;
    const baseClient = (cfg.INNERTUBE_CONTEXT && cfg.INNERTUBE_CONTEXT.client) || {};
    const visitorData = baseClient.visitorData || cfg.VISITOR_DATA || "";

    for (const c of clients) {
      if (!videoId) break;
      try {
        let client;
        if (c.name === "WEB" && baseClient.clientName) {
          client = Object.assign({}, baseClient, { hl: "ru", gl: "RU" });
        } else {
          client = Object.assign({}, c.client);
          if (visitorData) client.visitorData = visitorData;
        }
        const r = await fetch(
          "/youtubei/v1/player?key=" + encodeURIComponent(key) + "&prettyPrint=false",
          {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              context: { client: client },
              videoId: videoId,
              contentCheckOk: true,
              racyCheckOk: true,
            }),
          }
        );
        if (!r.ok) {
          log.push(c.name + ": HTTP " + r.status);
          continue;
        }
        const j = await r.json();
        if (!j || !j.streamingData) {
          const ps = j && j.playabilityStatus;
          log.push(
            c.name +
              ": " +
              ((ps && (ps.status + (ps.reason ? " " + ps.reason : ""))) || "нет streamingData")
          );
          continue;
        }
        consider(c.name, j);
        if (bestH >= 2160) break;
      } catch (e) {
        log.push(c.name + ": " + ((e && e.message) || e));
      }
    }
    return pack();
  }

  // Полный сбор info о видео с вкладки: проба на странице → иначе обычный fetch.
  async function getVideoInfoSmart(tab, url) {
    const videoId = extractVideoId(url);
    let log = [];
    let pageInfo = null;
    if (tab && tab.id != null && videoId) {
      try {
        const [res] = await ext.scripting.executeScript({
          target: { tabId: tab.id },
          world: "MAIN",
          args: [videoId, PLAYER_CLIENTS, INNERTUBE_KEY],
          func: tabProbe,
        });
        if (res && res.error) {
          log.push("вкладка: " + ((res.error && res.error.message) || res.error));
        }
        const out = res && res.result;
        if (out) {
          log = log.concat(out.log || []);
          if (out.bestJson) {
            try {
              pageInfo = infoFromPlayerResponse(JSON.parse(out.bestJson));
              if (pageInfo) pageInfo.source = "страница";
            } catch (e) {
              log.push("разбор ответа: " + ((e && e.message) || e));
            }
          }
        }
      } catch (e) {
        log.push("вкладка: " + ((e && e.message) || e));
      }
    }
    if (pageInfo && maxHeight(pageInfo) >= 1080) {
      pageInfo.debug = log.join(" | ");
      return pageInfo;
    }
    let fetched = null;
    try {
      fetched = await getVideoInfo(url);
    } catch (e) {
      if (!pageInfo) throw e;
    }
    let best = pageInfo;
    if (fetched && (!best || maxHeight(fetched) > maxHeight(best))) best = fetched;
    if (!best) throw new Error("Не удалось получить данные видео");
    best.debug = log.concat(getClientLog()).join(" | ");
    return best;
  }

  // Главная функция: по URL страницы watch возвращает info о видео.
  async function getVideoInfo(pageUrl) {
    const videoId = extractVideoId(pageUrl);
    if (!videoId) return null;

    const info = await fetchInfoFromClients(videoId);
    if (info) return info;

    // Запасной вариант — HTML watch-страницы.
    const res = await fetch(
      "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId) + "&hl=ru",
      { credentials: "include" }
    );
    if (!res.ok) throw new Error("YouTube ответил " + res.status);
    const html = await res.text();
    const pr = extractPlayerResponse(html);
    const htmlInfo = pr ? infoFromPlayerResponse(pr) : null;
    if (htmlInfo) {
      htmlInfo.source = "html";
      return htmlInfo;
    }
    throw new Error(
      pr
        ? "Форматы не найдены (возможно, видео с DRM)"
        : "Не удалось найти данные видео на странице"
    );
  }

  // Строит список вариантов для UI:
  //  - "Лучшее качество" (видео + звук, склейка)
  //  - каждое доступное качество
  //  - "Только звук"
  function buildChoices(info) {
    const choices = [];
    const videoFormats = info.formats.filter((f) => f.isVideo);
    const audioFormats = info.formats.filter((f) => f.isAudio);

    // Группируем видеоформаты по метке качества, preferring mp4.
    const byLabel = new Map();
    for (const f of videoFormats) {
      if (!f.label) continue;
      const cur = byLabel.get(f.label);
      if (!cur || (f.container === "mp4" && cur.container !== "mp4")) {
        byLabel.set(f.label, f);
      }
    }

    // Сортируем метки по убыванию качества.
    const labels = [...byLabel.keys()].sort((a, b) => {
      const ia = QUALITY_ORDER.indexOf(qualityKey(a));
      const ib = QUALITY_ORDER.indexOf(qualityKey(b));
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    for (const label of labels) {
      const v = byLabel.get(label);
      if (v.hasAudio) {
        // Есть объединённый формат — качаем одним файлом без склейки.
        choices.push({
          id: "direct-" + v.itag,
          label: label,
          note: "готовый файл (" + v.container + ")",
          download: {
            url: v.url,
            filename: filenameFor(info, label, v.container),
            mime: v.mime,
            size: v.contentLength,
          },
        });
      } else {
        // Только видео — нужен звук, склеиваем через ffmpeg.
        const a = pickAudio(audioFormats, v);
        if (a) {
          choices.push({
            id: "merge-" + v.itag,
            label: label,
            note: "видео + звук",
            download: {
              merge: true,
              videoUrl: v.url,
              audioUrl: a.url,
              container: v.container,
              filename: filenameFor(info, label, v.container),
              videoSize: v.contentLength,
              audioSize: a.contentLength,
            },
          });
        } else {
          choices.push({
            id: "video-" + v.itag,
            label: label,
            note: "без звука",
            download: {
              url: v.url,
              filename: filenameFor(info, label, v.container),
              mime: v.mime,
              size: v.contentLength,
            },
          });
        }
      }
    }

    // Лучшее качество: всегда склейка лучшего видео + лучшего звука.
    const bestVideo =
      videoFormats.slice().sort((a, b) => (b.height || 0) - (a.height || 0))[0] || null;
    if (bestVideo) {
      const a = pickAudio(audioFormats, bestVideo);
      const label = bestVideo.label || "";
      if (a) {
        choices.unshift({
          id: "merge-best",
          label: "Лучшее качество",
          note: label ? label + ", видео + звук, один файл" : "видео + звук, один файл",
          download: {
            merge: true,
            videoUrl: bestVideo.url,
            audioUrl: a.url,
            container: bestVideo.container,
            filename: filenameFor(info, label || "", bestVideo.container),
            videoSize: bestVideo.contentLength,
            audioSize: a.contentLength,
          },
        });
      } else {
        choices.unshift({
          id: "best",
          label: "Лучшее качество",
          note: label || "только видео",
          download: {
            url: bestVideo.url,
            filename: filenameFor(info, label, bestVideo.container),
            mime: bestVideo.mime,
            size: bestVideo.contentLength,
          },
        });
      }
    }

    // Только звук: preferring m4a (шире совместимость), затем по битрейту.
    const bestAudio =
      audioFormats
        .slice()
        .sort((a, b) => {
          const mp4 = (f) => (f.container === "mp4" ? 1 : 0);
          return mp4(b) - mp4(a) || (b.bitrate || 0) - (a.bitrate || 0);
        })[0] || null;
    if (bestAudio) {
      const audioExt = bestAudio.container === "mp4" ? "m4a" : "webm";
      choices.push({
        id: "audio",
        label: "Только звук",
        note: audioExt === "m4a" ? "m4a" : "opus",
        download: {
          url: bestAudio.url,
          filename: sanitizeFilename(info.title) + " [audio]." + audioExt,
          mime: bestAudio.mime,
          size: bestAudio.contentLength,
        },
      });
    }

    return choices;
  }

  // Подбирает аудиодорожку, совместимую с контейнером видео (mp4→m4a, webm→opus).
  function pickAudio(audioFormats, videoFormat) {
    if (!audioFormats.length) return null;
    const wantMp4 = videoFormat.container === "mp4";
    const sorted = audioFormats.slice().sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    const match = sorted.find((f) =>
      wantMp4 ? f.container === "mp4" : f.container === "webm"
    );
    return match || sorted[0] || null;
  }

  function qualityKey(label) {
    const h = parseInt(label, 10);
    if (isNaN(h)) return null;
    // обратная карта: высота -> ключ quality
    for (const [key, lab] of Object.entries(QUALITY_LABELS)) {
      if (lab === label) return key;
    }
    return null;
  }

  function filenameFor(info, suffix, container) {
    let name = sanitizeFilename(info.title);
    if (suffix) name += " [" + suffix + "]";
    return name + "." + (container || "mp4");
  }

  function sanitizeFilename(title) {
    return title
      .replace(/[\\/:*?"<>|]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 90) || "video";
  }

  function formatDuration(seconds) {
    const s = parseInt(seconds, 10);
    if (isNaN(s)) return "";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h ? h + ":" + pad(m) + ":" + pad(sec) : m + ":" + pad(sec);
  }

  globalThis.YTDL = {
    getVideoInfo,
    getVideoInfoSmart,
    infoFromPlayerResponse,
    maxHeight,
    getClientLog,
    buildChoices,
    sanitizeFilename,
    formatDuration,
  };
})();
