const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const source = fs.readFileSync(path.join(__dirname, "../background.js"), "utf8");
const popupSource = fs.readFileSync(path.join(__dirname, "../popup/popup.js"), "utf8");
const NOW = Date.parse("2026-11-15T12:00:00+09:00");
const OLD_START = new Date(NOW - 4 * 60 * 60 * 1000).toISOString();
const NEW_START = new Date(NOW + 1000).toISOString();
const idFor = (start) => `live-test-channel-${start}`;

// 실제 점검/라이브 처리/읽음 함수를 실행하고 Chrome과 외부 API만 대체한다.
function harness(initial = {}) {
  const store = structuredClone(initial);
  const session = { cachedLoginStatus: { isLoggedIn: true } };
  const emitted = [];
  const errors = [];
  const controls = { failCommit: false, failParty: false, beforeCommit: null };
  const storage = (data) => ({
    async get(keys) {
      if (typeof keys === "string") return { [keys]: structuredClone(data[keys]) };
      return Object.fromEntries(keys.map((key) => [key, structuredClone(data[key])]));
    },
    async set(patch) {
      if ("liveStatus" in patch) {
        if (controls.failCommit) throw new Error("simulated storage failure");
        await controls.beforeCommit?.();
      }
      Object.assign(data, structuredClone(patch));
    },
    async remove(key) { delete data[key]; },
  });
  const event = { addListener() {} };
  const following = [{
    channel: {
      channelId: "test-channel", channelName: "테스트",
      personalData: { following: { notification: true } },
    },
    streamer: { openLive: true },
  }];
  const detail = {
    status: "OPEN", openDate: OLD_START, liveTitle: "방송 제목",
    liveCategoryValue: "게임", categoryType: "GAME", liveCategory: "test",
    adult: false, watchPartyTag: null, dropsCampaignNo: null, paidPromotion: false,
  };
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error(...args) { errors.push(args); } },
    navigator: { onLine: true }, Date, URL, AbortController, setTimeout, clearTimeout, structuredClone,
    chrome: {
      storage: { local: storage(store), session: storage(session), onChanged: event },
      notifications: {
        create(id, options, callback) {
          // 알림 발송 시점에 상태와 알림 내역이 이미 저장되어 있어야 한다.
          emitted.push({ id, options, committed: !!store.notificationHistory?.some((n) => n.id === id) });
          callback?.(id);
        },
        onClicked: event,
      },
      runtime: { onInstalled: event, onStartup: event, onMessage: event },
      cookies: { onChanged: event }, alarms: { onAlarm: event },
      action: { setIcon() {}, setBadgeText() {}, setBadgeBackgroundColor() {} },
    },
    testFollowing: following, testDetail: detail,
    testParty: async () => {
      if (controls.failParty) throw new Error("simulated downstream failure");
      return { newStatus: {}, newPartyDonationStatus: {}, notifications: [] };
    },
  });
  vm.runInContext(source, ctx);
  vm.runInContext(`
    fetchWithRetry = async (url) => {
      if (url.includes('/live-status')) {
        return {ok:true, json:async () => ({content:{status:'CLOSE',closeDate:new Date().toISOString()}})};
      }
      return {json:async () => ({code:200,content:{totalPage:1,followingList:testFollowing}})};
    };
    fetchLiveDetail = async () => ({...testDetail});
    loadAdaptiveOnce = async () => {}; _adapt = async () => {};
    playSoundFor = async () => {};
    checkCommunityPosts = async (a, s) => ({newStatus:s||{},notifications:[]});
    checkUploadedVideos = async (a, s) => ({newStatus:s||{},notifications:[]});
    checkLoungePosts = async s => ({newStatus:s||{},notifications:[]});
    checkBanners = async s => ({newStatus:s||[],notifications:[]});
    checkPartyStatus = testParty;
    checkPredictionStatus = async () => ({newStatus:{},notifications:[]});
    checkSubscriptionGiftNotifications = async () => ({newStatus:{},notifications:[]});
    pollLogPowerOnActiveLiveTabs = async () => {};
  `, ctx);
  return {
    store, following, detail, emitted, errors, controls,
    run: (code) => vm.runInContext(code, ctx),
    check: () => vm.runInContext("checkFollowedChannels()", ctx),
    async start() {
      following[0].streamer.openLive = false;
      await this.check();
      following[0].streamer.openLive = true;
      detail.openDate = NEW_START;
      await this.check();
    },
  };
}

test("first install baselines existing broadcasts without delayed alerts", async () => {
  const h = harness({ suppressInitialNotifications: true });
  for (let i = 0; i < 4; i++) await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 0);
  assert.equal(h.store.liveStatus["test-channel"].lastSeenOpenDate, OLD_START);
  assert.equal(h.store.suppressInitialNotifications, false);
});

test("a newly followed channel already broadcasting only establishes a baseline", async () => {
  const h = harness();
  await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 0);
});

test("a broadcast starting after an offline baseline is sent once after saving", async () => {
  const h = harness();
  await h.start();
  await h.check();
  assert.deepEqual(h.emitted.map((n) => n.id), [idFor(NEW_START)]);
  assert.equal(h.emitted[0].committed, true);
});

