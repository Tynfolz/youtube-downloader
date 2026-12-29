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

  // Разные клиенты InnerTube (конфигурация — как в yt-dlp).
  // trusted: клиенты без JS-плеера и PO-токена — их ссылки на googlevideo
  // работают сразу (ios_producer, visionos). У остальных (tv_samsung, web и т. д.)
  // в ссылках есть параметр n, который надо расшифровывать JS-плеером, и/или
  // требуется PO-токен: без этого googlevideo отвечает 403, поэтому они только
  // запасные. noCookies: yt-dlp не отправляет cookies клиентам без SUPPORTS_COOKIES.
  const PLAYER_CLIENTS = [
    {
      name: "IOS_PRODUCER",
      clientId: 92,
      trusted: true,
      noCookies: true,
      client: {
        clientName: "IOS_PRODUCER",
        clientVersion: "0.147.945",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        userAgent:
          "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
        osName: "iPhone",
        osVersion: "18.3.2.22D82",
        hl: "ru",
        gl: "RU",
      },
    },
    {
      name: "VISIONOS",
      clientId: 101,
      trusted: true,
      noCookies: true,
      client: {
        clientName: "VISIONOS",
        clientVersion: "1.02",
        deviceMake: "Apple",
        deviceModel: "RealityDevice17,1",
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
        osName: "visionOS",
        osVersion: "26.5.23O471",
        hl: "ru",
        gl: "RU",
      },
    },
    {
      name: "TVHTML5_SAMSUNG",
      clientId: 7,
      client: {
        clientName: "TVHTML5",
        clientVersion: "5.20260707",
        deviceMake: "Samsung",
        deviceModel: "UKS9800",
        userAgent:
          "Mozilla/5.0 (SMART-TV; Linux; Tizen 2.4.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/2.4.0 TV Safari/538.1",
        osName: "Tizen",
        osVersion: "2.4.0",
        hl: "ru",
        gl: "RU",
      },
    },
    {
      name: "ANDROID_VR",
      clientId: 28,
      noCookies: true,
      client: {
        clientName: "ANDROID_VR",
        clientVersion: "1.65.10",
        androidSdkVersion: 32,
        osName: "Android",
        osVersion: "12L",
        deviceMake: "Oculus",
        deviceModel: "Quest 3",
        userAgent:
          "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
        hl: "ru",
        gl: "RU",
      },
    },
    {
      name: "IOS",
      clientId: 5,
      noCookies: true,
      client: {
        clientName: "IOS",
        clientVersion: "21.26.4",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        userAgent: "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
        osName: "iPhone",
        osVersion: "18.3.2.22D82",
        hl: "ru",
        gl: "RU",
      },
    },
    {
      name: "TVHTML5",
      clientId: 7,
      client: {
        clientName: "TVHTML5",
        clientVersion: "7.20260707.07.00",
        userAgent:
          "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/25.lts.30.1034943-gold (unlike Gecko), Unknown_TV_Unknown_0/Unknown (Unknown, Unknown)",
        hl: "ru",
        gl: "RU",
      },
    },
    {
      name: "WEB",
      clientId: 1,
      client: {
        clientName: "WEB",
        clientVersion: "2.20260708.00.00",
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

  // Заголовки, как у yt-dlp: без X-YouTube-Client-Name/Version и
  // X-Goog-Visitor-Id InnerTube может не принять не-WEB клиента.
  function apiHeaders(c, client, visitorData) {
    const h = { "Content-Type": "application/json" };
    if (c && c.clientId) h["X-YouTube-Client-Name"] = String(c.clientId);
    const ver = client && client.clientVersion;
    if (ver) h["X-YouTube-Client-Version"] = String(ver);
    if (visitorData) h["X-Goog-Visitor-Id"] = visitorData;
    return h;
  }

  async function postPlayer(videoId, c, withKey) {
    const url =
      "https://www.youtube.com/youtubei/v1/player" +
      (withKey ? "?key=" + INNERTUBE_KEY : "");
    return fetch(url, {
      method: "POST",
      credentials: c.noCookies ? "omit" : "include",
      headers: apiHeaders(c, c.client, ""),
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

  // Пробуем всех клиентов: предпочитаем trusted-клиентов (ios_producer,
  // visionos — ссылки работают без JS-плеера и PO-токена), из них — с самым
  // высоким качеством; иначе — самый высокий из остальных.
  async function fetchInfoFromClients(videoId) {
    clientLog = [];
    let best = null;
    let bestTrusted = false;
    for (const c of PLAYER_CLIENTS) {
      const info = await fetchFromClient(videoId, c);
      if (!info) continue;
      const t = !!c.trusted;
      if (
        !best ||
        (t && !bestTrusted) ||
        (t === bestTrusted && maxHeight(info) > maxHeight(best))
      ) {
        best = info;
        bestTrusted = t;
      }
      if (bestTrusted && maxHeight(best) >= 2160) break;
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
    const byName = {}; // имя источника -> { name, pr, h, usable, trusted }
    const candidates = [];
    const TRUSTED = { IOS_PRODUCER: 2, VISIONOS: 1 };

    function consider(name, pr, via, trusted) {
      const sd = (pr && pr.streamingData) || {};
      const fmts = [].concat(sd.formats || [], sd.adaptiveFormats || []);
      let h = 0;
      let usable = 0;
      const usableFormats = [];
      for (const f of fmts) {
        // Потоки с signatureCipher (без прямой ссылки) нам не годятся.
        if (!f.url) continue;
        usable++;
        usableFormats.push({
          itag: f.itag,
          url: f.url,
          mimeType: f.mimeType,
          quality: f.quality,
          height: f.height,
          bitrate: f.bitrate,
          audioQuality: f.audioQuality,
          contentLength: f.contentLength,
        });
        if (String(f.mimeType || "").startsWith("video/") && (f.height || 0) > h) {
          h = f.height || 0;
        }
      }
      log.push(
        name +
          (via ? " (" + via + ")" : "") +
          ": " +
          fmts.length +
          " пот., " +
          usable +
          " с url" +
          (h ? ", до " + h + "p" : "")
      );
      if (usableFormats.length) {
        candidates.push({ name, formats: usableFormats });
        byName[name] = { name, pr, h, usable, trusted: !!trusted };
      }
    }

    // Запросы самого плеера (Resource Timing): в них есть pot и расшифрованный
    // n. Плеер сейчас качает через SABR (sabr=1) — такие ссылки для скачивания
    // не годятся, но их pot (и n для того же itag) можно подставить в обычные
    // ссылки соответствующих клиентов. Свои запросы расширения
    // (window.__ytdlOwnUrls) пропускаем — они заведомо не сработали.
    function collectPlayed() {
      const info = {
        count: 0,
        sabr: 0,
        withPot: 0,
        withN: 0,
        played: [],
        potByClient: {},
        nByClient: {},
        nByItag: {},
        error: "",
      };
      try {
        const own = window.__ytdlOwnUrls;
        for (const e of performance.getEntriesByType("resource")) {
          const u = e.name || "";
          if (!/^https:\/\/[^/]*googlevideo\.com\/videoplayback/.test(u)) continue;
          if (own && typeof own.has === "function" && own.has(u)) continue;
          let url;
          try {
            url = new URL(u);
          } catch (err) {
            continue;
          }
          const sp = url.searchParams;
          const isSabr = /[?&]sabr=1(?:&|$)/.test(u);
          const c = sp.get("c") || "";
          const pot = sp.get("pot") || "";
          const n = sp.get("n") || "";
          const itag = parseInt(sp.get("itag"), 10) || 0;
          info.count++;
          if (isSabr) info.sabr++;
          if (pot) info.withPot++;
          if (n) info.withN++;
          if (c && pot) info.potByClient[c] = pot;
          if (c && n) {
            info.nByClient[c] = n;
            if (itag) info.nByItag[c + "#" + itag] = n;
          }
          if (!isSabr && itag && !info.played.some((p) => p.url === u)) {
            info.played.push({ itag, url: u });
          }
        }
      } catch (e) {
        info.error = (e && e.message) || String(e);
      }
      return info;
    }

    // Подставляет в ссылку pot (и при возможности расшифрованный n) из
    // запросов плеера того же клиента. pot не привязан к формату, а n — к
    // ссылке формата, поэтому чужой n берём только в экспериментальном
    // варианте (withForeignN).
    function fixUrl(u, info, withForeignN) {
      if (!u || !info) return u;
      try {
        const x = new URL(u);
        const sp = x.searchParams;
        const c = sp.get("c") || "";
        if (!c) return u;
        const pot = info.potByClient[c];
        const itag = parseInt(sp.get("itag"), 10) || 0;
        let n = info.nByItag[c + "#" + itag] || "";
        if (!n && withForeignN) n = info.nByClient[c] || "";
        let changed = false;
        if (pot && !sp.get("pot")) {
          sp.set("pot", pot);
          changed = true;
        }
        if (n && sp.get("n") && sp.get("n") !== n) {
          sp.set("n", n);
          changed = true;
        }
        return changed ? x.toString() : u;
      } catch (e) {
        return u;
      }
    }

    function fixResponse(pr, info, withForeignN) {
      try {
        const copy = JSON.parse(JSON.stringify(pr));
        const sd = (copy && copy.streamingData) || {};
        for (const f of [].concat(sd.formats || [], sd.adaptiveFormats || [])) {
          if (f && f.url) f.url = fixUrl(f.url, info, withForeignN);
        }
        return copy;
      } catch (e) {
        return pr;
      }
    }

    // Возвращаем строкой: так результат точно переносится между мирами
    // в Chrome и Firefox (structured clone / JSON).
    function pack() {
      let best = null;
      let bestName = null;
      // Основной источник — клиент без JS-плеера и PO-токена (ios_producer,
      // visionos): его ссылки на googlevideo работают сразу, без расшифровки n.
      // Ссылки WEB-плеера и tv_samsung без неё обычно отдают 403.
      const trusted = Object.values(byName).filter((x) => x.trusted && x.usable > 0);
      if (trusted.length) {
        trusted.sort(
          (a, b) => b.h - a.h || (TRUSTED[b.name] || 0) - (TRUSTED[a.name] || 0)
        );
        best = trusted[0].pr;
        bestName = trusted[0].name;
      } else {
        // Иначе — как раньше: максимальная высота, при равенстве — ответ плеера.
        let bestH = -1;
        for (const x of Object.values(byName)) {
          if (!x.usable) continue;
          if (x.h > bestH) {
            bestH = x.h;
            best = x.pr;
            bestName = x.name;
          }
        }
      }
      const playedInfo = collectPlayed();
      if (playedInfo.error) {
        log.push("потоки плеера: " + playedInfo.error);
      } else if (playedInfo.count) {
        log.push(
          "потоки плеера: " +
            playedInfo.count +
            " (sabr " +
            playedInfo.sabr +
            ", с pot " +
            playedInfo.withPot +
            (playedInfo.withN ? ", с n " + playedInfo.withN : "") +
            ")"
        );
        const pots = Object.keys(playedInfo.potByClient);
        if (pots.length) log.push("потоки плеера: pot для " + pots.join(", "));
      }
      let bestJson = null;
      let altJson = null;
      if (best) {
        try {
          bestJson = JSON.stringify(fixResponse(best, playedInfo, false));
        } catch (e) {
          log.push("ответ плеера: " + ((e && e.message) || e));
        }
      }
      const candidatesOut = [];
      const extraOut = [];
      try {
        for (const cand of candidates) {
          const fixedFormats = (cand.formats || []).map((f) =>
            Object.assign({}, f, { url: fixUrl(f.url, playedInfo, false) })
          );
          candidatesOut.push({ name: cand.name, formats: fixedFormats });
          // Запасной экспериментальный вариант: тот же поток, но с n от
          // запроса плеера (на случай, если n всё же общий для клиента).
          const extraFormats = [];
          for (const f of cand.formats || []) {
            const u2 = fixUrl(f.url, playedInfo, true);
            if (u2 !== fixUrl(f.url, playedInfo, false)) {
              extraFormats.push(Object.assign({}, f, { url: u2 }));
            }
          }
          if (extraFormats.length) {
            extraOut.push({ name: cand.name + " (n плеера)", formats: extraFormats });
          }
        }
      } catch (e) {
        log.push("альтернативы: " + ((e && e.message) || e));
      }
      for (const ex of extraOut) candidatesOut.push(ex);
      try {
        altJson = JSON.stringify({
          bestName,
          candidates: candidatesOut,
          played: playedInfo.played,
        });
      } catch (e) {
        log.push("альтернативы: " + ((e && e.message) || e));
      }
      return { bestJson, bestName, altJson, log };
    }

    try {
      const mp = document.getElementById("movie_player");
      const pr =
        mp && typeof mp.getPlayerResponse === "function" ? mp.getPlayerResponse() : null;
      if (pr) consider("плеер", pr, "", false);
    } catch (e) {
      log.push("плеер: " + ((e && e.message) || e));
    }

    const cfg = (window.ytcfg && window.ytcfg.data_) || {};
    const key = cfg.INNERTUBE_API_KEY || fallbackKey;
    const baseClient = (cfg.INNERTUBE_CONTEXT && cfg.INNERTUBE_CONTEXT.client) || {};
    const visitorData = baseClient.visitorData || cfg.VISITOR_DATA || "";

    async function askPlayer(videoId2, c, client, cred) {
      const headers = { "Content-Type": "application/json" };
      if (c.clientId) headers["X-YouTube-Client-Name"] = String(c.clientId);
      if (client.clientVersion) {
        headers["X-YouTube-Client-Version"] = String(client.clientVersion);
      }
      if (visitorData) headers["X-Goog-Visitor-Id"] = visitorData;
      const r = await fetch(
        "/youtubei/v1/player?key=" + encodeURIComponent(key) + "&prettyPrint=false",
        {
          method: "POST",
          credentials: cred,
          headers: headers,
          body: JSON.stringify({
            context: { client: client },
            videoId: videoId2,
            contentCheckOk: true,
            racyCheckOk: true,
          }),
        }
      );
      if (!r.ok) return { err: "HTTP " + r.status };
      const j = await r.json();
      if (!j || !j.streamingData) {
        const ps = j && j.playabilityStatus;
        return {
          err:
            (ps && (ps.status + (ps.reason ? " " + ps.reason : ""))) ||
            "нет streamingData",
        };
      }
      return { j };
    }

    // Запрашиваем всех клиентов (параллельно), чтобы собрать запасные ссылки
    // на каждый поток: если ссылка одного клиента отдаёт 403, сработает другой.
    if (videoId) {
      const results = await Promise.all(
        clients.map(async (c) => {
          try {
            let client;
            if (c.name === "WEB" && baseClient.clientName) {
              client = Object.assign({}, baseClient, { hl: "ru", gl: "RU" });
            } else {
              client = Object.assign({}, c.client);
              if (visitorData) client.visitorData = visitorData;
            }
            const firstCred = c.noCookies ? "omit" : "include";
            let res = await askPlayer(videoId, c, client, firstCred);
            let via = "";
            // Без cookies клиенты visionos/ios_producer иногда упираются в
            // «подтвердите, что вы не робот» (особенно с VPN) — пробуем с ними.
            if (res.err && c.noCookies) {
              const second = await askPlayer(videoId, c, client, "include");
              if (!second.err) {
                res = second;
                via = "с cookies";
              } else if (second.err !== res.err) {
                res = { err: res.err + "; с cookies: " + second.err };
              }
            }
            if (res.err) return { name: c.name, err: res.err };
            return { name: c.name, j: res.j, via, trusted: !!c.trusted };
          } catch (e) {
            return { name: c.name, err: (e && e.message) || String(e) };
          }
        })
      );
      for (const r of results) {
        if (r.err) {
          log.push(r.name + ": " + r.err);
          continue;
        }
        consider(r.name, r.j, r.via, r.trusted);
      }
    }
    return pack();
  }

  // Полный сбор info о видео с вкладки: проба на странице → иначе обычный fetch.
  async function getVideoInfoSmart(tab, url) {
    const videoId = extractVideoId(url);
    let log = [];
    let pageInfo = null;
    const altFormats = [];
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
          const bestName = out.bestName || null;
          if (out.bestJson) {
            try {
              pageInfo = infoFromPlayerResponse(JSON.parse(out.bestJson));
              if (pageInfo) pageInfo.source = bestName || "страница";
            } catch (e) {
              log.push("разбор ответа: " + ((e && e.message) || e));
            }
          }
          // Запасные ссылки на те же потоки (по itag) из других ответов:
          // если основная ссылка отдаёт 403, вкладка загрузки попробует их.
          if (out.altJson) {
            try {
              const seen = new Set(
                (pageInfo ? pageInfo.formats : []).map((f) => f.url)
              );
              const parsedAlts = JSON.parse(out.altJson);
              // Сначала — ссылки, которые уже запрашивал сам плеер страницы
              // (в них может быть pot и прочие актуальные параметры).
              const AUDIO_ITAGS = new Set([
                139, 140, 141, 249, 250, 251, 256, 258, 325, 328, 338,
              ]);
              for (const p of parsedAlts.played || []) {
                if (!p || !p.url || seen.has(p.url)) continue;
                seen.add(p.url);
                const isAudio = AUDIO_ITAGS.has(p.itag);
                altFormats.push({
                  itag: p.itag,
                  url: p.url,
                  isAudio,
                  isVideo: !isAudio,
                  source: "плеер-поток",
                });
              }
              for (const cand of parsedAlts.candidates || []) {
                if (cand.name === bestName) continue;
                const altInfo = infoFromPlayerResponse({
                  videoDetails: { videoId, title: "alt", lengthSeconds: null },
                  streamingData: { formats: cand.formats || [] },
                });
                if (!altInfo) continue;
                for (const f of altInfo.formats) {
                  if (!f.url || seen.has(f.url)) continue;
                  seen.add(f.url);
                  f.source = cand.name;
                  altFormats.push(f);
                }
              }
            } catch (e) {
              log.push("альтернативы: " + ((e && e.message) || e));
            }
          }
        }
      } catch (e) {
        log.push("вкладка: " + ((e && e.message) || e));
      }
    }
    const TRUSTED_SOURCES = ["IOS_PRODUCER", "VISIONOS"];
    const LOGIN_RE = /LOGIN_REQUIRED|Sign in to confirm|Войдите в аккаунт|подтвердить, что вы не бот/i;
    // Если проба со страницы что-то вернула, запрос из расширения не нужен:
    // все клиенты уже опрошены в контексте вкладки, а из расширения YouTube
    // отвечает 403 (нет Origin youtube.com).
    if (pageInfo) {
      pageInfo.altFormats = altFormats;
      pageInfo.trusted = TRUSTED_SOURCES.indexOf(pageInfo.source) !== -1;
      pageInfo.debug = log.join(" | ");
      pageInfo.needLogin = !pageInfo.trusted && log.some((l) => LOGIN_RE.test(l));
      return pageInfo;
    }
    const fetched = await getVideoInfo(url);
    if (!fetched) throw new Error("Не удалось получить данные видео");
    fetched.altFormats = altFormats;
    fetched.debug = log.concat(getClientLog()).join(" | ");
    fetched.needLogin = LOGIN_RE.test(fetched.debug);
    return fetched;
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
  function altsFor(format, altFormats, kind) {
    const out = [];
    if (!format || !Array.isArray(altFormats)) return out;
    for (const a of altFormats) {
      if (!a || !a.url || a.itag !== format.itag) continue;
      if (kind === "video" ? !a.isVideo : !a.isAudio) continue;
      if (a.url === format.url) continue;
      if (out.some((x) => x.url === a.url)) continue;
      out.push({ url: a.url, source: a.source || "" });
    }
    return out;
  }

  function buildChoices(info) {
    const choices = [];
    const videoFormats = info.formats.filter((f) => f.isVideo);
    const audioFormats = info.formats.filter((f) => f.isAudio);
    const source = info.source || "";
    const altFormats = info.altFormats || [];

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
            source,
            alts: altsFor(v, altFormats, "video"),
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
              source,
              videoAlts: altsFor(v, altFormats, "video"),
              audioAlts: altsFor(a, altFormats, "audio"),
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
              source,
              alts: altsFor(v, altFormats, "video"),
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
            source,
            videoAlts: altsFor(bestVideo, altFormats, "video"),
            audioAlts: altsFor(a, altFormats, "audio"),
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
            source,
            alts: altsFor(bestVideo, altFormats, "video"),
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
          source,
          alts: altsFor(bestAudio, altFormats, "audio"),
        },
      });
    }

    const probe = info.debug || "";
    const needLogin = !!info.needLogin;
    if (probe || needLogin) {
      for (const c of choices) {
        if (probe) c.download.probe = probe;
        if (needLogin) c.download.needLogin = true;
      }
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
    // для тестов:
    tabProbe,
    PLAYER_CLIENTS,
  };
})();
