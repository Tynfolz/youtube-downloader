// Тест пути Firefox/Zen: video.js должен работать через browser.*,
// принимать ответ пробы страницы в виде JSON-строки (bestJson) и собирать
// запасные ссылки на потоки (altJson: другие клиенты, запросы плеера).
// Запускать: node test-smart.js
"use strict";

const assert = require("assert");

const calls = [];

// Сеть в тесте не нужна: запасной путь getVideoInfo (обычный fetch) сразу падает.
globalThis.fetch = async () => {
  throw new Error("сеть отключена в тесте");
};

function v360(url) {
  return {
    itag: 18,
    url,
    mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
    quality: "medium",
    height: 360,
    audioQuality: "AUDIO_QUALITY_MEDIUM",
    bitrate: 500000,
    contentLength: 12345,
  };
}
function a140(url) {
  return {
    itag: 140,
    url,
    mimeType: 'audio/mp4; codecs="mp4a.40.2"',
    audioQuality: "AUDIO_QUALITY_MEDIUM",
    bitrate: 128000,
    contentLength: 2345,
  };
}

const playerResponse = {
  videoDetails: {
    videoId: "SMART01",
    title: "Умная проба",
    lengthSeconds: "90",
    thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/SMART01/hqdefault.jpg" }] },
  },
  streamingData: {
    formats: [],
    adaptiveFormats: [
      {
        itag: 137,
        url: "https://x/v1080",
        mimeType: 'video/mp4; codecs="avc1"',
        quality: "hd1080",
        height: 1080,
        bitrate: 4000000,
      },
      {
        itag: 140,
        url: "https://x/a140",
        mimeType: 'audio/mp4; codecs="mp4a.40.2"',
        bitrate: 128000,
      },
    ],
  },
};

// Второй ответ: основная ссылка — от клиента TVHTML5_SAMSUNG, запасные — от
// плеера, VISIONOS и из запросов самого плеера (played, с pot).
const samsungResponse = {
  videoDetails: { videoId: "SMART02", title: "Запасные ссылки", lengthSeconds: "60" },
  streamingData: {
    formats: [v360("https://x/18-samsung")],
    adaptiveFormats: [a140("https://x/a140-samsung")],
  },
};

const needLoginWebPr = {
  videoDetails: { videoId: "SMART03", title: "Нужен вход", lengthSeconds: "30" },
  streamingData: {
    formats: [v360("https://rr1---sn.googlevideo.com/videoplayback?itag=18&c=WEB&n=ORIG")],
    adaptiveFormats: [],
  },
};

globalThis.browser = {
  scripting: {
    async executeScript(details) {
      calls.push(details);
      const videoId = details.args && details.args[0];
      if (videoId === "SMART03") {
        return [
          {
            frameId: 0,
            result: {
              bestJson: JSON.stringify(needLoginWebPr),
              bestName: "плеер",
              altJson: JSON.stringify({ bestName: "плеер", candidates: [], played: [] }),
              log: [
                "плеер: 1 пот., 1 с url, до 360p",
                "IOS_PRODUCER: LOGIN_REQUIRED Войдите в аккаунт, чтобы подтвердить, что вы не бот",
                "VISIONOS: LOGIN_REQUIRED Войдите в аккаунт, чтобы подтвердить, что вы не бот",
              ],
            },
          },
        ];
      }
      if (videoId === "SMART02") {
        return [
          {
            frameId: 0,
            result: {
              bestJson: JSON.stringify(samsungResponse),
              bestName: "TVHTML5_SAMSUNG",
              altJson: JSON.stringify({
                bestName: "TVHTML5_SAMSUNG",
                candidates: [
                  { name: "плеер", formats: [v360("https://x/18-player"), a140("https://x/a140-player")] },
                  { name: "TVHTML5_SAMSUNG", formats: [v360("https://x/18-samsung"), a140("https://x/a140-samsung")] },
                  { name: "VISIONOS", formats: [v360("https://x/18-visionos")] },
                ],
                played: [
                  { itag: 18, url: "https://x/18-played" },
                  { itag: 140, url: "https://x/a140-played" },
                ],
              }),
              log: ["плеер: 1 пот.", "TVHTML5_SAMSUNG: 2 пот.", "VISIONOS: 1 пот."],
            },
          },
        ];
      }
      return [
        {
          frameId: 0,
          result: {
            bestJson: JSON.stringify(playerResponse),
            log: ["плеер: 2 пот., 2 с url, до 1080p"],
          },
        },
      ];
    },
  },
};