test("read broadcasts stay read and never repeat", async () => {
  const h = harness();
  await h.start();
  await h.run(`markOneRead(${JSON.stringify(idFor(NEW_START))})`);
  for (let i = 0; i < 3; i++) await h.check();
  assert.equal(h.emitted.length, 1);
  assert.equal(h.store.notificationHistory[0].read, true);
});

test("history eviction at 1500 entries does not replay an ongoing broadcast", async () => {
  const h = harness();
  await h.start();
  h.store.notificationHistory = [
    ...Array.from({ length: 1500 }, (_, i) => ({
      id: `newer-${i}`, type: "LOGPOWER", timestamp: NOW + 2000 + i, read: true,
    })),
    ...h.store.notificationHistory,
  ];
  for (let i = 0; i < 4; i++) await h.check();
  assert.equal(h.store.notificationHistory.length, 1500);
  assert(!h.store.notificationHistory.some((n) => n.id === idFor(NEW_START)));
  assert.equal(h.emitted.length, 1);
});

test("legacy stored status without lastSeenOpenDate prevents replay", async () => {
  const h = harness({ liveStatus: {
    "test-channel": { live: true, openDate: OLD_START, notificationEnabled: true },
  } });
  await h.check();
  assert(!h.emitted.some((n) => n.id === idFor(OLD_START)));
  assert.equal(h.store.liveStatus["test-channel"].lastSeenOpenDate, OLD_START);
});

test("channel OFF→ON while live does not send the old broadcast", async () => {
  const h = harness();
  h.following[0].channel.personalData.following.notification = false;
  await h.check();
  h.following[0].channel.personalData.following.notification = true;
  await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 0);
});

test("channel OFF→ON across an unobserved restart establishes a fresh baseline", async () => {
  const h = harness();
  h.following[0].channel.personalData.following.notification = false;
  await h.check();
  h.following[0].channel.personalData.following.notification = true;
  h.detail.openDate = NEW_START;
  await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 0);
});

test("channel notification changes while offline are tracked", async () => {
  const h = harness();
  h.following[0].streamer.openLive = false;
  await h.check();
  h.following[0].channel.personalData.following.notification = false;
  await h.check();
  assert.equal(h.store.liveStatus["test-channel"].notificationEnabled, false);
  h.following[0].channel.personalData.following.notification = true;
  await h.check();
  h.following[0].streamer.openLive = true;
  await h.check();
  assert.equal(h.emitted.length, 1);
});

test("browser alerts OFF still record starts without replaying on ON", async () => {
  const h = harness({ isPaused: true });
  await h.start();
  assert.equal(h.store.notificationHistory.length, 1);
  assert.equal(h.emitted.length, 0);
  h.store.isPaused = false;
  await h.check();
  assert.equal(h.emitted.length, 0);
});

test("history and browser alerts OFF→ON do not backfill an ongoing broadcast", async () => {
  const h = harness({ isLiveKeepPaused: true, isLivePaused: true });
  await h.start();
  h.store.isLiveKeepPaused = false;
  h.store.isLivePaused = false;
  await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 0);
});

test("a start before the browser enable time is recorded without a browser alert", async () => {
  const h = harness({ liveBrowserEnabledAt: NOW + 2000 });
  await h.start();
  assert.equal(h.store.notificationHistory.length, 1);
  assert.equal(h.emitted.length, 0);
});

test("a start before history was enabled is neither recorded nor sent", async () => {
  const h = harness({ liveBrowserEnabledAt: NOW + 2000, liveHistoryEnabledAt: NOW + 2000 });
  await h.start();
  assert.equal(h.store.notificationHistory.length, 0);
  assert.equal(h.emitted.length, 0);
});

test("a start after the enable time is recorded and sent", async () => {
  const h = harness({ liveBrowserEnabledAt: NOW, liveHistoryEnabledAt: NOW });
  await h.start();
  assert.equal(h.store.notificationHistory.length, 1);
  assert.equal(h.emitted.length, 1);
});

test("downstream failures send no live alerts; recovery sends once", async () => {
  const h = harness();
  h.following[0].streamer.openLive = false;
  await h.check();
  h.following[0].streamer.openLive = true;
  h.controls.failParty = true;
  for (let i = 0; i < 3; i++) await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.liveStatus["test-channel"].live, false);
  h.controls.failParty = false;
  await h.check();
  await h.check();
  assert.equal(h.emitted.length, 1);
  assert.equal(h.emitted[0].committed, true);
});

test("storage failures send no live alerts; retry after recovery sends once", async () => {
  const h = harness();
  h.following[0].streamer.openLive = false;
  await h.check();
  h.following[0].streamer.openLive = true;
  h.controls.failCommit = true;
  await h.check();
  await h.check();
  assert.equal(h.emitted.length, 0);
  h.controls.failCommit = false;
  await h.check();
  assert.equal(h.emitted.length, 1);
});

