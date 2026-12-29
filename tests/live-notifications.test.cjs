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
function harness(initial = {}, chromeApi = {}) {
  const store = structuredClone(initial);
  const session = { cachedLoginStatus: { isLoggedIn: true } };
  const emitted = [];
  const errors = [];
  const callbacks = {};
  const alarmWrites = [];
  const controls = { failCommit: false, failParty: false, beforeCommit: null, now: NOW };
  class TestDate extends Date {
    constructor(...args) { super(...(args.length ? args : [controls.now])); }
    static now() { return controls.now; }
  }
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
    navigator: { onLine: true }, Date: TestDate, URL, AbortController, performance, Response, Headers, setTimeout, clearTimeout, structuredClone,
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
      runtime: { onInstalled: { addListener(fn) { callbacks.install = fn; } }, onStartup: event, onMessage: event },
      cookies: { onChanged: event }, alarms: {
        onAlarm: event,
        create(name) { alarmWrites.push({ name, cutoff: store.firstInstallCutoffMs }); },
      },
      windows: { onRemoved: event },
      action: { setIcon() {}, setBadgeText() {}, setBadgeBackgroundColor() {} },
      ...chromeApi,
    },
    testFollowing: following, testDetail: detail,
    testParty: async () => {
      if (controls.failParty) throw new Error("simulated downstream failure");
      return { newStatus: {}, newPartyDonationStatus: {}, notifications: [] };
    },
  });
  vm.runInContext(source, ctx);
  vm.runInContext(`
    realCheckers = {checkCommunityPosts, checkUploadedVideos, checkPartyStatus, checkPredictionStatus,
      checkLoungePosts, checkBanners, checkSubscriptionGiftNotifications, getSoundGlobal, playSoundFor, fetchWithRetry};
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
    store, following, detail, emitted, errors, controls, alarmWrites,
    install: (reason = "install") => callbacks.install({ reason }),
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

test("channel policy defaults to CHZZK and never mutates remote following data", () => {
  const h = harness();
  assert.equal(h.run("normalizeChannelNotificationSettings().mode"), "chzzk");
  h.following[0].channel.personalData.following.notification = false;
  const resolved = h.run("resolveChannelNotifications(testFollowing, {mode:'custom',channelIds:['test-channel','not-followed']})");
  assert.equal(resolved.following[0].channel.personalData.following.notification, true);
  assert.equal(resolved.following.length, 1);
  assert.equal(h.following[0].channel.personalData.following.notification, false);
});

test("custom selection delivers new live events even when CHZZK notifications are off", async () => {
  const h = harness({ channelNotificationSettings: { mode: "custom", channelIds: ["test-channel"] } });
  h.following[0].channel.personalData.following.notification = false;
  await h.start();
  assert.deepEqual(h.emitted.map((n) => n.id), [idFor(NEW_START)]);
});

test("custom mode excludes unselected channels even when CHZZK notifications are on", async () => {
  const h = harness({ channelNotificationSettings: { mode: "custom", channelIds: [] } });
  await h.start();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 0);
});

test("channel OFF keeps choices and existing read history", async () => {
  const history = [{ id: "existing", type: "LIVE", timestamp: OLD_START, read: true }];
  const h = harness({
    channelNotificationSettings: { mode: "off", channelIds: ["test-channel"] },
    notificationHistory: history,
  });
  await h.start();
  assert.equal(h.emitted.length, 0);
  assert.deepEqual(h.store.notificationHistory, history);
  assert.deepEqual(h.store.channelNotificationSettings.channelIds, ["test-channel"]);
});

test("mode switches baseline ongoing broadcasts without replay and preserve choices", async () => {
  const h = harness();
  await h.check();
  await h.run("saveChannelNotificationSettings({mode:'custom',channelIds:['test-channel']})");
  await h.check();
  h.controls.now++;
  await h.run("saveChannelNotificationSettings({mode:'off',channelIds:['test-channel']})");
  await h.check();
  h.controls.now++;
  await h.run("saveChannelNotificationSettings({mode:'custom',channelIds:['test-channel']})");
  await h.check();
  assert.equal(h.emitted.length, 0);
  assert.deepEqual(h.store.channelNotificationSettings.channelIds, ["test-channel"]);
  h.detail.openDate = NEW_START;
  h.store.isLiveOffPaused = true;
  await h.check();
  assert.deepEqual(h.emitted.map((n) => n.id), [idFor(NEW_START)]);
});

test("adding another custom channel preserves the activation key of existing selections", async () => {
  const h = harness();
  await h.run("saveChannelNotificationSettings({mode:'custom',channelIds:['test-channel']})");
  await h.check();
  const key = h.store.liveStatus["test-channel"].notificationPolicyKey;
  h.controls.now++;
  await h.run("saveChannelNotificationSettings({mode:'custom',channelIds:['test-channel','another']})");
  await h.check();
  assert.equal(h.store.liveStatus["test-channel"].notificationPolicyKey, key);
  assert.equal(h.emitted.length, 0);
});

test("remove and re-add between checks changes the activation key without replaying old starts", async () => {
  const h = harness();
  await h.run("saveChannelNotificationSettings({mode:'custom',channelIds:['test-channel']})");
  await h.check();
  const key = h.store.liveStatus["test-channel"].notificationPolicyKey;
  h.controls.now++;
  await h.run("saveChannelNotificationSettings({mode:'custom',channelIds:[]})");
  h.controls.now++;
  await h.run("saveChannelNotificationSettings({mode:'custom',channelIds:['test-channel']})");
  await h.check();
  assert.notEqual(h.store.liveStatus["test-channel"].notificationPolicyKey, key);
  assert.equal(h.emitted.length, 0);
});

test("channel OFF leaves CHZZK lounge notifications under their own setting", async () => {
  const h = harness({ channelNotificationSettings: { mode: "off" } });
  h.run(`_nextTick = async () => 2;
    checkLoungePosts = async (s, paused) => {testLoungePaused=paused;return {newStatus:s||{},notifications:[]};}`);
  await h.check();
  assert.equal(h.run("testLoungePaused"), false);
});

test("settings channel list paginates, deduplicates and reports login errors", async () => {
  const h = harness();
  h.run(`
    fetchWithRetry = async url => ({json:async()=>({code:200,content:{totalPage:2,followingList:testFollowing}})});
  `);
  const channels = await h.run("getFollowingChannelsForSettings()");
  assert.equal(channels.length, 1);
  assert.equal(channels[0].id, "test-channel");
  h.run("fetchWithRetry = async () => ({json:async()=>({code:401})})");
  await assert.rejects(h.run("getFollowingChannelsForSettings()"), /로그인/);
});

function dateForChzzk(ms) {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((part, index) => index ? String(part).padStart(2, "0") : String(part)).join("");
}

test("community posts before activation are baselined; posts after activation are delivered", async () => {
  const h = harness();
  h.run(`testFollowing[0].channel.notificationEnabledAt=${NOW};
    getLatestCommunityPost=async()=>({commentId:1,content:'이전 글',attaches:[],createdDate:'${dateForChzzk(NOW - 1000)}'});`);
  const old = await h.run("realCheckers.checkCommunityPosts(testFollowing, {}, new Set(['test-channel']), false, false, false)");
  assert.equal(old.notifications.length, 0);
  h.run(`testPosts=${JSON.stringify(old.newStatus)};
    getLatestCommunityPost=async()=>({commentId:2,content:'새 글',attaches:[],createdDate:'${dateForChzzk(NOW + 1000)}'});`);
  const fresh = await h.run("realCheckers.checkCommunityPosts(testFollowing, testPosts, new Set(['test-channel']), false, false, false)");
  assert.equal(fresh.notifications.length, 1);
  assert.equal(fresh.notifications[0].commentId, 2);
});

test("disabling a channel does not delete its community history", async () => {
  const h = harness();
  h.run(`testPostHistory=[{id:'kept',type:'POST',channelId:'test-channel',commentId:1,timestamp:new Date().toISOString()}]`);
  const result = await h.run("realCheckers.checkCommunityPosts(testFollowing, {}, new Set(), false, false, false, testPostHistory)");
  assert.equal(result.deletedIds.length, 0);
});

test("video selection does not backfill uploads before activation", async () => {
  const h = harness({ firstInstallCutoffMs: NOW - 86400000 });
  h.run(`testFollowing[0].channel.notificationEnabledAt=${NOW};
    fetchWithRetry=async()=>({json:async()=>({code:200,content:{data:[
      {videoNo:1,videoTitle:'이전 영상',channel:testFollowing[0].channel,publishDateAt:${NOW - 1000},publishDate:new Date(${NOW - 1000}).toISOString()},
      {videoNo:2,videoTitle:'새 영상',channel:testFollowing[0].channel,publishDateAt:${NOW + 1000},publishDate:new Date(${NOW + 1000}).toISOString()}
    ]}})});`);
  const result = await h.run("realCheckers.checkUploadedVideos(testFollowing, {}, new Set(['test-channel']), [], new Set(), false, false, false)");
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0].videoNo, 2);
  assert.equal(result.newStatus["test-channel"].videoNo, 2);
});

test("party baseline does not backfill existing parties on later checks", async () => {
  const h = harness();
  h.run(`testFollowing[0].channel.party={partyNo:7};
    testPolicy=resolveChannelNotifications(testFollowing,{mode:'custom',channelIds:['test-channel']});
    fetchWithRetry=async()=>({json:async()=>({content:null})});
    fetchPartyDetails=async n=>({partyNo:n,partyName:'테스트 파티',memberCount:1});
    fetchAllPartyMembers=async()=>({host:{channelId:'host'},members:[],count:1});`);
  const first = await h.run("realCheckers.checkPartyStatus(testPolicy.following, new Map(), {}, {}, false, false, false, new Set(['test-channel']))");
  assert.equal(first.notifications.length, 0);
  h.run(`testPartyState=${JSON.stringify(first.newStatus)};`);
  const second = await h.run("realCheckers.checkPartyStatus(testPolicy.following, new Map(), testPartyState, {}, false, false, false, new Set(['test-channel']))");
  assert.equal(second.notifications.length, 0);
  h.run("testPolicy.following[0].channel.party.partyNo=8");
  const next = await h.run("realCheckers.checkPartyStatus(testPolicy.following, new Map(), testPartyState, {}, false, false, false, new Set(['test-channel']))");
  assert.equal(next.notifications.length, 1);
  assert.equal(next.notifications[0].partyNo, 8);
});

test("active predictions establish a baseline; the next prediction is delivered", async () => {
  const h = harness();
  h.run(`testPredictionId=1;
    testPolicy=resolveChannelNotifications(testFollowing,{mode:'custom',channelIds:['test-channel']});
    fetchPredictionSummary=async()=>({predictionId:testPredictionId,status:'ACTIVE'});
    fetchPredictionDetails=async()=>({predictionId:testPredictionId,status:'ACTIVE',predictionTitle:'승부예측',optionList:[]});`);
  const first = await h.run("realCheckers.checkPredictionStatus(testPolicy.following, {}, false, false, false, new Set(['test-channel']))");
  assert.equal(first.notifications.length, 0);
  assert.equal(first.newStatus["test-channel"].predictionId, 1);
  h.run(`testPredictionState=${JSON.stringify(first.newStatus)}`);
  const second = await h.run("realCheckers.checkPredictionStatus(testPolicy.following, testPredictionState, false, false, false, new Set(['test-channel']))");
  assert.equal(second.notifications.length, 0);
  h.run("testPredictionId=2");
  const next = await h.run("realCheckers.checkPredictionStatus(testPolicy.following, testPredictionState, false, false, false, new Set(['test-channel']))");
  assert.equal(next.notifications.length, 1);
  assert.equal(next.notifications[0].predictionId, 2);
});

test("saving channel settings waits for the current check to finish", async () => {
  const h = harness();
  h.run("isChecking=true");
  const saved = h.run("saveChannelNotificationSettings({mode:'off',channelIds:['test-channel']})");
  assert.equal(h.store.channelNotificationSettings, undefined);
  h.run("isChecking=false");
  await saved;
  assert.equal(h.store.channelNotificationSettings.mode, "off");
  assert.equal(h.run("isChecking"), false);
});

test("failed prediction baseline lookup retries without sending an old prediction", async () => {
  const h = harness();
  h.run(`testPolicy=resolveChannelNotifications(testFollowing,{mode:'custom',channelIds:['test-channel']});
    testPrevious={'test-channel':{predictionId:9,status:'ACTIVE',lastNotifiedStatus:'ACTIVE'}};
    fetchPredictionSummary=async()=>({predictionId:10,status:'ACTIVE'});
    fetchPredictionDetails=async()=>{throw new Error('404')};`);
  const failed = await h.run("realCheckers.checkPredictionStatus(testPolicy.following, testPrevious, false, false, false, new Set(['test-channel']))");
  assert.equal(failed.notifications.length, 0);
  assert.equal(failed.newStatus["test-channel"].notificationPolicyKey, undefined);
  h.run(`testPrevious=${JSON.stringify(failed.newStatus)};
    fetchPredictionDetails=async()=>({predictionId:10,status:'ACTIVE',optionList:[]});`);
  const recovered = await h.run("realCheckers.checkPredictionStatus(testPolicy.following, testPrevious, false, false, false, new Set(['test-channel']))");
  assert.equal(recovered.notifications.length, 0);
  assert.equal(recovered.newStatus["test-channel"].predictionId, 10);
});

test("failed party baseline keeps the previous key and retries silently", async () => {
  const h = harness();
  h.run(`testFollowing[0].channel.party={partyNo:7};
    testPolicy=resolveChannelNotifications(testFollowing,{mode:'custom',channelIds:['test-channel']});
    fetchWithRetry=async()=>({json:async()=>({content:null})});
    fetchPartyDetails=async()=>{throw new Error('HTTP 500')};`);
  const failed = await h.run("realCheckers.checkPartyStatus(testPolicy.following, new Map(), {}, {}, false, false, false, new Set(['test-channel']))");
  assert.equal(failed.notifications.length, 0);
  assert.equal(failed.newStatus["test-channel"], undefined);
});

test("custom selection delivers a broadcast that starts after saving but before the next check", async () => {
  const h = harness();
  h.following[0].channel.personalData.following.notification = false;
  await h.run("saveChannelNotificationSettings({mode:'custom',channelIds:['test-channel']})");
  h.detail.openDate = NEW_START;
  await h.check();
  assert.deepEqual(h.emitted.map((n) => n.id), [idFor(NEW_START)]);
});

test("bookmark refresh persists changed names and profile images, including unfollowed channels", async () => {
  const h = harness({ chzzkBookmarks: [{ channelId: "legacy", name: "이전 이름", image: "old.png", note: "preserve" }] });
  h.run("fetchChannelInfo=async()=>({channelName:'변경된 이름',channelImageUrl:'new.png'})");
  await h.run("refreshBookmarkMetadata(true)");
  assert.deepEqual(h.store.chzzkBookmarks, [{ channelId: "legacy", name: "변경된 이름", image: "new.png", note: "preserve" }]);
});

test("manual bookmark refresh bypasses metadata TTL and clears a removed profile image", async () => {
  const h = harness({
    chzzkBookmarks: [{ channelId: "legacy", name: "이전 이름", image: "old.png" }],
    bookmarkMetadataUpdatedAt: NOW,
  });
  h.run("testMetadataCalls=0;fetchChannelInfo=async()=>{testMetadataCalls++;return {channelName:'새 이름',channelImageUrl:null};}");
  await h.run("refreshBookmarkMetadata()");
  assert.equal(h.run("testMetadataCalls"), 0);
  await h.run("refreshBookmarkMetadata(true)");
  assert.equal(h.run("testMetadataCalls"), 1);
  assert.equal(h.store.chzzkBookmarks[0].name, "새 이름");
  assert.equal(h.store.chzzkBookmarks[0].image, "");
});

test("failed metadata lookups preserve saved bookmarks and successful channels still update", async () => {
  const h = harness({ chzzkBookmarks: [
    { channelId: "ok", name: "old", image: "old.png" },
    { channelId: "failed", name: "keep", image: "keep.png" },
  ] });
  h.run("fetchChannelInfo=async id=>{if(id==='failed')throw new Error('HTTP 500');return {channelName:'new',channelImageUrl:'new.png'};}");
  await h.run("refreshBookmarkMetadata(true)");
  assert.equal(h.store.chzzkBookmarks[0].name, "new");
  assert.deepEqual(h.store.chzzkBookmarks[1], { channelId: "failed", name: "keep", image: "keep.png" });
});

test("metadata returning after a bookmark deletion cannot resurrect it", async () => {
  const h = harness({ chzzkBookmarks: [{ channelId: "legacy", name: "old" }] });
  h.run(`testMetadataStarted=new Promise(resolve=>testSignalStarted=resolve);
    fetchChannelInfo=async()=>{testSignalStarted();return new Promise(resolve=>testReleaseMetadata=resolve);}`);
  const pending = h.run("refreshBookmarkMetadata(true)");
  await h.run("testMetadataStarted");
  await h.run("mutateBookmarks(()=>[])");
  h.run("testReleaseMetadata({channelName:'new',channelImageUrl:'new.png'})");
  await pending;
  assert.deepEqual(h.store.chzzkBookmarks, []);
});

test("metadata returning after an addition preserves the newly added bookmark", async () => {
  const h = harness({ chzzkBookmarks: [{ channelId: "legacy", name: "old" }] });
  h.run(`testMetadataStarted=new Promise(resolve=>testSignalStarted=resolve);
    fetchChannelInfo=async()=>{testSignalStarted();return new Promise(resolve=>testReleaseMetadata=resolve);}`);
  const pending = h.run("refreshBookmarkMetadata(true)");
  await h.run("testMetadataStarted");
  await h.run("mutateBookmarks(current=>[...current,{channelId:'added',name:'added'}])");
  h.run("testReleaseMetadata({channelName:'new',channelImageUrl:'new.png'})");
  await pending;
  assert.deepEqual(h.store.chzzkBookmarks.map((bookmark) => bookmark.channelId), ["legacy", "added"]);
  assert.equal(h.store.chzzkBookmarks[1].name, "added");
});

test("bookmark selection deduplicates and keeps selected legacy channels independently of notification settings", async () => {
  const settings = { mode: "off", channelIds: ["notification-only"] };
  const h = harness({
    channelNotificationSettings: settings,
    chzzkBookmarks: [{ channelId: "legacy", name: "이전 북마크", image: "legacy.png" }],
  });
  await h.run("saveBookmarkSelection(['legacy','test-channel','test-channel'])");
  assert.deepEqual(h.store.chzzkBookmarks.map((bookmark) => bookmark.channelId), ["legacy", "test-channel"]);
  assert.equal(h.store.chzzkBookmarks[1].name, "테스트");
  assert.deepEqual(h.store.channelNotificationSettings, settings);
});

test("bookmark feature OFF rejects selection changes without deleting saved channels", async () => {
  const bookmarks = [{ channelId: "legacy", name: "keep" }];
  const h = harness({ isBookmarkEnabled: false, chzzkBookmarks: bookmarks });
  await assert.rejects(h.run("saveBookmarkSelection([])"), /북마크 기능/);
  assert.deepEqual(h.store.chzzkBookmarks, bookmarks);
});

test("clearing all bookmark selections works without network access", async () => {
  const h = harness({ chzzkBookmarks: [{ channelId: "legacy", name: "old" }] });
  h.run("fetchWithRetry=async()=>{throw new Error('network unavailable')}");
  await h.run("saveBookmarkSelection([])");
  assert.deepEqual(h.store.chzzkBookmarks, []);
});

test("unknown non-followed channels cannot be added as new bookmarks", async () => {
  const h = harness({ chzzkBookmarks: [{ channelId: "legacy", name: "keep" }] });
  await assert.rejects(h.run("saveBookmarkSelection(['unknown'])"), /팔로잉 목록/);
  assert.equal(h.store.chzzkBookmarks[0].channelId, "legacy");
});

test("regular following checks synchronize bookmark names without a popup refresh", async () => {
  const h = harness({ chzzkBookmarks: [{ channelId: "test-channel", name: "old", image: "old.png" }] });
  h.following[0].channel.channelImageUrl = "new.png";
  await h.check();
  assert.equal(h.store.chzzkBookmarks[0].name, "테스트");
  assert.equal(h.store.chzzkBookmarks[0].image, "new.png");
});

// 최초 설치의 전체 점검과 개별 API의 실패/재시도를 실제 처리 함수로 검증한다.
test("a community lookup that first fails never replays pre-install posts on retry", async () => {
  const h = harness({ firstInstallCutoffMs: NOW, suppressInitialNotifications: true });
  h.run(`checkCommunityPosts=realCheckers.checkCommunityPosts;
    _nextTick=async()=>0;
    testLatestPost=null;getLatestCommunityPost=async()=>testLatestPost;`);
  await h.check();
  assert.equal(h.store.suppressInitialNotifications, false);
  h.run(`testLatestPost={commentId:1,content:'설치 전 글',attaches:[],createdDate:'${dateForChzzk(NOW - 3600000)}'}`);
  await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 0);
  assert.equal(h.store.postStatus['test-channel'].id, 1);
});

test("the first check delivers broadcasts, posts and videos created after install", async () => {
  const h = harness({ firstInstallCutoffMs: NOW, suppressInitialNotifications: true });
  h.detail.openDate = NEW_START;
  h.controls.now = NOW + 2000;
  h.run(`checkCommunityPosts=realCheckers.checkCommunityPosts;
    getLatestCommunityPost=async()=>({commentId:2,content:'설치 후 글',attaches:[],createdDate:'${dateForChzzk(NOW + 1000)}'});
    checkUploadedVideos=realCheckers.checkUploadedVideos;
    testOriginalFetch=fetchWithRetry;
    fetchWithRetry=async url=>url.includes('/videos?')
      ? {json:async()=>({code:200,content:{data:[{videoNo:1,videoTitle:'설치 후 영상',channel:testFollowing[0].channel,publishDateAt:${NOW + 1000},publishDate:'${NEW_START}'}]}})}
      : testOriginalFetch(url);`);
  await h.check();
  assert(h.emitted.some((item) => item.id === idFor(NEW_START)));
  assert(h.store.notificationHistory.some((item) => item.type === 'POST' && item.commentId === 2));
  assert(h.store.notificationHistory.some((item) => item.type === 'LIVE'));
  assert(h.store.notificationHistory.some((item) => item.type === 'VIDEO'));
  await h.check();
  assert.equal(h.emitted.filter((item) => item.id === idFor(NEW_START)).length, 1);
});

test("default CHZZK mode baselines the first successfully fetched prediction after an error", async () => {
  const h = harness({ firstInstallCutoffMs: NOW, suppressInitialNotifications: true });
  h.run(`checkPredictionStatus=realCheckers.checkPredictionStatus;
    fetchPredictionSummary=async()=>{throw new Error('temporary failure')};`);
  await h.check();
  h.run(`fetchPredictionSummary=async()=>({predictionId:1,status:'ACTIVE'});
    fetchPredictionDetails=async()=>({predictionId:1,status:'ACTIVE',predictionTitle:'설치 전 예측',optionList:[]});`);
  await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.notificationHistory.length, 0);
  assert.equal(h.store.predictionStatus['test-channel'].predictionId, 1);
});

test("default CHZZK mode baselines a party first found after the initial check", async () => {
  const h = harness();
  h.run(`testFollowing[0].channel.party={partyNo:7};
    testPolicy=resolveChannelNotifications(testFollowing);
    fetchWithRetry=async()=>({json:async()=>({content:null})});
    fetchPartyDetails=async n=>({partyNo:n,partyName:'설치 전 파티',memberCount:1});
    fetchAllPartyMembers=async()=>({host:{channelId:'host'},members:[],count:1});`);
  const first = await h.run("realCheckers.checkPartyStatus(testPolicy.following,new Map(),{},{},false,false,false,new Set(['test-channel']))");
  assert.equal(first.notifications.length, 0);
  h.run(`testPartyState=${JSON.stringify(first.newStatus)};testPolicy.following[0].channel.party.partyNo=8;`);
  const next = await h.run("realCheckers.checkPartyStatus(testPolicy.following,new Map(),testPartyState,{},false,false,false,new Set(['test-channel']))");
  assert.equal(next.notifications.length, 1);
});

test("a delayed first lounge lookup excludes posts before installation", async () => {
  const h = harness();
  h.run(`getLatestLoungePost=async board=>board===1?{boardId:1,feedId:1,timestamp:'${dateForChzzk(NOW - 1000)}',title:'설치 전 소식'}:null;`);
  const old = await h.run(`realCheckers.checkLoungePosts({},false,false,false,${NOW})`);
  assert.equal(old.notifications.length, 0);
  h.run(`testLoungeState=${JSON.stringify(old.newStatus)};
    getLatestLoungePost=async board=>board===1?{boardId:1,feedId:2,timestamp:'${dateForChzzk(NOW + 1000)}',title:'설치 후 소식'}:null;`);
  const fresh = await h.run(`realCheckers.checkLoungePosts(testLoungeState,false,false,false,${NOW})`);
  assert.equal(fresh.notifications.length, 1);
});

test("the first successful banner snapshot is silent even after a failed lookup", async () => {
  const h = harness();
  h.run("fetchWithRetry=async()=>{throw new Error('temporary failure')}");
  const failed = await h.run("realCheckers.checkBanners(undefined,false,false,false)");
  h.run(`testSeenBanners=${JSON.stringify(failed.newStatus)};
    testBanners=[{title:'기존 배너',imageUrl:'old.png',scheduledDate:'2026-11-16'}];
    fetchWithRetry=async()=>({json:async()=>({code:200,content:{banners:testBanners}})});`);
  const first = await h.run("realCheckers.checkBanners(testSeenBanners,false,false,false)");
  assert.equal(first.notifications.length, 0);
  h.run(`testSeenBanners=${JSON.stringify(first.newStatus)};
    testBanners.push({title:'새 배너',imageUrl:'new.png',scheduledDate:'2026-11-17'});`);
  const next = await h.run("realCheckers.checkBanners(testSeenBanners,false,false,false)");
  assert.equal(next.notifications.length, 1);
});

test("sound defaults to OFF without overriding an explicit saved preference", async () => {
  const h = harness();
  assert.equal((await h.run('realCheckers.getSoundGlobal()')).enabled, false);
  h.store.soundGlobal = { enabled: true, volume: 0.7 };
  const enabled = await h.run('realCheckers.getSoundGlobal()');
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.volume, 0.7);
  h.run("testSoundPlays=0;ensureOffscreenDocument=async()=>{testSoundPlays++;return false}");
  delete h.store.soundGlobal;
  await h.run("realCheckers.playSoundFor('live')");
  assert.equal(h.run('testSoundPlays'), 0);
});

test("installation writes its cutoff before creating polling alarms", async () => {
  const h = harness();
  h.run(`fetchBalancesNow=async()=>({arr:[]});ensureCatchupSchedule=async()=>{};
    ensureTodayOpeningSnapshotBG=async()=>{};ensureDailyOpeningAlarm=()=>{};
    cleanupOpeningSnapshots=async()=>{};checkInitialLoginStatus=async()=>{};`);
  await h.install();
  assert.equal(h.store.firstInstallCutoffMs, NOW);
  assert(h.alarmWrites.every((alarm) => alarm.cutoff === NOW));
});

test("install cutoff does not replay a current broadcast on channels followed later", async () => {
  const h = harness({ firstInstallCutoffMs: NOW - 86400000, suppressInitialNotifications: true });
  h.following[0].streamer.openLive = false;
  await h.check();
  const newFollowing = structuredClone(h.following[0]);
  newFollowing.channel.channelId = 'newly-followed';
  newFollowing.streamer.openLive = true;
  h.following.push(newFollowing);
  await h.check();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.store.liveStatus['newly-followed'].lastSeenOpenDate, OLD_START);
});

test("an initial live lookup can retry after first sync and deliver a post-install broadcast once", async () => {
  const h = harness({ firstInstallCutoffMs: NOW, suppressInitialNotifications: true });
  h.run("fetchLiveDetail=async()=>null");
  await h.check();
  assert.equal(h.store.suppressInitialNotifications, false);
  h.detail.openDate = NEW_START;
  h.run("fetchLiveDetail=async()=>({...testDetail})");
  await h.check();
  await h.check();
  assert.deepEqual(h.emitted.map((item) => item.id), [idFor(NEW_START)]);
});

test("sound settings UI uses the same default OFF and retains a saved ON choice", async () => {
  const soundSource = popupSource.slice(popupSource.indexOf('const DEFAULT_SOUND_GLOBAL ='), popupSource.indexOf('async function saveSoundGlobal('));
  let saved;
  const ctx = vm.createContext({ chrome: { storage: { local: { get: async () => ({ soundGlobal: saved }) } } } });
  vm.runInContext(soundSource, ctx);
  assert.equal((await ctx.loadSoundGlobal()).enabled, false);
  saved = { enabled: true, volume: 0.8 };
  assert.equal((await ctx.loadSoundGlobal()).enabled, true);
  assert.equal((await ctx.loadSoundGlobal()).volume, 0.8);
});

test("updating the extension retains its install cutoff and explicit sound choice", async () => {
  const h = harness({ firstInstallCutoffMs: NOW - 86400000, soundGlobal: { enabled: true, volume: 0.4 } });
  h.run(`fetchBalancesNow=async()=>({arr:[]});ensureCatchupSchedule=async()=>{};
    ensureTodayOpeningSnapshotBG=async()=>{};ensureDailyOpeningAlarm=()=>{};
    cleanupOpeningSnapshots=async()=>{};checkInitialLoginStatus=async()=>{};
    showUpdateBannerInOpenTabs=async()=>{};`);
  await h.install('update');
  assert.equal(h.store.firstInstallCutoffMs, NOW - 86400000);
  assert.equal(h.store.soundGlobal.enabled, true);
});

test("the first gift lookup skips pre-install receipts and sends post-install receipts", async () => {
  const h = harness();
  const historyDate = (offset) => new Date(NOW + offset).toISOString().slice(0, 19).replace('T', ' ');
  // parseChzzkYmdt interprets CHZZK strings as KST, so supply explicit local KST values.
  const kstHistoryDate = (offset) => historyDate(offset + 9 * 3600000);
  h.run(`testGifts=[
    {historyId:1,historyStatus:'COMPLETED',channelId:'test-channel',channelName:'테스트',historyDate:'${kstHistoryDate(-1000)}'},
    {historyId:2,historyStatus:'COMPLETED',channelId:'test-channel',channelName:'테스트',historyDate:'${kstHistoryDate(1000)}'}
  ];fetchWithRetry=async url=>({json:async()=>({code:200,content:url.includes('receive-history')?{data:testGifts}:[]})});`);
  const result = await h.run(`realCheckers.checkSubscriptionGiftNotifications({firstInstallCutoffMs:${NOW}})`);
  assert.deepEqual(Array.from(result.notifications, (item) => item.historyId), ['2']);
});

test("an existing gift expiration reminder is baselined on first lookup and future reminders still work", async () => {
  const h = harness();
  h.run(`testSubscriptions=[{isGift:true,channelId:'test-channel',channelName:'테스트',nextPublishYmdt:'2026-11-18 12:00:00',tierNo:1}];
    fetchWithRetry=async url=>({json:async()=>({code:200,content:url.includes('receive-history')?{data:[]}:testSubscriptions})});`);
  const first = await h.run('realCheckers.checkSubscriptionGiftNotifications()');
  assert.equal(first.notifications.length, 0);
  assert.equal(first.newStatus.expirationNotifiedIds.length, 1);
  h.controls.now += 86400000;
  h.run("testSubscriptions[0].nextPublishYmdt='2026-11-19 12:00:00'");
  const next = await h.run('realCheckers.checkSubscriptionGiftNotifications()');
  assert.equal(next.notifications.length, 1);
  assert.equal(next.notifications[0].type, 'SUBSCRIPTION_GIFT_EXPIRING');
});

// Firefox notifications 스키마에 없는 속성이 있으면 create가 거부되는 동작을 흉내 낸다.
function useFirefoxNotifications(h) {
  h.run(`
    chrome.runtime.getURL = (p = '') => 'moz-extension://test-id/' + p;
    const allowedNotificationKeys = new Set(['type','iconUrl','appIconMaskUrl','title','message',
      'contextMessage','priority','eventTime','imageUrl','items','progress','isClickable']);
    const recordNotification = chrome.notifications.create;
    chrome.notifications.create = (id, options, callback) => {
      for (const key of Object.keys(options)) {
        if (!allowedNotificationKeys.has(key)) {
          throw new Error('Type error for parameter options (Unexpected property "' + key + '") for notifications.create.');
        }
      }
      return recordNotification(id, options, callback);
    };
  `);
}

test("Firefox drops Chrome-only notification options so live starts are delivered", async () => {
  const h = harness();
  useFirefoxNotifications(h);
  await h.start();
  assert.deepEqual(h.emitted.map((n) => n.id), [idFor(NEW_START)]);
  assert.equal("requireInteraction" in h.emitted[0].options, false);
  assert.equal("silent" in h.emitted[0].options, false);
  assert.equal(h.emitted[0].options.title.includes("라이브 시작"), true);
});

test("Firefox delivers in-live change alerts without aborting the check", async () => {
  const h = harness();
  useFirefoxNotifications(h);
  await h.check();
  h.detail.liveCategoryValue = "새 게임";
  await h.check();
  assert.equal(h.emitted.length, 1);
  assert.equal("silent" in h.emitted[0].options, false);
  assert.equal(h.store.notificationHistory.length, 1);
});

test("Chrome keeps requireInteraction and silent options", async () => {
  const h = harness();
  await h.start();
  assert.equal(h.emitted[0].options.requireInteraction, false);
  assert.equal(h.emitted[0].options.silent, true);
});

test("a failing browser notification never throws into the caller", () => {
  const h = harness();
  h.run("chrome.notifications.create = () => { throw new Error('boom'); }; testCallbackCalled = false;");
  h.run("createBrowserNotification('x', {type:'basic',title:'t',message:'m'}, () => { testCallbackCalled = true; })");
  assert.equal(h.run("testCallbackCalled"), true);
  assert.doesNotThrow(() => h.run("createBrowserNotification('y', {type:'basic',title:'t',message:'m'})"));
});

// Chrome(offscreen 메시지)과 Firefox(Audio 직접 재생) 어느 쪽이든 재생된 파일을 기록한다.
function useSoundRecorder(h) {
  h.run(`
    testPlayed = [];
    chrome.runtime.getURL = (p = '') => 'chrome-extension://test-id/' + p;
    chrome.runtime.sendMessage = async (m) => { testPlayed.push(m.file); };
    chrome.offscreen = { hasDocument: async () => true };
    testAudios = [];
    Audio = class {
      constructor(url) { this.url = url; this.paused = true; this.ended = false; testAudios.push(this); }
      async play() { this.paused = false; testPlayed.push(this.url.replace('chrome-extension://test-id/', '')); }
      pause() { this.paused = true; }
    };
    finishAudios = () => testAudios.forEach((a) => { a.paused = true; a.ended = true; });
  `);
  return () => Array.from(h.run("testPlayed"));
}

test("simultaneous alerts play only the first sound; later alerts sound again", async () => {
  const h = harness({ soundGlobal: { enabled: true, volume: 1 } });
  const played = useSoundRecorder(h);
  await h.run("Promise.all(['live','category','video'].map((k) => realCheckers.playSoundFor(k)))");
  assert.deepEqual(played(), ["sounds/notification_1.wav"]);
  h.run("finishAudios()");
  h.controls.now += 2999;
  await h.run("realCheckers.playSoundFor('live')");
  assert.equal(played().length, 1);
  h.controls.now += 1;
  await h.run("realCheckers.playSoundFor('category')");
  assert.deepEqual(played(), ["sounds/notification_1.wav", "sounds/notification_3.wav"]);
});

test("a disabled sound does not silence the next enabled one", async () => {
  const h = harness({
    soundGlobal: { enabled: true, volume: 1 },
    soundSettings: { category: { enabled: false } },
  });
  const played = useSoundRecorder(h);
  await h.run("realCheckers.playSoundFor('category')");
  await h.run("realCheckers.playSoundFor('live')");
  assert.deepEqual(played(), ["sounds/notification_1.wav"]);
});

test("offscreen playback skips alerts while a sound is playing but previews still interrupt", async () => {
  const played = [];
  const audios = [];
  let listener;
  class FakeAudio {
    constructor(url) { this.url = url; this.paused = true; this.ended = false; audios.push(this); }
    async play() { this.paused = false; this.ended = false; played.push(this.url); }
    pause() { this.paused = true; }
  }
  const node = { connect: (next) => next, gain: { value: 1 } };
  const ctx = vm.createContext({
    console, Audio: FakeAudio, setTimeout: () => 0, clearTimeout() {},
    self: { AudioContext: class { createMediaElementSource() { return node; } createGain() { return node; } } },
    chrome: { runtime: { getURL: (p) => p, onMessage: { addListener(fn) { listener = fn; } } } },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../offscreen.js"), "utf8"), ctx);
  const send = async (type, file) => {
    listener({ type, file, volume: 1 });
    await new Promise((resolve) => setImmediate(resolve));
  };
  await send("OFFSCREEN_PLAY", "long.mp3");
  await send("OFFSCREEN_PLAY", "second.wav");
  assert.deepEqual(played, ["long.mp3"]);
  await send("OFFSCREEN_PREVIEW", "preview.wav");
  assert.deepEqual(played, ["long.mp3", "preview.wav"]);
  assert.equal(audios[0].paused, true);
  audios[1].paused = true;
  audios[1].ended = true;
  await send("OFFSCREEN_PLAY", "second.wav");
  assert.deepEqual(played, ["long.mp3", "preview.wav", "second.wav"]);
});

test("Firefox skips alerts while a long sound is still playing", async () => {
  const h = harness({ soundGlobal: { enabled: true, volume: 1 } });
  const played = useSoundRecorder(h);
  await h.run("realCheckers.playSoundFor('prediction')");
  h.controls.now += 5000;
  await h.run("realCheckers.playSoundFor('live')");
  assert.deepEqual(played(), ["sounds/notification_16.mp3"]);
  h.run("finishAudios()");
  await h.run("realCheckers.playSoundFor('live')");
  assert.deepEqual(played(), ["sounds/notification_16.mp3", "sounds/notification_1.wav"]);
});

test("Chrome plays alert sounds through the offscreen document", async () => {
  const messages = [];
  const h = harness({ soundGlobal: { enabled: true, volume: 1 } }, {
    offscreen: { hasDocument: async () => true, createDocument: async () => {} },
  });
  useSoundRecorder(h);
  h.run("chrome.runtime.sendMessage = async (m) => { testMessages.push(m.type); }; testMessages = [];");
  await h.run("realCheckers.playSoundFor('live')");
  messages.push(...h.run("testMessages"));
  assert.deepEqual(messages, ["OFFSCREEN_PLAY"]);
  assert.equal(h.run("testAudios.length"), 0);
});

// 백그라운드 요청은 401, 치지직 탭을 통한 요청은 200으로 응답하게 한다.
function useUnauthorizedFetch(h, origin) {
  h.run(`
    chrome.runtime.getURL = (p = '') => '${origin}://test-id/' + p;
    testFetchOptions = []; testTabFetches = 0;
    fetch = async (url, options) => { testFetchOptions.push(options); return new Response('', { status: 401 }); };
    chrome.tabs = {
      query: (q, cb) => cb([{ id: 1 }]),
      sendMessage: (id, message, cb) => { testTabFetches++; cb({ ok: true, status: 200, statusText: 'OK', body: '{"code":200}' }); },
    };
  `);
  return h.run("realCheckers.fetchWithRetry('https://api.chzzk.naver.com/service/v1/test')");
}

test("Firefox retries unauthorized requests through an open CHZZK tab", async () => {
  const h = harness();
  const res = await useUnauthorizedFetch(h, "moz-extension");
  assert.equal((await res.json()).code, 200);
  assert.equal(h.run("testFetchOptions[0].credentials"), "include");
});

test("Chrome never routes requests through CHZZK tabs", async () => {
  const h = harness();
  await assert.rejects(useUnauthorizedFetch(h, "chrome-extension"));
  assert.equal(h.run("testTabFetches"), 0);
  assert.equal(h.run("'credentials' in testFetchOptions[0]"), false);
});