require("./video.js");

(async () => {
  const info = await YTDL.getVideoInfoSmart(
    { id: 42 },
    "https://www.youtube.com/watch?v=SMART01"
  );
  assert.ok(info, "нет info");
  assert.strictEqual(info.title, "Умная проба");
  assert.strictEqual(YTDL.maxHeight(info), 1080);
  assert.strictEqual(info.source, "страница");
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].world, "MAIN");
  assert.strictEqual(calls[0].target.tabId, 42);

  const choices = YTDL.buildChoices(info);
  assert.strictEqual(choices[0].id, "merge-best");
  assert.strictEqual(choices[0].download.merge, true);
  assert.strictEqual(choices[0].download.filename, "Умная проба [1080p].mp4");
  assert.strictEqual(
    choices[0].download.probe,
    "плеер: 2 пот., 2 с url, до 1080p",
    "лог пробы клиентов должен попадать в задачу"
  );
  const audio = choices.find((c) => c.id === "audio");
  assert.ok(audio && audio.download.mime.startsWith("audio/mp4"));
  assert.deepStrictEqual(audio.download.alts, [], "без запасных ссылок alts пуст");
  console.log("getVideoInfoSmart через browser.scripting: OK");

  // Второй сценарий: запасные ссылки на 360p и звук.
  const info2 = await YTDL.getVideoInfoSmart(
    { id: 43 },
    "https://www.youtube.com/watch?v=SMART02"
  );
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(info2.source, "TVHTML5_SAMSUNG");
  const ch2 = YTDL.buildChoices(info2);
  const direct = ch2.find((c) => c.id === "direct-18");
  assert.ok(direct, "нет варианта 360p (itag 18)");
  assert.strictEqual(direct.label, "360p");
  assert.strictEqual(direct.download.url, "https://x/18-samsung");
  assert.strictEqual(direct.download.size, 12345);
  assert.strictEqual(direct.download.source, "TVHTML5_SAMSUNG");
  assert.deepStrictEqual(
    direct.download.alts.map((a) => a.url),
    ["https://x/18-played", "https://x/18-player", "https://x/18-visionos"],
    "запасные ссылки 360p: сначала запросы плеера, затем другие клиенты"
  );
  assert.deepStrictEqual(
    direct.download.alts.map((a) => a.source),
    ["плеер-поток", "плеер", "VISIONOS"]
  );
  const audio2 = ch2.find((c) => c.id === "audio");
  assert.ok(audio2, "нет варианта «Только звук»");
  assert.strictEqual(audio2.download.url, "https://x/a140-samsung");
  assert.deepStrictEqual(
    audio2.download.alts.map((a) => a.url),
    ["https://x/a140-played", "https://x/a140-player"]
  );
  console.log("Запасные ссылки (alts, played): OK");

  // Третий сценарий: сама проба страницы (tabProbe). Основным берётся
  // trusted-клиент (ios_producer) даже при равном с плеером качестве; ссылки
  // из остальных ответов и запросов плеера — запасные. Свои запросы
  // расширения (__ytdlOwnUrls) и sabr в «потоки плеера» не попадают.
  const h264 = 'video/mp4; codecs="avc1"';
  const aac = 'audio/mp4; codecs="mp4a.40.2"';
  const mk = (itag, url, mime, extra) => Object.assign({ itag, url, mimeType: mime }, extra || {});
  const playerPr = {
    videoDetails: { videoId: "PROBE01", title: "t", lengthSeconds: "60" },
    streamingData: {
      formats: [
        mk(18, "https://x/web-18?c=WEB&n=abc", 'video/mp4; codecs="avc1, mp4a"', {
          height: 360, audioQuality: "AUDIO_QUALITY_MEDIUM",
        }),
      ],
      adaptiveFormats: [
        mk(137, "https://x/web-137?c=WEB&n=abc", h264, { height: 1080, quality: "hd1080" }),
        mk(140, "https://x/web-140?c=WEB&n=abc", aac, { audioQuality: "AUDIO_QUALITY_MEDIUM" }),
      ],
    },
  };
  const iosPr = {
    videoDetails: { videoId: "PROBE01", title: "t", lengthSeconds: "60" },
    streamingData: {
      formats: [],
      adaptiveFormats: [
        mk(137, "https://x/ios-137?c=IOS_PRODUCER", h264, { height: 1080, quality: "hd1080" }),
        mk(136, "https://x/ios-136?c=IOS_PRODUCER", h264, { height: 720, quality: "hd720" }),
        mk(140, "https://x/ios-140?c=IOS_PRODUCER", aac, { audioQuality: "AUDIO_QUALITY_MEDIUM" }),
      ],
    },
  };
  const visPr = {
    videoDetails: { videoId: "PROBE01", title: "t", lengthSeconds: "60" },
    streamingData: {
      formats: [],
      adaptiveFormats: [
        mk(137, "https://x/vis-137?c=VISIONOS", h264, { height: 1080, quality: "hd1080" }),
        mk(140, "https://x/vis-140?c=VISIONOS", aac, { audioQuality: "AUDIO_QUALITY_MEDIUM" }),
      ],
    },
  };
  const samsungPr = {
    videoDetails: { videoId: "PROBE01", title: "t", lengthSeconds: "60" },
    streamingData: {
      formats: [
        mk(18, "https://x/sam-18?c=TVHTML5", 'video/mp4; codecs="avc1, mp4a"', {
          height: 360, audioQuality: "AUDIO_QUALITY_MEDIUM",
        }),
      ],
      adaptiveFormats: [],
    },
  };
  globalThis.window = {
    ytcfg: {
      data_: {
        INNERTUBE_API_KEY: "KEY",
        INNERTUBE_CONTEXT: { client: { clientName: "WEB", visitorData: "VD" } },
        VISITOR_DATA: "VD",
      },
    },
    __ytdlOwnUrls: new Set(["https://rr1---sn.googlevideo.com/videoplayback?itag=18&own=1"]),
  };
  globalThis.document = {
    getElementById: (id) =>
      id === "movie_player" ? { getPlayerResponse: () => playerPr } : null,
  };
  globalThis.performance = {
    getEntriesByType: () => [
      { name: "https://rr1---sn.googlevideo.com/videoplayback?itag=18&own=1" },
      { name: "https://rr1---sn.googlevideo.com/videoplayback?itag=18&c=WEB" },
      { name: "https://rr1---sn.googlevideo.com/videoplayback?itag=18&sabr=1" },
      { name: "https://rr1---sn.googlevideo.com/videoplayback?itag=140&c=WEB" },
    ],
  };
  const seen = [];
  let failTrusted = false;
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const c = body.context.client;
    seen.push({ client: c, headers: opts.headers, cred: opts.credentials });
    let pr;
    if (c.clientName === "IOS_PRODUCER") pr = failTrusted ? { playabilityStatus: { status: "LOGIN_REQUIRED", reason: "бот" } } : iosPr;
    else if (c.clientName === "VISIONOS") pr = failTrusted ? { playabilityStatus: { status: "UNPLAYABLE", reason: "нет" } } : visPr;
    else if (c.clientName === "TVHTML5" && c.deviceMake === "Samsung") pr = samsungPr;
    else if (c.clientName === "WEB") pr = playerPr;
    else pr = { playabilityStatus: { status: "UNPLAYABLE", reason: "тест" } };
    return { ok: true, status: 200, json: async () => pr };
  };

  const out = await YTDL.tabProbe("PROBE01", YTDL.PLAYER_CLIENTS, "FALLBACK");
  assert.strictEqual(out.bestName, "IOS_PRODUCER", "основным должен быть trusted-клиент");
  const bestParsed = JSON.parse(out.bestJson);
  assert.strictEqual(bestParsed.streamingData.formats.length, 0);
  const iosReq = seen.find((s) => s.client.clientName === "IOS_PRODUCER");
  assert.strictEqual(iosReq.cred, "omit");
  assert.strictEqual(iosReq.headers["X-YouTube-Client-Name"], "92");
  assert.strictEqual(iosReq.headers["X-YouTube-Client-Version"], "0.147.945");
  assert.strictEqual(iosReq.headers["X-Goog-Visitor-Id"], "VD");
  const samsungReq = seen.find((s) => s.client.clientName === "TVHTML5" && s.client.deviceMake === "Samsung");
  assert.strictEqual(samsungReq.cred, "include");
  assert.strictEqual(samsungReq.headers["X-YouTube-Client-Name"], "7");
  assert.ok(out.log.some((l) => l.includes("ANDROID_VR: UNPLAYABLE тест")), "в логе должна быть причина отказа клиента");
  assert.ok(out.log.some((l) => l.includes("IOS_PRODUCER: 3 пот., 3 с url, до 1080p")));
  const altParsed = JSON.parse(out.altJson);
  assert.deepStrictEqual(
    altParsed.played.map((p) => p.url),
    ["https://rr1---sn.googlevideo.com/videoplayback?itag=18&c=WEB", "https://rr1---sn.googlevideo.com/videoplayback?itag=140&c=WEB"],
    "свои запросы и sabr не считаются потоками плеера"
  );

  // Собираем варианты через getVideoInfoSmart-подобный путь не надо — проверим
  // через buildChoices на info, собранном из bestJson + altJson (как в getVideoInfoSmart).
  const info3 = YTDL.infoFromPlayerResponse(bestParsed);
  info3.source = out.bestName;
  const altFormats = [{ itag: 18, url: "https://rr1---sn.googlevideo.com/videoplayback?itag=18&c=WEB", isVideo: true, source: "плеер-поток" }];
  for (const cand of altParsed.candidates) {
    if (cand.name === out.bestName) continue;
    const ai = YTDL.infoFromPlayerResponse({
      videoDetails: { videoId: "PROBE01", title: "alt", lengthSeconds: null },
      streamingData: { formats: cand.formats },
    });
    for (const f of ai.formats) { f.source = cand.name; altFormats.push(f); }
  }
  info3.altFormats = altFormats;
  const ch3 = YTDL.buildChoices(info3);
  assert.ok(!ch3.some((c) => c.id === "direct-18"), "у ios_producer нет готового 360p — и варианта direct-18 нет");
  const best3 = ch3.find((c) => c.id === "merge-best");
  assert.ok(best3, "должен быть вариант «Лучшее качество» (склейка)");
  assert.strictEqual(best3.download.videoUrl, "https://x/ios-137?c=IOS_PRODUCER");
  assert.strictEqual(best3.download.audioUrl, "https://x/ios-140?c=IOS_PRODUCER");
  assert.ok(best3.download.videoAlts.some((a) => a.url === "https://x/vis-137?c=VISIONOS"));
  assert.ok(best3.download.videoAlts.some((a) => a.url === "https://x/web-137?c=WEB&n=abc"));
  assert.ok(!best3.download.videoAlts.some((a) => a.url === best3.download.videoUrl));
  console.log("tabProbe: trusted-клиент основной, заголовки InnerTube, played без своих запросов: OK");

  // Если trusted-клиенты не ответили — как раньше: плеер (при равенстве качества).
  failTrusted = true;
  const out2 = await YTDL.tabProbe("PROBE01", YTDL.PLAYER_CLIENTS, "FALLBACK");
  assert.strictEqual(out2.bestName, "плеер");
  assert.ok(out2.log.some((l) => l.includes("IOS_PRODUCER: LOGIN_REQUIRED бот")));
  assert.ok(out2.log.some((l) => l.includes("VISIONOS: UNPLAYABLE нет")));
  console.log("tabProbe: отказ trusted-клиентов → основной ответ плеера: OK");

  // Без cookies trusted-клиент получил отказ — проба повторяет запрос с cookies.
  const credsTried = [];
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const c = body.context.client;
    if (c.clientName === "IOS_PRODUCER") {
      credsTried.push(opts.credentials);
      if (opts.credentials === "omit") return { ok: true, status: 200, json: async () => ({ playabilityStatus: { status: "LOGIN_REQUIRED" } }) };
      return { ok: true, status: 200, json: async () => iosPr };
    }
    return { ok: true, status: 200, json: async () => ({ playabilityStatus: { status: "UNPLAYABLE", reason: "x" } }) };
  };
  const out3 = await YTDL.tabProbe("PROBE01", YTDL.PLAYER_CLIENTS, "FALLBACK");
  assert.deepStrictEqual(credsTried, ["omit", "include"]);
  assert.strictEqual(out3.bestName, "IOS_PRODUCER");
  assert.ok(out3.log.some((l) => l.includes("IOS_PRODUCER (с cookies): 3 пот.")));
  console.log("tabProbe: повтор trusted-клиента с cookies: OK");

  // Четвёртый сценарий: все клиенты получили LOGIN_REQUIRED, у плеера только
  // 360p WEB-ссылка без pot. Из запросов плеера (SABR) достаём pot и n:
  // pot подставляем в ссылку WEB (n не трогаем), а вариант с n плеера кладём
  // в запасные. SABR-ссылки не попадают в «потоки плеера».
  const webOnly = {
    videoDetails: { videoId: "POT01", title: "Пот", lengthSeconds: "60" },
    streamingData: {
      formats: [v360("https://rr1---sn.googlevideo.com/videoplayback?itag=18&c=WEB&n=ORIG")],
      adaptiveFormats: [],
    },
  };
  globalThis.document = {
    getElementById: (id) =>
      id === "movie_player" ? { getPlayerResponse: () => webOnly } : null,
  };
  globalThis.window = {
    ytcfg: {
      data_: {
        INNERTUBE_API_KEY: "KEY",
        INNERTUBE_CONTEXT: { client: { clientName: "WEB", clientVersion: "2.0", visitorData: "VD" } },
        VISITOR_DATA: "VD",
      },
    },
    __ytdlOwnUrls: new Set([
      "https://rr1---sn.googlevideo.com/videoplayback?itag=18&c=WEB&own=1",
    ]),
  };
  globalThis.performance = {
    getEntriesByType: () => [
      { name: "https://rr1---sn.googlevideo.com/videoplayback?itag=18&c=WEB&own=1" },
      { name: "https://rr1---sn.googlevideo.com/videoplayback?itag=137&c=WEB&sabr=1&pot=POT42&n=DECODED137" },
      { name: "https://rr1---sn.googlevideo.com/videoplayback?itag=140&c=WEB" },
    ],
  };
  let fetchAfterProbe = 0;
  globalThis.fetch = async () => {
    fetchAfterProbe++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        playabilityStatus: {
          status: "LOGIN_REQUIRED",
          reason: "Войдите в аккаунт, чтобы подтвердить, что вы не бот",
        },
      }),
    };
  };
  const out4 = await YTDL.tabProbe("POT01", YTDL.PLAYER_CLIENTS, "FALLBACK");
  assert.strictEqual(out4.bestName, "плеер");
  const best4 = JSON.parse(out4.bestJson);
  const u4 = new URL(best4.streamingData.formats[0].url);
  assert.strictEqual(u4.searchParams.get("pot"), "POT42", "pot из запросов плеера подставляется в ссылку WEB");
  assert.strictEqual(u4.searchParams.get("n"), "ORIG", "чужой n в основной ссылке не меняется");
  const alts4 = JSON.parse(out4.altJson);
  assert.deepStrictEqual(
    alts4.played.map((p) => p.url),
    ["https://rr1---sn.googlevideo.com/videoplayback?itag=140&c=WEB"],
    "sabr-потоки не попадают в played"
  );
  const extra4 = alts4.candidates.find((c) => c.name === "плеер (n плеера)");
  assert.ok(extra4, "должен быть экспериментальный вариант с n плеера");
  const u4e = new URL(extra4.formats[0].url);
  assert.strictEqual(u4e.searchParams.get("pot"), "POT42");
  assert.strictEqual(u4e.searchParams.get("n"), "DECODED137");
  assert.ok(
    out4.log.some((l) => l.includes("потоки плеера: 2 (sabr 1, с pot 1, с n 1)")),
    "лог потоков плеера: " + out4.log.join(" | ")
  );
  assert.ok(out4.log.some((l) => l.includes("потоки плеера: pot для WEB")));
  assert.ok(out4.log.some((l) => l.includes("IOS_PRODUCER: LOGIN_REQUIRED Войдите")));
  console.log("tabProbe: pot/n из запросов плеера (SABR) подставляются в ссылки: OK");

  // Пятый сценарий: needLogin доходит до вариантов, а запрос из расширения
  // не делается, раз проба со страницы уже дала ответ.
  const fetchesBefore5 = fetchAfterProbe;
  const info5 = await YTDL.getVideoInfoSmart(
    { id: 47 },
    "https://www.youtube.com/watch?v=SMART03"
  );
  assert.strictEqual(info5.source, "плеер");
  assert.strictEqual(info5.needLogin, true);
  assert.strictEqual(YTDL.maxHeight(info5), 360);
  assert.ok(info5.debug.includes("LOGIN_REQUIRED"));
  assert.strictEqual(fetchAfterProbe, fetchesBefore5, "запрос из расширения при ответе со страницы не нужен");
  const ch5 = YTDL.buildChoices(info5);
  const direct5 = ch5.find((c) => c.id === "direct-18");
  assert.ok(direct5, "должен быть вариант direct-18");
  for (const c of ch5) {
    assert.strictEqual(c.download.needLogin, true, "needLogin у варианта " + c.id);
    assert.ok(c.download.probe.includes("LOGIN_REQUIRED"), "probe у варианта " + c.id);
  }
  console.log("getVideoInfoSmart: needLogin и отсутствие лишнего запроса из расширения: OK");
  console.log("OK");
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
