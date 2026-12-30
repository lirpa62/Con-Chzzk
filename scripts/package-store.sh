#!/usr/bin/env bash
# 사용법: scripts/package-store.sh [chrome|firefox]   (기본값: chrome)
#  - dist/<대상>/ 에 압축 전 폴더를 만든다. (Firefox는 about:debugging에서 바로 로드 가능)
#  - Chrome은 dist/Con-Chzzk-v<버전>.zip, Firefox는 dist/Con-Chzzk-Firefox-v<버전>.xpi 로 압축한다.
set -euo pipefail

TARGET="${1:-chrome}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${ROOT_DIR}/dist"
VERSION="$(node -p 'require(process.argv[1]).version' "${ROOT_DIR}/manifest.json")"

case "${TARGET}" in
  chrome) PACKAGE_NAME="Con-Chzzk-v${VERSION}.zip" ;;
  firefox) PACKAGE_NAME="Con-Chzzk-Firefox-v${VERSION}.xpi" ;;
  *)
    printf 'Unknown target: %s (use chrome or firefox)\n' "${TARGET}" >&2
    exit 1
    ;;
esac

STAGE_DIR="${DIST_DIR}/${TARGET}"
PACKAGE_PATH="${DIST_DIR}/${PACKAGE_NAME}"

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
  "hide_thumbnail.svg"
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
  CONVERTER="${ROOT_DIR}/scripts/firefox-manifest.cjs"
  node "${CONVERTER}" "${ROOT_DIR}/manifest.json" > "${STAGE_DIR}/manifest.json"
  while IFS= read -r excluded; do
    rm -f "${STAGE_DIR}/${excluded}"
  done < <(node -p 'require(process.argv[1]).FIREFOX_EXCLUDED_FILES.join("\n")' "${CONVERTER}")
fi

rm -f "${PACKAGE_PATH}"
(cd "${STAGE_DIR}" && zip -qr "${PACKAGE_PATH}" .)

printf 'Created %s\n' "${PACKAGE_PATH}"
