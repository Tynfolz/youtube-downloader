// Тест фона для Firefox/Zen (event page, без importScripts):
// проверяем установку меню и постановку задач прямой загрузки и склейки.
// Запускать: node test-background.js
"use strict";

const assert = require("assert");

const store = {};
const createdTabs = [];
const menus = [];
let onMessageListener = null;
let onInstalledListener = null;
let onMenuClickListener = null;

globalThis.browser = {
  storage: {
    local: {
      async set(obj) {
        Object.assign(store, obj);
      },
      async get(key) {
        return { [key]: store[key] };
      },
    },
  },
  tabs: {
    async create(opts) {
      createdTabs.push(opts);
      return { id: 100 + createdTabs.length };
    },
  },
  runtime: {
    onMessage: {
      addListener(fn) {
        onMessageListener = fn;
      },
    },
    onInstalled: {
      addListener(fn) {
        onInstalledListener = fn;
      },
    },
    async sendMessage() {},
    getURL(p) {
      return "moz-extension://test/" + p;
    },
  },
  contextMenus: {
    async removeAll() {},
    create(item) {
      menus.push(item);
    },
    onClicked: {
      addListener(fn) {
        onMenuClickListener = fn;
      },
    },
  },
};

require("./video.js");
require("./background.js");

const tick = () => new Promise((r) => setTimeout(r, 10));

(async () => {
  assert.ok(onMessageListener, "нет runtime.onMessage listener");
  assert.ok(onInstalledListener, "нет runtime.onInstalled listener");
  assert.ok(onMenuClickListener, "нет contextMenus.onClicked listener");

  await onInstalledListener();
  await tick();
  assert.strictEqual(menus.length, 1);
  assert.strictEqual(menus[0].id, "yt-download");
  assert.strictEqual(menus[0].title, "Скачать видео с YouTube");

  // Прямая загрузка (360p / только звук).
  onMessageListener({
    type: "download",
    download: {
      url: "https://x/18",
      filename: "Видео [360p].mp4",
      mime: 'video/mp4; codecs="avc1"',
      source: "IOS_PRODUCER",
      probe: "плеер: 2 пот. | IOS_PRODUCER: 3 пот., 3 с url, до 1080p",
      needLogin: true,
    },
    saveAs: true,
    tabId: 5,
  });
  await tick();
  assert.strictEqual(createdTabs.length, 1);
  assert.ok(createdTabs[0].url.startsWith("moz-extension://test/merge.html?id=j"));
  const directKey = Object.keys(store).find((k) => k.startsWith("mergeJob_"));
  assert.ok(directKey, "задача не сохранена");
  const directJob = store[directKey];
  assert.strictEqual(directJob.direct, true);
  assert.strictEqual(directJob.url, "https://x/18");
  assert.strictEqual(directJob.mime, 'video/mp4; codecs="avc1"');
  assert.strictEqual(directJob.filename, "Видео [360p].mp4");
  assert.strictEqual(directJob.saveAs, true);
  assert.strictEqual(directJob.tabId, 5);
  assert.strictEqual(directJob.source, "IOS_PRODUCER");
  assert.strictEqual(
    directJob.probe,
    "плеер: 2 пот. | IOS_PRODUCER: 3 пот., 3 с url, до 1080p"
  );
  assert.strictEqual(directJob.needLogin, true);

  // Склейка.
  onMessageListener({
    type: "download",
    download: {
      merge: true,
      videoUrl: "https://x/v1080",
      audioUrl: "https://x/a140",
      container: "mp4",
      filename: "Видео [1080p].mp4",
    },
    saveAs: false,
    tabId: 7,
  });
  await tick();
  assert.strictEqual(createdTabs.length, 2);
  const mergeKey = Object.keys(store).find(
    (k) => k.startsWith("mergeJob_") && k !== directKey
  );
  assert.ok(mergeKey, "нет ключа для второй задачи");
  const mergeJob = store[mergeKey];
  assert.strictEqual(mergeJob.merge, true);
  assert.strictEqual(mergeJob.videoUrl, "https://x/v1080");
  assert.strictEqual(mergeJob.audioUrl, "https://x/a140");
  assert.strictEqual(mergeJob.container, "mp4");
  assert.strictEqual(mergeJob.tabId, 7);

  console.log("background.js (event page, задачи, меню): OK");
  console.log("OK");
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