test("pausing while a check is in flight prevents the queued browser alert", async () => {
  for (const key of ["isPaused", "isLivePaused"]) {
    const h = harness();
    h.following[0].streamer.openLive = false;
    await h.check();
    h.following[0].streamer.openLive = true;
    h.controls.beforeCommit = () => { h.store[key] = true; };
    await h.check();
    assert.equal(h.emitted.length, 0, key);
    assert.equal(h.store.notificationHistory.length, 1);
  }
});

test("enabling during a check excludes starts before the latest enable time", async () => {
  const h = harness();
  h.following[0].streamer.openLive = false;
  await h.check();
  h.following[0].streamer.openLive = true;
  h.controls.beforeCommit = () => { h.store.liveBrowserEnabledAt = NOW; };
  await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 1);
});

test("restarting the service worker after history eviction does not replay starts", async () => {
  const h = harness();
  await h.start();
  h.store.notificationHistory = [];
  const restarted = harness(h.store);
  restarted.detail.openDate = NEW_START;
  await restarted.check();
  assert.equal(restarted.emitted.length, 0);
});

test("a dismissed new start is not sent", async () => {
  const h = harness({ dismissedNotificationIds: [idFor(NEW_START)] });
  await h.start();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 0);
});

test("quick restarts send end then start once each after committing", async () => {
  const h = harness();
  await h.check();
  h.detail.openDate = NEW_START;
  await h.check();
  await h.check();
  assert.deepEqual(h.emitted.map((n) => n.id), [
    `live-off-test-channel-${OLD_START}`, idFor(NEW_START),
  ]);
  assert(h.emitted.every((n) => n.committed));
});

test("muting end alerts does not suppress the start on quick restart", async () => {
  const h = harness({ isLiveOffPaused: true });
  await h.check();
  h.detail.openDate = NEW_START;
  await h.check();
  assert.deepEqual(h.emitted.map((n) => n.id), [idFor(NEW_START)]);
});

test("ended sessions retain their identity and do not replay after a stale OPEN response", async () => {
  const h = harness();
  await h.start();
  h.following[0].streamer.openLive = false;
  await h.check();
  await h.check();
  assert.equal(h.store.liveStatus["test-channel"].lastSeenOpenDate, NEW_START);
  h.following[0].streamer.openLive = true;
  await h.check();
  assert.equal(h.emitted.filter((n) => n.id === idFor(NEW_START)).length, 1);
});

test("alternating stale and current API sessions cannot replay an evicted start", async () => {
  const h = harness();
  await h.start();
  h.store.notificationHistory = [];
  h.detail.openDate = OLD_START;
  await h.check();
  h.detail.openDate = NEW_START;
  await h.check();
  assert.equal(h.emitted.length, 1);
  assert.equal(h.store.liveStatus["test-channel"].lastSeenOpenDate, NEW_START);
});

test("live title, category, adult, watch-party and drops alerts wait for commit", async () => {
  for (const change of [
    { liveTitle: "새 제목" }, { liveCategoryValue: "새 게임" },
    { liveTitle: "새 제목", liveCategoryValue: "새 게임" },
    { adult: true }, { watchPartyTag: "같이보기" }, { dropsCampaignNo: 123 },
  ]) {
    const h = harness();
    await h.check();
    Object.assign(h.detail, change);
    h.controls.failParty = true;
    await h.check();
    assert.equal(h.emitted.length, 0);
    h.controls.failParty = false;
    await h.check();
    await h.check();
    assert.equal(h.emitted.length, 1, JSON.stringify(change));
    assert.equal(h.emitted[0].committed, true);
  }
});

test("an offline invocation cannot release an active check's lock", () => {
  const h = harness();
  h.run("isChecking = true; navigator.onLine = false; checkFollowedChannels()");
  assert.equal(h.run("isChecking"), true);
});

test("popup saves enable time and coupled settings in the same write", () => {
  const setupToggle = popupSource.slice(
    popupSource.indexOf("function setupToggle("),
    popupSource.indexOf("function initializeLogPowerToggles("),
  );
  for (const key of ["isPaused", "isLivePaused", "isLiveKeepPaused"]) {
    const writes = [];
    let onChange;
    const element = { checked: false, addEventListener(type, callback) { onChange = callback; } };
    const ctx = vm.createContext({
      Date, document: { getElementById() { return element; } },
      chrome: { storage: { local: {
        get(defaults, callback) { callback(defaults); },
        set(changes) { writes.push(structuredClone(changes)); },
      } } },
    });
    vm.runInContext(setupToggle, ctx);
    vm.runInContext(`setupToggle('live-keep-pause-toggle', ${JSON.stringify(key)})`, ctx);
    const before = Date.now();
    onChange({ target: { checked: true } });
    assert.equal(writes.length, 1);
    assert.equal(writes[0][key], false);
    assert(writes[0].liveBrowserEnabledAt >= before);
    if (key === "isLiveKeepPaused") {
      assert.equal(writes[0].isLivePaused, false);
      assert.equal(writes[0].liveHistoryEnabledAt, writes[0].liveBrowserEnabledAt);
    }
  }
});
