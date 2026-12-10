#!/usr/bin/env bash
# 사용법: scripts/package-store.sh [chrome|firefox]   (기본값: chrome)
#  - dist/<target>/ 에 압축 전 폴더를 만들고 (Firefox는 about:debugging에서 바로 로드 가능)
#  - dist/Con-Chzzk-v<버전>[-firefox].zip 으로 압축한다.
set -euo pipefail

TARGET="${1:-chrome}"
if [[ "${TARGET}" != "chrome" && "${TARGET}" != "firefox" ]]; then
  printf 'Unknown target: %s (use chrome or firefox)\n' "${TARGET}" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${ROOT_DIR}/dist"
STAGE_DIR="${DIST_DIR}/${TARGET}"
VERSION="$(node -p 'require(process.argv[1]).version' "${ROOT_DIR}/manifest.json")"
ZIP_SUFFIX=""
[[ "${TARGET}" == "firefox" ]] && ZIP_SUFFIX="-firefox"
ZIP_NAME="Con-Chzzk-v${VERSION}${ZIP_SUFFIX}.zip"
ZIP_PATH="${DIST_DIR}/${ZIP_NAME}"

INCLUDE_PATHS=(
  "manifest.json"
  "background.js"
  "content.js"
  "profile-power.js"
  "offscreen.html"
  "offscreen.js"
  "logpower-popup.css"
  "popup"
  "fonts"
  "sounds"
  "svg_texture"
  "icon_16.png"
  "icon_48.png"
  "icon_128.png"
  "icon_disabled.png"
  "hide_thumbnail.png"
  "thumbnail.gif"
)

cd "${ROOT_DIR}"

missing=()
for path in "${INCLUDE_PATHS[@]}"; do
  if [[ ! -e "${path}" ]]; then
    missing+=("${path}")
  fi
done

if (( ${#missing[@]} > 0 )); then
  printf 'Missing required package files:\n' >&2
  printf '  - %s\n' "${missing[@]}" >&2
  exit 1
fi

rm -rf "${STAGE_DIR}"
mkdir -p "${STAGE_DIR}"
cp -R "${INCLUDE_PATHS[@]}" "${STAGE_DIR}/"
find "${STAGE_DIR}" \( -name ".DS_Store" -o -name "__MACOSX" \) -prune -exec rm -rf {} +

if [[ "${TARGET}" == "firefox" ]]; then
  node "${ROOT_DIR}/scripts/firefox-manifest.cjs" "${ROOT_DIR}/manifest.json" > "${STAGE_DIR}/manifest.json"
  while IFS= read -r excluded; do
    rm -f "${STAGE_DIR}/${excluded}"
  done < <(node -p 'require(process.argv[1]).FIREFOX_EXCLUDED_FILES.join("\n")' "${ROOT_DIR}/scripts/firefox-manifest.cjs")
fi

printf 'Prepared %s\n' "${STAGE_DIR}"

if ! command -v zip >/dev/null 2>&1; then
  printf 'zip command not found; skipped creating %s\n' "${ZIP_PATH}" >&2
  exit 1
fi

rm -f "${ZIP_PATH}"
(cd "${STAGE_DIR}" && zip -r "${ZIP_PATH}" .)

printf 'Created %s\n' "${ZIP_PATH}"
