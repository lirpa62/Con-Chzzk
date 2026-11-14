// 기본 팝업과 채널 선택 창에서 쓸 이미지 경로를 popup/ 디렉터리 기준으로 정규화한다.
// 값이 없거나, 과거 버전이 저장한 잘못된 상대경로("icon_128.png")인 경우
// 팝업에서 보이는 "../icon_128.png"로 교정한다.
function normalizeChannelImageUrl(url) {
  const fallback = "../icon_128.png";
  if (!url) return fallback;
  if (/^https?:\/\//i.test(url)) return url; // 원격 이미지는 그대로
  // 확장 루트의 기본 아이콘을 가리키는 다양한 표기를 팝업 기준 경로로 통일
  if (/(^|\/)icon_128\.png$/.test(url)) return fallback;
  return url;
}

// 작은 목록 프로필은 네이버 CDN의 60px 썸네일을 사용한다.
function getChannelListImageUrl(url) {
  const source = normalizeChannelImageUrl(url);
  try {
    const imageUrl = new URL(source);
    if (imageUrl.hostname !== "nng-phinf.pstatic.net") return source;
    imageUrl.searchParams.set("type", "f60_60_na");
    return imageUrl.href;
  } catch {
    return source;
  }
}

function createChannelListImage(url) {
  const image = document.createElement("img");
  image.alt = "";
  image.width = image.height = 26;
  image.loading = "lazy";
  image.decoding = "async";
  const sources = [...new Set([
    getChannelListImageUrl(url), normalizeChannelImageUrl(url), "../icon_128.png",
  ])];
  let sourceIndex = 0;
  image.addEventListener("error", () => {
    if (++sourceIndex < sources.length) image.src = sources[sourceIndex];
  });
  image.src = sources[0];
  return image;
}
