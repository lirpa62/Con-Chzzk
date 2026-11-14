const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const source = fs.readFileSync(path.join(__dirname, "../background.js"), "utf8");
const windowSource = source.slice(
  source.indexOf("let channelPickerWindowQueue ="),
  source.indexOf("chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {"),
);
const urlFor = (purpose) => `chrome-extension://test/popup/channel-picker.html?purpose=${purpose}`;

function harness(initial = [], initialSession = {}) {
  const windows = structuredClone(initial);
  const session = structuredClone(initialSession);
  const created = [];
  const updated = [];
  const opened = [];
  const controls = { failCreate: false, failFocus: false, closeOnFocus: false, failOpenPopup: false };
  let nextId = 100;
  const ctx = vm.createContext({
    chrome: {
      runtime: { getURL: (value) => `chrome-extension://test/${value}` },
      storage: { session: {
        async get(key) { return { [key]: structuredClone(session[key]) }; },
        async set(patch) { Object.assign(session, structuredClone(patch)); },
        async remove(key) { delete session[key]; },
      } },
      action: { async openPopup(options) {
        if (controls.failOpenPopup) throw new Error("popup failed");
        opened.push(structuredClone(options));
      } },
      windows: {
        onRemoved: { addListener() {} },
        async getAll() { return structuredClone(windows); },
        async get(id) {
          const window = windows.find((item) => item.id === id);
          if (!window) throw new Error("window missing");
          return structuredClone(window);
        },
        async create(options) {
          if (controls.failCreate) throw new Error("create failed");
          created.push(structuredClone(options));
          const result = { id: nextId++, state: "normal", tabs: [{ url: options.url }] };
          windows.push(result);
          return result;
        },
        async update(id, options) {
          if (controls.closeOnFocus) {
            windows.splice(windows.findIndex((window) => window.id === id), 1);
            controls.closeOnFocus = false;
            throw new Error("window closed");
          }
          if (controls.failFocus) throw new Error("focus failed");
          updated.push({ id, ...structuredClone(options) });
        },
      },
    },
  });
  vm.runInContext(windowSource, ctx);
  return {
    windows, session, created, updated, opened, controls,
    open: (purpose, returnTo) => ctx.openFollowingChannelPickerWindow(purpose, returnTo),
    close: (id) => {
      const index = windows.findIndex((window) => window.id === id);
      if (index >= 0) windows.splice(index, 1);
      return ctx.restorePopupAfterPickerClosed(id);
    },
  };
}

test("concurrent requests share one initially wide window", async () => {
  const h = harness();
  const ids = await Promise.all(Array.from({ length: 8 }, () => h.open("notifications")));
  assert.equal(new Set(ids).size, 1);
  assert.equal(h.created.length, 1);
  assert.deepEqual(h.created[0], { url: urlFor("notifications"), type: "popup", width: 780, height: 650, focused: true });
  assert.equal(h.updated.length, 7);
});

test("an existing minimized selection window is restored without reloading edits", async () => {
  const h = harness([{ id: 8, state: "minimized", tabs: [{ url: urlFor("bookmarks") }] }]);
  assert.equal(await h.open("bookmarks"), 8);
  assert.deepEqual(h.updated, [{ id: 8, focused: true, state: "normal" }]);
  assert.equal(h.created.length, 0);
});

test("pending navigation is reused and different purposes keep separate selections", async () => {
  const h = harness([{ id: 8, state: "normal", tabs: [{ url: "about:blank", pendingUrl: urlFor("notifications") }] }]);
  assert.equal(await h.open("notifications"), 8);
  assert.notEqual(await h.open("bookmarks"), 8);
  assert.equal(h.created.length, 1);
  assert.deepEqual(h.updated, [{ id: 8, focused: true }]);
});

test("a window closed between lookup and focus is recreated", async () => {
  const h = harness([{ id: 8, tabs: [{ url: urlFor("notifications") }] }]);
  h.controls.closeOnFocus = true;
  assert.notEqual(await h.open("notifications"), 8);
  assert.equal(h.created.length, 1);
});

test("focus errors do not duplicate an existing selection window", async () => {
  const h = harness([{ id: 8, tabs: [{ url: urlFor("notifications") }] }]);
  h.controls.failFocus = true;
  await assert.rejects(h.open("notifications"), /focus failed/);
  assert.equal(h.created.length, 0);
});

test("a failed open does not block later requests", async () => {
  const h = harness();
  h.controls.failCreate = true;
  await assert.rejects(h.open("notifications"), /create failed/);
  h.controls.failCreate = false;
  await h.open("notifications");
  assert.equal(h.created.length, 1);
});

test("invalid purposes cannot open windows", async () => {
  const h = harness();
  await assert.rejects(h.open("other"), /올바르지 않은/);
  assert.equal(h.created.length, 0);
});

const returnTo = { windowId: 2, view: "bookmarks", filter: "VIDEO", scrollTop: 720, renderedCount: 200 };
const parent = { id: 2, type: "normal", state: "normal", tabs: [] };

test("closing a picker reopens the popup in its original browser window with the previous view", async () => {
  const h = harness([parent]);
  const id = await h.open("bookmarks", returnTo);
  assert.deepEqual(h.session[`channelPickerReturn:${id}`], returnTo);
  await h.close(id);
  assert.deepEqual(h.opened, [{ windowId: 2 }]);
  assert.equal(h.session[`channelPickerReturn:${id}`], undefined);
  const resume = h.session["popupResume:2"];
  assert.deepEqual({ ...resume, createdAt: undefined }, { ...returnTo, createdAt: undefined });
  assert.equal(typeof resume.createdAt, "number");
  await h.close(id);
  assert.equal(h.opened.length, 1);
});

test("window close restoration survives service worker restart", async () => {
  const before = harness([parent]);
  const id = await before.open("notifications", returnTo);
  const after = harness(before.windows, before.session);
  await after.close(id);
  assert.deepEqual(after.opened, [{ windowId: 2 }]);
});

test("closing an unrelated window never opens the popup", async () => {
  const h = harness([parent]);
  await h.close(999);
  assert.equal(h.opened.length, 0);
});

test("if the original browser window has closed the picker does not open a popup elsewhere", async () => {
  const h = harness([parent]);
  const id = await h.open("notifications", returnTo);
  await h.close(parent.id);
  await h.close(id);
  assert.equal(h.opened.length, 0);
  assert.equal(h.session[`channelPickerReturn:${id}`], undefined);
});

test("failed popup restoration clears its resume state and does not block later opens", async () => {
  const h = harness([parent]);
  const id = await h.open("notifications", returnTo);
  h.controls.failOpenPopup = true;
  await h.close(id);
  assert.equal(h.session["popupResume:2"], undefined);
  h.controls.failOpenPopup = false;
  const next = await h.open("notifications", returnTo);
  await h.close(next);
  assert.deepEqual(h.opened, [{ windowId: 2 }]);
});
