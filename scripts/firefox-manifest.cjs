#!/usr/bin/env node
// Chrome용 manifest.json을 Firefox(AMO) 배포용 manifest로 변환한다.
//  - Firefox MV3는 background.service_worker를 실행하지 않으므로 background.scripts로 바꾼다.
//  - Firefox에 없는 offscreen 권한/파일을 뺀다. (사운드는 background.js에서 직접 재생)
//  - AMO에 등록된 기존 ID를 유지해야 설치된 사용자에게 업데이트가 이어진다.
// 사용법: node scripts/firefox-manifest.cjs <manifest.json> > <output>
const fs = require("node:fs");

const FIREFOX_ADDON_ID = "@con-chzzk.lirpa";
const FIREFOX_UNSUPPORTED_PERMISSIONS = new Set(["offscreen"]);
const FIREFOX_EXCLUDED_FILES = ["offscreen.html", "offscreen.js"];

function toFirefoxManifest(manifest) {
  const next = structuredClone(manifest);
  const backgroundScript = manifest.background?.service_worker || "background.js";
  next.background = { scripts: [backgroundScript] };
  next.permissions = (manifest.permissions || []).filter(
    (permission) => !FIREFOX_UNSUPPORTED_PERMISSIONS.has(permission),
  );
  const gecko = manifest.browser_specific_settings?.gecko || {};
  next.browser_specific_settings = {
    ...manifest.browser_specific_settings,
    gecko: {
      ...gecko,
      id: FIREFOX_ADDON_ID,
      data_collection_permissions: gecko.data_collection_permissions || { required: ["none"] },
    },
  };
  return next;
}

if (require.main === module) {
  const input = process.argv[2] || "manifest.json";
  const manifest = JSON.parse(fs.readFileSync(input, "utf8"));
  process.stdout.write(`${JSON.stringify(toFirefoxManifest(manifest), null, 2)}\n`);
}

module.exports = { toFirefoxManifest, FIREFOX_ADDON_ID, FIREFOX_EXCLUDED_FILES };
