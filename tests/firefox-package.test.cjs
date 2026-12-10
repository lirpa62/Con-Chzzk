const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { toFirefoxManifest, FIREFOX_EXCLUDED_FILES } = require("../scripts/firefox-manifest.cjs");

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../manifest.json"), "utf8"));

test("Firefox manifest runs background.js as an event page instead of a service worker", () => {
  const firefox = toFirefoxManifest(manifest);
  assert.deepEqual(firefox.background, { scripts: ["background.js"] });
});

test("Firefox manifest keeps the published AMO id and data collection declaration", () => {
  const { gecko } = toFirefoxManifest(manifest).browser_specific_settings;
  assert.equal(gecko.id, "@con-chzzk.lirpa");
  assert.deepEqual(gecko.data_collection_permissions, { required: ["none"] });
});

test("Firefox manifest drops offscreen and keeps every other permission", () => {
  const firefox = toFirefoxManifest(manifest);
  assert.deepEqual(firefox.permissions, manifest.permissions.filter((p) => p !== "offscreen"));
  assert.deepEqual(firefox.host_permissions, manifest.host_permissions);
  assert.deepEqual(FIREFOX_EXCLUDED_FILES, ["offscreen.html", "offscreen.js"]);
});

test("the source Chrome manifest is not modified", () => {
  const before = structuredClone(manifest);
  toFirefoxManifest(manifest);
  assert.deepEqual(manifest, before);
  assert.equal(manifest.background.service_worker, "background.js");
});
