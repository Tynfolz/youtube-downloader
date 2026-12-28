// Тест разбора страницы watch (запускать: node test-parse.js)
"use strict";

const fixture = `<!doctype html><html><body>
<script ytdote="x">var ytInitialPlayerResponse = {"videoDetails":{"videoId":"TEST123","title":"Тестовое / видео: \\\"проверка\\\"","lengthSeconds":"212","thumbnail":{"thumbnails":[{"url":"https://i.ytimg.com/vi/TEST123/hqdefault.jpg"}]}},"streamingData":{"formats":[{"itag":18,"url":"https://x/18","mimeType":"video/mp4; codecs=\\"mp4a.40.2\\"","audioQuality":"AUDIO_QUALITY_MEDIUM","quality":"medium","bitrate":500000},{"itag":22,"url":"https://x/22","mimeType":"video/mp4; codecs=\\"mp4a.40.2\\"","audioQuality":"AUDIO_QUALITY_HIGH","quality":"hd720","height":720,"bitrate":900000}],"adaptiveFormats":[{"itag":137,"url":"https://x/v1080","mimeType":"video/mp4; codecs=\\"avc1\\"","quality":"hd1080","height":1080,"bitrate":4000000},{"itag":313,"url":"https://x/v2160","mimeType":"video/webm; codecs=\\"vp9\\"","quality":"hd2160","height":2160,"bitrate":12000000},{"itag":140,"url":"https://x/a140","mimeType":"audio/mp4; codecs=\\"mp4a.40.2\\"","audioQuality":"AUDIO_QUALITY_MEDIUM","quality":"tiny","bitrate":128000},{"itag":251,"url":"https://x/a251","mimeType":"audio/webm; codecs=\\"opus\\"","audioQuality":"AUDIO_QUALITY_MEDIUM","quality":"tiny","bitrate":160000}]},"playabilityStatus":{"status":"OK"}}; var ytcfg = {};</script>
</body></html>`;

globalThis.fetch = async (url, opts) => {
  if (opts && opts.method === "POST") {
    // Innertube-ответ: форматы в JSON.
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(fixture.match(/ytInitialPlayerResponse = ({.*?}); var ytcfg/)[1]),
    };
  }
  return { ok: true, status: 200, text: async () => fixture };
};

require("./video.js");

(async () => {
  const info = await YTDL.getVideoInfo("https://www.youtube.com/watch?v=TEST123");
  console.log("title:", info.title);
  console.log("duration:", YTDL.formatDuration(info.duration));
  console.log("thumbnail:", info.thumbnail);
  console.log("formats:", info.formats.length);
  const choices = YTDL.buildChoices(info);
  console.log("choices:");
  for (const c of choices) {
    console.log("  -", c.id, "|", c.label, "|", c.note, "|", c.download.merge ? "merge" : "direct", "|", c.download.filename);
  }
  if (!choices.length) throw new Error("нет вариантов");
  if (!choices.some((c) => c.id === "merge-best")) throw new Error("нет merge-best");
  if (!choices.some((c) => c.id === "audio")) throw new Error("нет audio-only");
  if (!choices.every((c) => c.download.merge || c.download.mime))
    throw new Error("у прямых форматов нет mime");
  console.log("OK");
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
