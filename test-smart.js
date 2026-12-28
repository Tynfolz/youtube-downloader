// Тест пути Firefox/Zen: video.js должен работать через browser.* и
// принимать ответ пробы страницы в виде JSON-строки (bestJson).
// Запускать: node test-smart.js
"use strict";

const assert = require("assert");

const calls = [];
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

globalThis.browser = {
  scripting: {
    async executeScript(details) {
      calls.push(details);
      return [
        {
          frameId: 0,
          result: { bestJson: JSON.stringify(playerResponse), log: ["плеер: 2 пот., 2 с url, до 1080p"] },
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
  console.log("getVideoInfoSmart через browser.scripting: OK");
  console.log("OK");
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
