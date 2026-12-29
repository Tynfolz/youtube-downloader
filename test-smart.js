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

globalThis.browser = {
  scripting: {
    async executeScript(details) {
      calls.push(details);
      const videoId = details.args && details.args[0];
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
  console.log("OK");
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
