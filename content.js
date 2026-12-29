(async () => {
  // 1. 자신의 버전과 background의 버전을 확인하여 '고아' 스크립트인지 검사
  try {
    const myVersion = chrome.runtime.getManifest().version;
    const response = await chrome.runtime.sendMessage({ type: "GET_VERSION" });

    // 버전이 다르다면 '고아'이므로 즉시 실행을 중단
    if (!response || myVersion !== response.version) {
      console.warn(`구버전(v${myVersion}) content.js 실행을 중단합니다.`);
      return;
    }
  } catch (error) {
    // background와 통신 자체가 불가능하면 '고아'이므로 실행을 중단
    if (error.message.includes("Could not establish connection")) {
      console.warn("연결할 수 없는 content.js 실행을 중단합니다.");
      return;
    }
  }
})();

/**
 * === 구조 기반 DOM 셀렉터 헬퍼 ===
 * 치지직이 의미있는 클래스명(live_chatting_input_donation__ 등)에서
 * 빌드마다 바뀌는 난독화 클래스명(_donation_1xxwu_132 등)으로 전환했기 때문에,
 * 클래스명 해시에 의존하지 않고 DOM 구조/속성/텍스트로 요소를 찾는다.
 */
window.__conchzzkDom = (() => {
  const textOf = (el) => (el?.textContent || "").trim();

  // 라이브 채팅 페이지는 새 메시지로 초당 수십~수백 번 DOM이 변한다.
  // body subtree MutationObserver 콜백을 그대로 두면 매 변이마다
  // 전체 document 스캔(querySelectorAll, cloneNode 등)이 돌아 CPU/메모리가
  // 폭증하므로, 콜백을 트레일링 디바운스로 합쳐 호출 빈도를 제한한다.
  const debounce = (fn, wait = 250) => {
    let timer = null;
    let scheduled = false;
    const run = () => {
      timer = null;
      scheduled = false;
      fn();
    };
    const debounced = () => {
      if (scheduled) return; // 이미 예약됨 → 추가 변이는 무시(합치기)
      scheduled = true;
      timer = setTimeout(run, wait);
    };
    debounced.cancel = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      scheduled = false;
    };
    return debounced;
  };

  // 채팅 입력 영역 컨테이너 (textarea가 들어있는 입력 박스)
  // 구버전: [class*=live_chatting_input_area__]
  function findChatInputArea() {
    const ta = document.querySelector(
      'textarea[placeholder*="채팅"], aside textarea',
    );
    if (!ta) return null;
    // textarea를 감싸면서 후원/채팅 버튼 영역(_tools)을 형제로 갖는 최상위 입력 박스
    let node = ta.parentElement;
    while (node && node !== document.body) {
      // 입력 줄(_container)과 도구 줄(_tools)을 모두 자식으로 갖는 박스를 찾는다
      const hasDonation = !!findDonationContainer(node);
      if (hasDonation && node.contains(ta)) return node;
      node = node.parentElement;
    }
    return ta.closest("aside") || ta.parentElement;
  }

  // "후원하기" 버튼을 품은 도구 줄(_tools) 안의 후원 컨테이너(_donation).
  // 통나무 파워 뱃지가 append 되는 host.
  // 구버전: [class*=live_chatting_input_donation__]
  function findDonationContainer(root = document) {
    // 1) "후원하기" 텍스트를 가진 버튼을 찾는다
    const buttons = root.querySelectorAll("button");
    for (const btn of buttons) {
      if (textOf(btn).startsWith("후원하기")) {
        // 후원하기 버튼과 후원 액션 버튼들을 감싸는 가장 가까운 div
        const donation = btn.parentElement;
        if (donation && donation.tagName === "DIV") return donation;
        return btn.closest("div");
      }
    }
    return null;
  }

  // 1시간 시청 보상(통나무 파워 배달) 팝업의 "받기" 버튼.
  // 신버전 DOM: <div._container><button._button><span>...배달 완료!</span>
  //              <svg._icon_power_>... 받기</button></div>
  // 클래스명이 난독화되므로 텍스트/아이콘 구조로 식별하고, 구버전 클래스는 폴백.
  function findPowerButton(root = document) {
    // 1) 구버전 클래스 폴백
    const legacy =
      root.querySelector("[class*=live_chatting_power_button__]") ||
      root.querySelector("[class*='_power_button_']");
    if (legacy) return legacy;

    // 2) 신버전: 보상 문구를 가진 버튼을 텍스트로 탐색
    const buttons = root.querySelectorAll("button");
    for (const btn of buttons) {
      const t = textOf(btn);
      const hasRewardText =
        (t.includes("받기") &&
          (t.includes("통나무 파워") || t.includes("배달"))) ||
        t.includes("배달 완료");
      const hasPowerIcon = !!btn.querySelector("[class*='_icon_power_']");
      if (hasRewardText || (t.includes("받기") && hasPowerIcon)) {
        return btn;
      }
    }
    return null;
  }

  return {
    textOf,
    debounce,
    findChatInputArea,
    findDonationContainer,
    findPowerButton,
  };
})();

/**
 * 팔로우 중인 채널 중 알림이 켜져 있는 모든 채널의 알림을 OFF
 */
async function offAllNotifications() {
  const BATCH_SIZE = 10;
  const DELAY_BETWEEN_BATCHES = 500;

  try {
    // 1. 팔로우 중인 모든 채널 목록 가져오기
    console.log("팔로우 중인 모든 채널 목록을 가져오는 중...");
    const followListUrl =
      "https://api.chzzk.naver.com/service/v1/channels/followings?size=505&sortType=FOLLOW";
    const response = await fetch(followListUrl, { credentials: "include" });

    if (!response.ok) {
      throw new Error(
        `팔로우 목록을 가져오는데 실패했습니다: ${response.status}`,
      );
    }

    const data = await response.json();

    // 현재 알림이 'true'인 채널만 필터링
    const channelIds =
      data.content?.followingList
        .filter((item) => item.channel.personalData.following.notification)
        .map((item) => item.channel.channelId) || [];

    if (channelIds.length === 0) {
      console.log("알림을 끌 채널이 없습니다.");
      return;
    }

    console.log(`총 ${channelIds.length}개의 채널에 대해 알림을 끕니다.`);

    // 2. 필터링된 채널에 대해서만 알림 끄기 요청 (배치 처리)
    for (let i = 0; i < channelIds.length; i += BATCH_SIZE) {
      const batch = channelIds.slice(i, i + BATCH_SIZE);
      console.log(
        `배치 ${Math.floor(i / BATCH_SIZE) + 1} 처리 중... (${i + 1} ~ ${
          i + batch.length
        } / ${channelIds.length})`,
      );

      const promises = batch.map((channelId) => {
        const url = `https://api.chzzk.naver.com/service/v1/channels/${channelId}/notification`;
        // 알림 끄기 (DELETE)
        return fetch(url, {
          method: "DELETE",
          credentials: "include",
        });
      });

      await Promise.all(promises);

      if (i + BATCH_SIZE < channelIds.length) {
        await new Promise((resolve) =>
          setTimeout(resolve, DELAY_BETWEEN_BATCHES),
        );
      }
    }

    console.log("선택된 모든 채널의 알림이 성공적으로 꺼졌습니다.");
  } catch (error) {
    console.error("전체 알림 끄기 중 오류 발생:", error);
  }
}

(async () => {
  // 확장 프로그램 기능 시작
  chrome.storage.local.get("isPaused", (data) => {
    if (data.isPaused) {
      return;
    }
  });

  // --- 메시지 수신 이벤트 리스너 추가 ---
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // PING 메시지에 응답
    if (request.type === "PING") {
      // 이 응답을 보내면 popup.js는 content.js가 살아있다는 것을 알게 됩니다.
      sendResponse({ status: "ready" });
      return true; // 비동기 응답을 위해 true를 반환해야 합니다.
    }

    if (request.type === "CHZZK_PAGE_FETCH") {
      (async () => {
        try {
          const res = await fetch(request.url, {
            method: request.method || "GET",
            headers: request.headers || undefined,
            body: request.body,
            credentials: "include",
          });
          const body = await res.text();
          sendResponse({
            ok: true,
            status: res.status,
            statusText: res.statusText,
            headers: Array.from(res.headers.entries()),
            body,
          });
        } catch (e) {
          sendResponse({ ok: false, error: e?.message || String(e) });
        }
      })();
      return true;
    }

    // 팝업으로부터 "모든 알림 끄기" 요청을 받았는지 확인
    if (request.type === "TURN_OFF_ALL_NOTIFICATIONS") {
      (async () => {
        try {
          await offAllNotifications();
          sendResponse({ ok: true });
        } catch (e) {
          sendResponse({ ok: false, error: e?.message || "FAILED" });
        }
      })();
      return true; // 비동기 응답
    }

    if (request?.type === "LOG_POWER_CLAIMS_FOUND") {
      const {
        channelId,
        channelName = "",
        channelImageUrl = "",
        claims = [],
        baseTotalAmount = 0,
      } = request;
      (async () => {
        const results = [];
        for (const c of claims) {
          if (!c?.claimId) continue;
          try {
            await putLogPowerClaim(channelId, c.claimId);
            results.push({
              claimId: c.claimId,
              ok: true,
              claimType: c.claimType,
              amount: c.amount ?? 0,
            });
          } catch (e) {
            results.push({
              claimId: c.claimId,
              ok: false,
              claimType: c.claimType,
              reason: e?.message || "PUT_FAILED",
            });
          }
        }

        // 완료 보고 (background가 알림/히스토리 생성)
        chrome.runtime.sendMessage(
          {
            type: "LOG_POWER_PUT_DONE",
            channelId,
            channelName,
            channelImageUrl,
            results,
            claims, // 원본도 같이 보내주면 메시지 작성에 유용
            baseTotalAmount,
          },
          () => void chrome.runtime.lastError, // 응답이 없어도 콘솔 경고 방지
        );
      })();

      // async 응답
      return true;
    }
  });

  async function putWithRetry(url, { retries = 2, timeout = 10000 } = {}) {
    for (let i = 0; i <= retries; i++) {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), timeout);
      try {
        const res = await fetch(url, {
          method: "PUT",
          signal: controller.signal,
          credentials: "include",
        });
        clearTimeout(t);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res;
      } catch (e) {
        clearTimeout(t);
        if (i === retries) throw e;
        await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
      }
    }
  }

  const LOG_POWER_BASE = "https://api.chzzk.naver.com/service/v1/channels";

  async function putLogPowerClaim(channelId, claimId) {
    await putWithRetry(
      `${LOG_POWER_BASE}/${channelId}/log-power/claims/${claimId}`,
    );
    return true;
  }
})(); // 즉시 실행 함수 종료

// 채널 프로필 진입 시 팔로우 통나무 파워 확인만 유지한다.
(() => {
  if (location.hostname !== "chzzk.naver.com") return;
  let lastHref = "";
  const checkProfile = () => {
    if (lastHref === location.href) return;
    lastHref = location.href;
    const match = location.pathname.match(/^\/([a-f0-9]{32})(?:\/[a-z]+)?$/i);
    if (!match) return;
    chrome.runtime.sendMessage({
      type: "LOG_POWER_CHECK_NOW",
      channelId: match[1],
      allowTypes: ["FOLLOW"],
    });
  };
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    history[method] = function (...args) {
      const result = original.apply(this, args);
      checkProfile();
      return result;
    };
  }
  window.addEventListener("popstate", checkProfile);
  setInterval(checkProfile, 4000);
  checkProfile();
})();

let popupCreateRetryTimer = null;
let popupLayerEscHandler = null;
const LOGPOWER_POPUP_LIMIT_KEY = "logpowerPopupTopLimit";
const LOGPOWER_POPUP_DEFAULT_LIMIT = 5;

function clampLogPowerPopupLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return LOGPOWER_POPUP_DEFAULT_LIMIT;
  return Math.min(99, Math.max(5, Math.floor(n)));
}

function getStoredLogPowerPopupLimit(fallback = LOGPOWER_POPUP_DEFAULT_LIMIT) {
  return new Promise((resolve) => {
    chrome.storage.local.get(
      { [LOGPOWER_POPUP_LIMIT_KEY]: fallback },
      (data) => {
        resolve(clampLogPowerPopupLimit(data[LOGPOWER_POPUP_LIMIT_KEY]));
      },
    );
  });
}

function setStoredLogPowerPopupLimit(value) {
  chrome.storage.local.set({
    [LOGPOWER_POPUP_LIMIT_KEY]: clampLogPowerPopupLimit(value),
  });
}

/**
 * 팝업에 필요한 스타일시트를 페이지에 주입하는 함수.
 * 중복 주입을 방지하기 위해 ID를 확인합니다.
 */
function injectPopupStyles() {
  const styleId = "chzzk-power-popup-styles";
  if (document.getElementById(styleId)) {
    return; // 이미 주입되었다면 실행하지 않음
  }

  const link = document.createElement("link");
  link.id = styleId;
  link.rel = "stylesheet";
  link.type = "text/css";
  link.href = chrome.runtime.getURL("logpower-popup.css");

  document.head.appendChild(link);
}

/**
 * 통나무 파워 보유량 팝업을 생성하고 표시하는 함수
 * @param {number} [limit=Infinity] - 표시할 채널의 최대 개수 (기본값: 전체)
 */
function showLogPowerBalancesPopup(limit = Infinity) {
  // 1. 이미 다른 팝업이 열려있으면 닫고 함수 종료
  const existPopup = document.querySelector(
    ".chzzk_power_popup_layer, .live_chatting_popup_donation_layer__sQ9nX",
  );
  if (existPopup) {
    if (existPopup.parentNode) {
      existPopup.parentNode.removeChild(existPopup);
    }
    if (popupLayerEscHandler) {
      window.removeEventListener("keydown", popupLayerEscHandler);
      popupLayerEscHandler = null;
    }
    if (popupCreateRetryTimer) {
      clearTimeout(popupCreateRetryTimer);
      popupCreateRetryTimer = null;
    }
    return;
  }

  // 2. 이전 팝업 생성 재시도 타이머가 있다면 정리
  if (popupCreateRetryTimer) {
    clearTimeout(popupCreateRetryTimer);
    popupCreateRetryTimer = null;
  }

  // 3. 팝업 생성을 시도하는 내부 함수 (DOM이 준비될 때까지 재시도)
  (function tryCreatePopup() {
    const chatContainer =
      document.querySelector('aside[class^="live_chatting_container__"]') ||
      document.querySelector("#aside-chatting") ||
      window.__conchzzkDom.findChatInputArea()?.closest("aside") ||
      window.__conchzzkDom.findDonationContainer();
    // 채팅창 UI가 아직 없으면 2초 후 재시도
    if (!chatContainer) {
      popupCreateRetryTimer = setTimeout(tryCreatePopup, 2000);
      return;
    }

    injectPopupStyles();

    // --- 팝업 UI 요소 생성 ---
    const popupLayer = document.createElement("div");
    popupLayer.className = "chzzk_power_popup_layer";
    popupLayer.setAttribute("role", "dialog");

    const popupContainer = document.createElement("div");
    popupContainer.className = "chzzk_power_popup_container";
    popupContainer.setAttribute("role", "alertdialog");
    popupContainer.setAttribute("aria-modal", "true");

    const action = document.createElement("div");
    action.className = "chzzk_power_popup_action";

    const refreshBtn = document.createElement("button");
    refreshBtn.className = "chzzk_power_popup_refresh_button";
    refreshBtn.type = "button";
    refreshBtn.setAttribute("aria-label", "새로고침");
    refreshBtn.innerHTML = `<svg id="refresh-icon" xmlns="http://www.w3.org/2000/svg" height="18px" width="18px" viewBox="0 -960 960 960" fill="currentColor">
              <path d="M480-160q-134 0-227-93t-93-227q0-134 93-227t227-93q69 0 132 28.5T720-690v-110h80v280H520v-80h168q-32-56-87.5-88T480-720q-100 0-170 70t-70 170q0 100 70 170t170 70q77 0 139-44t87-116h84q-28 106-114 173t-196 67Z"></path>
            </svg>`;
    refreshBtn.onclick = () => {
      removePopup();
      showLogPowerBalancesPopup(limit);
    };

    const closeBtn = document.createElement("button");
    closeBtn.className = "chzzk_power_popup_close_button";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "팝업 닫기");
    closeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" fill="none"><path fill="currentColor" d="M16.6 4.933A1.083 1.083 0 1 0 15.066 3.4L10 8.468 4.933 3.4A1.083 1.083 0 0 0 3.4 4.933L8.468 10 3.4 15.067A1.083 1.083 0 1 0 4.933 16.6L10 11.532l5.067 5.067a1.083 1.083 0 1 0 1.532-1.532L11.532 10l5.067-5.067Z"/></svg>`;

    const loading = document.createElement("div");
    loading.style.cssText = "padding: 32px 0; font-size: 16px;";
    loading.textContent = "LOADING...";

    action.appendChild(closeBtn);
    popupContainer.append(action, loading);
    popupLayer.appendChild(popupContainer);
    chatContainer.appendChild(popupLayer);

    // --- 팝업 닫기 핸들러 설정 ---
    function removePopup() {
      if (popupLayer.parentNode) {
        popupLayer.parentNode.removeChild(popupLayer);
      }
      if (popupLayerEscHandler) {
        window.removeEventListener("keydown", popupLayerEscHandler);
        popupLayerEscHandler = null;
      }
    }
    closeBtn.onclick = removePopup;
    popupLayerEscHandler = function (ev) {
      if (ev.key === "Escape") removePopup();
    };
    window.addEventListener("keydown", popupLayerEscHandler);

    // --- API 호출 및 데이터 렌더링 ---
    const fallbackLimit =
      limit === Infinity ? LOGPOWER_POPUP_DEFAULT_LIMIT : limit;
    Promise.all([
      fetch("https://api.chzzk.naver.com/service/v1/log-power/balances", {
        credentials: "include",
      }).then((res) => res.json()),
      getStoredLogPowerPopupLimit(fallbackLimit),
    ])
      .then(([data, initialLimit]) => {
        loading.remove();
        const arr = data?.content?.data || [];

        const sorted = arr.sort((a, b) => b.amount - a.amount);

        const totalPower = sorted.reduce((sum, x) => sum + x.amount, 0);

        const table = document.createElement("div");
        table.className = "chzzk_power_popup_table";
        const defaultImg =
          "https://ssl.pstatic.net/cmstatic/nng/img/img_anonymous_square_gray_opacity2x.png?type=f120_120_na";

        let currentLimit = initialLimit;
        refreshBtn.onclick = () => {
          removePopup();
          showLogPowerBalancesPopup(currentLimit);
        };

        const getLimitedData = () => sorted.slice(0, currentLimit);
        const getLimitedTotal = () =>
          getLimitedData().reduce((sum, x) => sum + x.amount, 0);

        const renderLogPowerRows = (rows) =>
          rows
            .map(
              (x, i) => `
                        <div class="logpower-row">
                            <div>
                                <span style="color:${
                                  x.active
                                    ? "var(--Content-Brand-Strong)"
                                    : "#666"
                                }">${i + 1}</span>
                                <a href="https://chzzk.naver.com/${
                                  x.channelId
                                }" target="_blank" class="logpower-channel-link">
                                <img src="${
                                  x.channelImageUrl || defaultImg
                                }" alt="${
                                  x.channelName
                                }-logpower" style="opacity:${x.active ? "1" : "0.5"};">
                                <span style="color:${
                                  x.active ? "inherit" : "#666"
                                };" title="${x.channelName}">
                                    ${x.channelName}
                                    ${
                                      x.verifiedMark
                                        ? `<img src='https://ssl.pstatic.net/static/nng/glive/image/icon_official_mark.png' alt='인증' style='width:16px;height:16px;vertical-align:middle;margin-left:2px;'>`
                                        : ""
                                    }
                                </span>
                                </a>
                            </div>
                            <span style="color:${
                              x.active ? "inherit" : "#666"
                            };">${x.amount.toLocaleString()}</span>
                        </div>
                    `,
            )
            .join("");

        function setPowerValue(el, amount) {
          const icon = el.querySelector("svg");
          const children = [
            document.createTextNode(` ${amount.toLocaleString()}`),
          ];
          if (icon) {
            children.unshift(icon.cloneNode(true));
          }
          el.replaceChildren(...children);
        }

        table.innerHTML = `
                <div class="total-logpower">전체 통나무 파워 합계 <span><svg width="18" height="18" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" class="live_chatting_popup_my_profile_icon_power__laD+4"><mask id="mask0_4502_4387" maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16" style="mask-type: alpha;"><path d="M6.79453 2.43359C7.09254 2.43374 7.36838 2.58075 7.53476 2.82161L7.59921 2.93099L8.91692 5.56641H5.98333L5.82643 5.25326L5.06796 3.73568C4.76891 3.13737 5.20381 2.43379 5.87265 2.43359H6.79453Z" fill="currentColor"></path><path fill-rule="evenodd" clip-rule="evenodd" d="M12.1484 4.43359C13.0053 4.43359 13.6561 5.0624 14.0599 5.80273C14.4754 6.5645 14.7148 7.57802 14.7148 8.66667C14.7148 9.75531 14.4754 10.7688 14.0599 11.5306C13.6561 12.2709 13.0053 12.8997 12.1484 12.8997H4C3.14314 12.8997 2.49236 12.2709 2.08854 11.5306C1.67304 10.7688 1.43359 9.75531 1.43359 8.66667C1.43359 7.57802 1.67304 6.5645 2.08854 5.80273C2.49236 5.0624 3.14314 4.43359 4 4.43359H12.1484ZM4 5.56641C3.75232 5.56641 3.40334 5.75848 3.08333 6.34505C2.77498 6.91036 2.56641 7.73027 2.56641 8.66667C2.56641 9.60306 2.77498 10.423 3.08333 10.9883C3.40334 11.5749 3.75232 11.7669 4 11.7669C4.24767 11.7669 4.59666 11.5749 4.91667 10.9883C5.22502 10.423 5.43359 9.60306 5.43359 8.66667C5.43359 7.73027 5.22502 6.91036 4.91667 6.34505C4.59666 5.75848 4.24767 5.56641 4 5.56641ZM6.52604 9.43359C6.48364 9.83162 6.40829 10.2124 6.30404 10.5664H11.6667L11.7246 10.5638C12.0104 10.5348 12.2331 10.2934 12.2331 10C12.2331 9.7066 12.0104 9.46522 11.7246 9.4362L11.6667 9.43359H6.52604ZM6.28385 6.70052C6.39253 7.05354 6.47186 7.43444 6.51823 7.83333H7.33333L7.39128 7.83073C7.67694 7.80172 7.89962 7.56022 7.89974 7.26693C7.89974 6.97353 7.67701 6.73215 7.39128 6.70312L7.33333 6.70052H6.28385ZM9.60026 6.70052C9.2873 6.70052 9.0332 6.95397 9.0332 7.26693C9.03333 7.57978 9.28738 7.83333 9.60026 7.83333H13.5228C13.4637 7.41061 13.3619 7.02765 13.2298 6.70052H9.60026Z" fill="currentColor"></path><path d="M5.43359 8.66667C5.43359 7.73027 5.22502 6.91036 4.91667 6.34505C4.59666 5.75848 4.24767 5.56641 4 5.56641C3.75232 5.56641 3.40334 5.75848 3.08333 6.34505C2.77498 6.91036 2.56641 7.73027 2.56641 8.66667C2.56641 9.60306 2.77498 10.423 3.08333 10.9883C3.40334 11.5749 3.75232 11.7669 4 11.7669C4.24767 11.7669 4.59666 11.5749 4.91667 10.9883C5.22502 10.423 5.43359 9.60306 5.43359 8.66667ZM6.56641 8.66667C6.56641 9.75531 6.32696 10.7688 5.91146 11.5306C5.50764 12.2709 4.85686 12.8997 4 12.8997C3.14314 12.8997 2.49236 12.2709 2.08854 11.5306C1.67304 10.7688 1.43359 9.75531 1.43359 8.66667C1.43359 7.57802 1.67304 6.5645 2.08854 5.80273C2.49236 5.0624 3.14314 4.43359 4 4.43359C4.85686 4.43359 5.50764 5.0624 5.91146 5.80273C6.32696 6.5645 6.56641 7.57802 6.56641 8.66667Z" fill="currentColor"></path><path d="M4.66667 8.66667C4.66667 9.40305 4.36819 10 4 10C3.63181 10 3.33333 9.40305 3.33333 8.66667C3.33333 7.93029 3.63181 7.33333 4 7.33333C4.36819 7.33333 4.66667 7.93029 4.66667 8.66667Z" fill="currentColor"></path></mask><g mask="url(#mask0_4502_4387)"><rect width="15.9998" height="16" fill="currentColor"></rect></g></svg> ${totalPower.toLocaleString()}</span></div>
                <div class="total-logpower logpower-top-total">TOP 5 통나무 파워 합계 <span><svg width="18" height="18" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" class="live_chatting_popup_my_profile_icon_power__laD+4"><mask id="mask0_4502_4387" maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16" style="mask-type: alpha;"><path d="M6.79453 2.43359C7.09254 2.43374 7.36838 2.58075 7.53476 2.82161L7.59921 2.93099L8.91692 5.56641H5.98333L5.82643 5.25326L5.06796 3.73568C4.76891 3.13737 5.20381 2.43379 5.87265 2.43359H6.79453Z" fill="currentColor"></path><path fill-rule="evenodd" clip-rule="evenodd" d="M12.1484 4.43359C13.0053 4.43359 13.6561 5.0624 14.0599 5.80273C14.4754 6.5645 14.7148 7.57802 14.7148 8.66667C14.7148 9.75531 14.4754 10.7688 14.0599 11.5306C13.6561 12.2709 13.0053 12.8997 12.1484 12.8997H4C3.14314 12.8997 2.49236 12.2709 2.08854 11.5306C1.67304 10.7688 1.43359 9.75531 1.43359 8.66667C1.43359 7.57802 1.67304 6.5645 2.08854 5.80273C2.49236 5.0624 3.14314 4.43359 4 4.43359H12.1484ZM4 5.56641C3.75232 5.56641 3.40334 5.75848 3.08333 6.34505C2.77498 6.91036 2.56641 7.73027 2.56641 8.66667C2.56641 9.60306 2.77498 10.423 3.08333 10.9883C3.40334 11.5749 3.75232 11.7669 4 11.7669C4.24767 11.7669 4.59666 11.5749 4.91667 10.9883C5.22502 10.423 5.43359 9.60306 5.43359 8.66667C5.43359 7.73027 5.22502 6.91036 4.91667 6.34505C4.59666 5.75848 4.24767 5.56641 4 5.56641ZM6.52604 9.43359C6.48364 9.83162 6.40829 10.2124 6.30404 10.5664H11.6667L11.7246 10.5638C12.0104 10.5348 12.2331 10.2934 12.2331 10C12.2331 9.7066 12.0104 9.46522 11.7246 9.4362L11.6667 9.43359H6.52604ZM6.28385 6.70052C6.39253 7.05354 6.47186 7.43444 6.51823 7.83333H7.33333L7.39128 7.83073C7.67694 7.80172 7.89962 7.56022 7.89974 7.26693C7.89974 6.97353 7.67701 6.73215 7.39128 6.70312L7.33333 6.70052H6.28385ZM9.60026 6.70052C9.2873 6.70052 9.0332 6.95397 9.0332 7.26693C9.03333 7.57978 9.28738 7.83333 9.60026 7.83333H13.5228C13.4637 7.41061 13.3619 7.02765 13.2298 6.70052H9.60026Z" fill="currentColor"></path><path d="M5.43359 8.66667C5.43359 7.73027 5.22502 6.91036 4.91667 6.34505C4.59666 5.75848 4.24767 5.56641 4 5.56641C3.75232 5.56641 3.40334 5.75848 3.08333 6.34505C2.77498 6.91036 2.56641 7.73027 2.56641 8.66667C2.56641 9.60306 2.77498 10.423 3.08333 10.9883C3.40334 11.5749 3.75232 11.7669 4 11.7669C4.24767 11.7669 4.59666 11.5749 4.91667 10.9883C5.22502 10.423 5.43359 9.60306 5.43359 8.66667ZM6.56641 8.66667C6.56641 9.75531 6.32696 10.7688 5.91146 11.5306C5.50764 12.2709 4.85686 12.8997 4 12.8997C3.14314 12.8997 2.49236 12.2709 2.08854 11.5306C1.67304 10.7688 1.43359 9.75531 1.43359 8.66667C1.43359 7.57802 1.67304 6.5645 2.08854 5.80273C2.49236 5.0624 3.14314 4.43359 4 4.43359C4.85686 4.43359 5.50764 5.0624 5.91146 5.80273C6.32696 6.5645 6.56641 7.57802 6.56641 8.66667Z" fill="currentColor"></path><path d="M4.66667 8.66667C4.66667 9.40305 4.36819 10 4 10C3.63181 10 3.33333 9.40305 3.33333 8.66667C3.33333 7.93029 3.63181 7.33333 4 7.33333C4.36819 7.33333 4.66667 7.93029 4.66667 8.66667Z" fill="currentColor"></path></mask><g mask="url(#mask0_4502_4387)"><rect width="15.9998" height="16" fill="currentColor"></rect></g></svg> ${getLimitedTotal().toLocaleString()}</span></div>
                <div class="channel-logpower"><a href="https://game.naver.com/profile#channel_power" target="_blank">채널별 통나무 파워</a></div>
                <div class="logpower-limit-notice"></div>
                <div class="logpower-info">100 파워 이상 보유한 채널만 표시합니다.<br>비활성화된 채널은 회색으로 표시됩니다.</div>
                <div class="channel-logpower-table">
                    ${renderLogPowerRows(getLimitedData())}
                </div>`;
        const channelLogPower = table.querySelector(".channel-logpower");
        const limitNoticeEl = table.querySelector(".logpower-limit-notice");
        const logPowerInfo = table.querySelector(".logpower-info");
        const rowsContainer = table.querySelector(".channel-logpower-table");
        const topTotal = table.querySelector(".logpower-top-total");
        const topTotalValue = topTotal.querySelector("span");

        const metaControlWrap = document.createElement("div");
        metaControlWrap.className = "logpower-meta-control-wrap";

        const metaWrap = document.createElement("div");
        metaWrap.className = "logpower-meta-wrap";

        const limitControl = document.createElement("label");
        limitControl.className = "logpower-limit-control";
        limitControl.textContent = "TOP";

        const limitStepper = document.createElement("div");
        limitStepper.className = "logpower-limit-stepper";

        const decrementBtn = document.createElement("button");
        decrementBtn.className = "logpower-limit-step-button";
        decrementBtn.type = "button";
        decrementBtn.setAttribute("aria-label", "표시 개수 줄이기");
        decrementBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5.25 7.75L10 12.5L14.75 7.75" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

        const limitInput = document.createElement("input");
        limitInput.type = "number";
        limitInput.min = "5";
        limitInput.max = "99";
        limitInput.step = "1";
        limitInput.value = String(currentLimit);
        limitInput.setAttribute("aria-label", "통나무 파워 표시 개수");

        const incrementBtn = document.createElement("button");
        incrementBtn.className = "logpower-limit-step-button";
        incrementBtn.type = "button";
        incrementBtn.setAttribute("aria-label", "표시 개수 늘리기");
        incrementBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5.25 12.25L10 7.5L14.75 12.25" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

        const limitSpinner = document.createElement("div");
        limitSpinner.className = "logpower-limit-spinner";
        limitSpinner.append(incrementBtn, decrementBtn);
        limitStepper.append(limitInput, limitSpinner);
        limitControl.appendChild(limitStepper);
        channelLogPower.appendChild(refreshBtn);
        metaWrap.append(channelLogPower, limitNoticeEl, logPowerInfo);
        metaControlWrap.append(metaWrap, limitControl);
        rowsContainer.before(metaControlWrap);

        function updateLimitedView(
          nextLimit,
          syncInput = true,
          persist = false,
        ) {
          currentLimit = clampLogPowerPopupLimit(nextLimit);
          if (syncInput) {
            limitInput.value = String(currentLimit);
          }
          if (persist) {
            setStoredLogPowerPopupLimit(currentLimit);
          }
          decrementBtn.disabled = currentLimit <= 5;
          incrementBtn.disabled = currentLimit >= 99;

          const limitedData = getLimitedData();
          topTotal.firstChild.textContent = `TOP ${currentLimit} 통나무 파워 합계 `;
          setPowerValue(topTotalValue, getLimitedTotal());
          limitNoticeEl.textContent =
            sorted.length > currentLimit
              ? `상위 ${currentLimit}개 채널만 표시합니다.`
              : `표시 가능한 ${limitedData.length}개 채널을 모두 표시합니다.`;
          rowsContainer.innerHTML = renderLogPowerRows(limitedData);
        }

        limitInput.addEventListener("input", () => {
          if (limitInput.value === "") return;
          updateLimitedView(limitInput.value, false, true);
        });
        limitInput.addEventListener("change", () => {
          updateLimitedView(limitInput.value, true, true);
        });
        decrementBtn.addEventListener("click", () => {
          updateLimitedView(currentLimit - 1, true, true);
        });
        incrementBtn.addEventListener("click", () => {
          updateLimitedView(currentLimit + 1, true, true);
        });

        updateLimitedView(currentLimit);
        popupContainer.appendChild(table);
      })
      .catch((err) => {
        loading.remove();
        const errDiv = document.createElement("div");
        errDiv.className = "logpower-error";
        errDiv.textContent = "API 요청 실패: " + err;
        popupContainer.appendChild(errDiv);
      });

    // 성공적으로 생성되었으므로 재시도 타이머 해제
    if (popupCreateRetryTimer) {
      clearTimeout(popupCreateRetryTimer);
      popupCreateRetryTimer = null;
    }
  })();
}

// === LIVE PAGE: 현재 채널 통나무 파워 뱃지 주입 ===
(() => {
  // 통나무 파워 뱃지가 붙는 후원 컨테이너. 구조 기반으로 탐색.
  const findContainer = () => window.__conchzzkDom.findDonationContainer();
  const BADGE_ID = "conchzzk-live-logpower";
  let mo = null;
  let isConChzzkInsertion = false;
  let cachedAmount = null;
  let lastFetchedAt = 0;
  let lastRenderedHref = null; // URL 변경 감지를 위해 마지막으로 렌더링된 URL 저장
  let lastHrefForPolling = location.href;
  const LOGPOWER_REFRESH_MIN_MS = 30_000;
  const LOGPOWER_REFRESH_DEFAULT_MS = 60_000;
  const LOGPOWER_REFRESH_MAX_MS = 120_000;
  let logPowerRefreshMs = LOGPOWER_REFRESH_DEFAULT_MS;
  let logPowerFetchSuccessStreak = 0;

  const KR = (n) => (Number(n) || 0).toLocaleString("ko-KR");
  const formatCompactPower = (value) => {
    const n = Number(value) || 0;
    if (n < 10_000) return KR(n);

    const units = [
      { value: 100_000_000, suffix: "억" },
      { value: 10_000, suffix: "만" },
    ];
    const unit = units.find((x) => n >= x.value);
    const scaled = n / unit.value;
    const digits = 1;
    const factor = 10;
    const display = Math.floor(scaled * factor) / factor;
    return `${display.toFixed(digits).replace(/\.0$/, "")}${unit.suffix}`;
  };
  const formatTimer = (ms) => {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  };
  const now = () => Date.now();
  const extractChannelId = () => {
    const m = location.href.match(/\/live\/([a-f0-9]{32})/i);
    return m ? m[1] : null;
  };

  const DISP_KEY = "isLogPowerDisplayPaused";
  let displayPaused = false;
  let watchHourTimerChannelId = null;
  let watchHourTimerEndsAt = 0;
  let watchHourTimerInterval = null;
  let watchHourClaimedLabelTimer = null;
  let watchHourRestoreChannelId = null;
  let watchHourRestoreInFlight = false;
  let watchRewardTrackingChannelId = null;
  let watchRewardTrackingInFlight = false;
  let watchRewardStatusRestoreChannelId = null;
  let watchRewardStatusRestoreInFlight = false;

  function removeBadge() {
    const b = document.getElementById(BADGE_ID);
    if (b && b.parentNode) b.parentNode.removeChild(b);
  }

  function markLogPowerFetchSuccess() {
    logPowerFetchSuccessStreak += 1;
    if (
      logPowerFetchSuccessStreak >= 2 &&
      logPowerRefreshMs > LOGPOWER_REFRESH_MIN_MS
    ) {
      logPowerRefreshMs = Math.max(
        LOGPOWER_REFRESH_MIN_MS,
        logPowerRefreshMs - 15_000,
      );
      logPowerFetchSuccessStreak = 0;
    }
  }

  function markLogPowerFetchFailure(error) {
    logPowerFetchSuccessStreak = 0;
    const message = String(error || "").toLowerCase();
    const shouldBackoff =
      message.includes("429") ||
      message.includes("408") ||
      message.includes("425") ||
      /\b5\d\d\b/.test(message);
    const nextRefreshMs = shouldBackoff
      ? logPowerRefreshMs * 2
      : logPowerRefreshMs + 30_000;
    logPowerRefreshMs = Math.min(
      LOGPOWER_REFRESH_MAX_MS,
      Math.max(LOGPOWER_REFRESH_DEFAULT_MS, nextRefreshMs),
    );
  }

  async function fetchChannelLogPower() {
    // 적응형 캐시 + URL이 동일할 때만 캐시 사용
    if (
      cachedAmount != null &&
      now() - lastFetchedAt < logPowerRefreshMs &&
      location.href === lastRenderedHref
    ) {
      return cachedAmount;
    }

    const channelId = extractChannelId();
    if (!channelId) return null;

    try {
      const res = await chrome.runtime
        .sendMessage({ type: "GET_CHANNEL_LOG_POWER", channelId })
        .catch(() => null);

      if (!res?.success) {
        markLogPowerFetchFailure(res?.error);
        return cachedAmount;
      }

      const amt = Number(res.content?.amount) || 0;
      cachedAmount = amt;
      lastFetchedAt = now();
      lastRenderedHref = location.href; // 캐시와 함께 현재 URL 저장
      markLogPowerFetchSuccess();
      return amt;
    } catch (error) {
      markLogPowerFetchFailure(error?.message || error);
      if (String(error?.message || "").includes("Extension context invalidated")) {
        console.log(
          "확장 프로그램이 업데이트되어 이전 content script의 활동을 중지합니다. 페이지를 새로고침하세요.",
        );
      }
      return cachedAmount;
    }
  }

  function applyTooltip() {
    const bageBtn = document.getElementById(BADGE_ID);
    if (!bageBtn) {
      return;
    }

    // 1. 이미 툴팁이 내부에 추가되었는지 확인하여 중복 실행을 방지
    if (bageBtn.querySelector(".tooltip-text")) {
      return;
    }

    // 2. 툴팁 텍스트를 담을 span 생성
    const tooltipText = document.createElement("span");
    tooltipText.className = "tooltip-text";
    tooltipText.textContent = "통나무 파워";

    // 3. 툴팁 wrapper 역할을 할 클래스를 버튼 자체에 부여
    bageBtn.classList.add("logpower-tooltip");

    // 4. 툴팁 텍스트를 버튼의 자식으로 추가
    bageBtn.appendChild(tooltipText);
  }

  function upsertBadge(parentEl) {
    let badge = document.getElementById(BADGE_ID);

    // 이미 존재하는 배지는 "재생성"하지 않고 위치만 보정한다.
    // (재생성하면 거대한 SVG innerHTML 파싱이 반복되어 DOM/메모리가 누적됨)
    if (badge && badge.isConnected) {
      if (parentEl.lastElementChild?.id !== BADGE_ID) {
        isConChzzkInsertion = true;
        parentEl.appendChild(badge); // 이동(중복 생성 없음)
        queueMicrotask(() => (isConChzzkInsertion = false));
      }
      return badge;
    }

    const needsInsert = !badge || !badge.isConnected;

    if (needsInsert) {
      isConChzzkInsertion = true;
      badge = document.createElement("span");
      badge.id = BADGE_ID;

      badge.innerHTML =
        '<svg width="14" height="14" style="margin-right: auto;" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" class="live_chatting_popup_my_profile_icon_power__laD+4"><mask id="mask0_4502_4387" maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16" style="mask-type: alpha;"><path d="M6.79453 2.43359C7.09254 2.43374 7.36838 2.58075 7.53476 2.82161L7.59921 2.93099L8.91692 5.56641H5.98333L5.82643 5.25326L5.06796 3.73568C4.76891 3.13737 5.20381 2.43379 5.87265 2.43359H6.79453Z" fill="currentColor"></path><path fill-rule="evenodd" clip-rule="evenodd" d="M12.1484 4.43359C13.0053 4.43359 13.6561 5.0624 14.0599 5.80273C14.4754 6.5645 14.7148 7.57802 14.7148 8.66667C14.7148 9.75531 14.4754 10.7688 14.0599 11.5306C13.6561 12.2709 13.0053 12.8997 12.1484 12.8997H4C3.14314 12.8997 2.49236 12.2709 2.08854 11.5306C1.67304 10.7688 1.43359 9.75531 1.43359 8.66667C1.43359 7.57802 1.67304 6.5645 2.08854 5.80273C2.49236 5.0624 3.14314 4.43359 4 4.43359H12.1484ZM4 5.56641C3.75232 5.56641 3.40334 5.75848 3.08333 6.34505C2.77498 6.91036 2.56641 7.73027 2.56641 8.66667C2.56641 9.60306 2.77498 10.423 3.08333 10.9883C3.40334 11.5749 3.75232 11.7669 4 11.7669C4.24767 11.7669 4.59666 11.5749 4.91667 10.9883C5.22502 10.423 5.43359 9.60306 5.43359 8.66667C5.43359 7.73027 5.22502 6.91036 4.91667 6.34505C4.59666 5.75848 4.24767 5.56641 4 5.56641ZM6.52604 9.43359C6.48364 9.83162 6.40829 10.2124 6.30404 10.5664H11.6667L11.7246 10.5638C12.0104 10.5348 12.2331 10.2934 12.2331 10C12.2331 9.7066 12.0104 9.46522 11.7246 9.4362L11.6667 9.43359H6.52604ZM6.28385 6.70052C6.39253 7.05354 6.47186 7.43444 6.51823 7.83333H7.33333L7.39128 7.83073C7.67694 7.80172 7.89962 7.56022 7.89974 7.26693C7.89974 6.97353 7.67701 6.73215 7.39128 6.70312L7.33333 6.70052H6.28385ZM9.60026 6.70052C9.2873 6.70052 9.0332 6.95397 9.0332 7.26693C9.03333 7.57978 9.28738 7.83333 9.60026 7.83333H13.5228C13.4637 7.41061 13.3619 7.02765 13.2298 6.70052H9.60026Z" fill="currentColor"></path><path d="M5.43359 8.66667C5.43359 7.73027 5.22502 6.91036 4.91667 6.34505C4.59666 5.75848 4.24767 5.56641 4 5.56641C3.75232 5.56641 3.40334 5.75848 3.08333 6.34505C2.77498 6.91036 2.56641 7.73027 2.56641 8.66667C2.56641 9.60306 2.77498 10.423 3.08333 10.9883C3.40334 11.5749 3.75232 11.7669 4 11.7669C4.24767 11.7669 4.59666 11.5749 4.91667 10.9883C5.22502 10.423 5.43359 9.60306 5.43359 8.66667ZM6.56641 8.66667C6.56641 9.75531 6.32696 10.7688 5.91146 11.5306C5.50764 12.2709 4.85686 12.8997 4 12.8997C3.14314 12.8997 2.49236 12.2709 2.08854 11.5306C1.67304 10.7688 1.43359 9.75531 1.43359 8.66667C1.43359 7.57802 1.67304 6.5645 2.08854 5.80273C2.49236 5.0624 3.14314 4.43359 4 4.43359C4.85686 4.43359 5.50764 5.0624 5.91146 5.80273C6.32696 6.5645 6.56641 7.57802 6.56641 8.66667Z" fill="currentColor"></path><path d="M4.66667 8.66667C4.66667 9.40305 4.36819 10 4 10C3.63181 10 3.33333 9.40305 3.33333 8.66667C3.33333 7.93029 3.63181 7.33333 4 7.33333C4.36819 7.33333 4.66667 7.93029 4.66667 8.66667Z" fill="currentColor"></path></mask><g mask="url(#mask0_4502_4387)"><rect width="15.9998" height="16" fill="currentColor"></rect></g></svg> <b class="conchzzk-logpower-text">-</b><span class="conchzzk-logpower-progress" hidden><svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 3.25a6.75 6.75 0 1 0 0 13.5 6.75 6.75 0 0 0 0-13.5Z" stroke="currentColor" stroke-width="1.7"/><path d="M10 6.6v3.8l2.55 1.55" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg><span>적립 중</span></span><span class="conchzzk-logpower-timer" hidden><svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 3.25a6.75 6.75 0 1 0 0 13.5 6.75 6.75 0 0 0 0-13.5Z" stroke="currentColor" stroke-width="1.7"/><path d="M10 6.6v3.8l2.55 1.55" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="conchzzk-logpower-claimed" hidden>획득</span><span class="conchzzk-logpower-time">60:00</span></span>';

      badge.onclick = function (e) {
        e.preventDefault();
        e.stopPropagation();

        chrome.storage.local.get({ logpowerBadgeAction: "popup" }, (data) => {
          const action = data.logpowerBadgeAction;

          switch (action) {
            case "popup":
              showLogPowerBalancesPopup();
              break;
            case "navigate":
              // 통나무 파워 페이지로 이동
              window.open(
                "https://game.naver.com/profile#channel_power",
                "_blank",
              );
              break;
            case "none":
            default:
              // 아무것도 하지 않음
              break;
          }
        });
      };

      parentEl.parentElement.style.flexWrap = "wrap";
      parentEl.style.flexWrap = "wrap";
      parentEl.appendChild(badge);
      queueMicrotask(() => (isConChzzkInsertion = false));
    }
    return badge;
  }

  function isBadgeMutation(mutation) {
    const badge = document.getElementById(BADGE_ID);
    if (!badge) return false;

    if (badge.contains(mutation.target)) return true;

    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return nodes.some((node) => node === badge || badge.contains(node));
  }

  function updateAmountText(badge, amount) {
    const el = badge?.querySelector(".conchzzk-logpower-text");
    if (!el) return;

    const txt = formatCompactPower(amount);
    if (el.textContent !== txt) el.textContent = txt;
    el.title = KR(amount);
  }

  function setTimerVisible(badge, visible) {
    const timer = badge?.querySelector(".conchzzk-logpower-timer");
    if (timer) timer.hidden = !visible;
  }

  function setTimerCountdownVisible(badge, visible) {
    const timer = badge?.querySelector(".conchzzk-logpower-timer");
    const timeEl = timer?.querySelector(".conchzzk-logpower-time");
    const iconEl = timer?.querySelector("svg");
    if (timeEl) timeEl.hidden = !visible;
    if (iconEl) iconEl.hidden = !visible;
  }

  function setWatchRewardProgressVisible(badge, visible) {
    const progress = badge?.querySelector(".conchzzk-logpower-progress");
    if (progress) progress.hidden = !visible;
  }

  function findChatProfileUrl(channelId) {
    if (!channelId || typeof performance?.getEntriesByType !== "function") {
      return "";
    }

    const entries = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .reverse();

    for (const name of entries) {
      try {
        const url = new URL(name);
        if (
          url.origin !== "https://comm-api.game.naver.com" ||
          !url.pathname.includes("/profile") ||
          url.searchParams.get("streamingChannelId") !== channelId ||
          url.searchParams.get("chatType") !== "STREAMING"
        ) {
          continue;
        }
        return url.toString();
      } catch (_) {}
    }
    return "";
  }

  function applyWatchRewardStatus(status) {
    if (!status?.channelId) return;

    const here = extractChannelId();
    if (!here || here !== status.channelId) return;

    const active = !!status.active;
    const badge = document.getElementById(BADGE_ID);
    const hourTimerVisible =
      watchHourTimerChannelId === status.channelId &&
      watchHourTimerEndsAt > Date.now();
    setWatchRewardProgressVisible(badge, active && !hourTimerVisible);
  }

  function stopLogPowerLiveIndicators(channelId) {
    const here = extractChannelId();
    if (!channelId || !here || here !== channelId) return;

    watchHourTimerChannelId = null;
    watchHourTimerEndsAt = 0;
    watchHourRestoreChannelId = channelId;
    watchRewardTrackingChannelId = channelId;
    watchRewardStatusRestoreChannelId = channelId;

    if (watchHourTimerInterval) {
      clearInterval(watchHourTimerInterval);
      watchHourTimerInterval = null;
    }
    if (watchHourClaimedLabelTimer) {
      clearTimeout(watchHourClaimedLabelTimer);
      watchHourClaimedLabelTimer = null;
    }

    const badge = document.getElementById(BADGE_ID);
    setTimerVisible(badge, false);
    setWatchRewardProgressVisible(badge, false);
    const claimedEl = badge?.querySelector(".conchzzk-logpower-claimed");
    if (claimedEl) claimedEl.hidden = true;
    setTimerCountdownVisible(badge, true);
  }

  function resetLogPowerDisplayRestoreState() {
    watchHourRestoreChannelId = null;
    watchRewardTrackingChannelId = null;
    watchRewardStatusRestoreChannelId = null;
  }

  function renderWatchHourTimer() {
    if (!watchHourTimerEndsAt) return;

    const badge = document.getElementById(BADGE_ID);
    const remaining = watchHourTimerEndsAt - Date.now();
    if (remaining <= 0) {
      watchHourTimerChannelId = null;
      watchHourTimerEndsAt = 0;
      if (watchHourTimerInterval) {
        clearInterval(watchHourTimerInterval);
        watchHourTimerInterval = null;
      }
      setTimerVisible(badge, false);
      return;
    }
    if (!badge) return;

    const here = extractChannelId();
    if (here !== watchHourTimerChannelId) {
      setTimerVisible(badge, false);
      return;
    }

    const timeEl = badge.querySelector(".conchzzk-logpower-time");
    if (timeEl) timeEl.textContent = formatTimer(remaining);
    setTimerVisible(badge, true);
    const claimedEl = badge.querySelector(".conchzzk-logpower-claimed");
    setTimerCountdownVisible(badge, !claimedEl || claimedEl.hidden);
    setWatchRewardProgressVisible(badge, false);
  }

  function startWatchHourTimer(
    channelId,
    startedAt = Date.now(),
    { endsAt = startedAt + 60 * 60 * 1000, showClaimed = true } = {},
  ) {
    if (!channelId) return;

    watchHourTimerChannelId = channelId;
    watchHourTimerEndsAt = endsAt;
    watchHourRestoreChannelId = channelId;

    const host = findContainer();
    if (host && !displayPaused && showClaimed) {
      const badge = upsertBadge(host);
      const claimedEl = badge.querySelector(".conchzzk-logpower-claimed");
      if (claimedEl) {
        claimedEl.hidden = false;
        if (watchHourClaimedLabelTimer) {
          clearTimeout(watchHourClaimedLabelTimer);
        }
        watchHourClaimedLabelTimer = setTimeout(() => {
          claimedEl.hidden = true;
          renderWatchHourTimer();
          watchHourClaimedLabelTimer = null;
        }, 5000);
      }
    }

    setWatchRewardProgressVisible(document.getElementById(BADGE_ID), false);
    if (watchHourTimerInterval) clearInterval(watchHourTimerInterval);
    renderWatchHourTimer();
    watchHourTimerInterval = setInterval(renderWatchHourTimer, 1000);
  }

  async function startWatchRewardTracking(initialAmount) {
    const channelId = extractChannelId();
    if (!channelId || !Number.isFinite(Number(initialAmount))) return;
    if (watchRewardTrackingInFlight) return;
    if (watchRewardTrackingChannelId === channelId) return;

    watchRewardTrackingInFlight = true;
    try {
      const res = await chrome.runtime
        .sendMessage({
          type: "START_LOG_POWER_WATCH_REWARD_TRACKING",
          channelId,
          initialAmount: Number(initialAmount),
          profileUrl: findChatProfileUrl(channelId),
        })
        .catch(() => null);
      watchRewardTrackingChannelId = channelId;
      if (res?.status) applyWatchRewardStatus(res.status);
    } finally {
      watchRewardTrackingInFlight = false;
    }
  }

  async function restoreWatchRewardStatus() {
    const channelId = extractChannelId();
    if (!channelId || watchRewardStatusRestoreInFlight) return;
    if (watchRewardStatusRestoreChannelId === channelId) return;

    watchRewardStatusRestoreInFlight = true;
    watchRewardStatusRestoreChannelId = channelId;
    try {
      const res = await chrome.runtime
        .sendMessage({
          type: "GET_LOG_POWER_WATCH_REWARD_STATUS",
          channelId,
        })
        .catch(() => null);
      if (res?.status) applyWatchRewardStatus(res.status);
    } finally {
      watchRewardStatusRestoreInFlight = false;
    }
  }

  async function restoreWatchHourTimer() {
    const channelId = extractChannelId();
    if (!channelId || watchHourRestoreInFlight) return;
    if (watchHourRestoreChannelId === channelId) return;

    watchHourRestoreInFlight = true;
    watchHourRestoreChannelId = channelId;
    try {
      const res = await chrome.runtime
        .sendMessage({
          type: "GET_LOG_POWER_WATCH_HOUR_TIMER",
          channelId,
        })
        .catch(() => null);
      const timer = res?.timer;
      const endsAt = Number(timer?.endsAt);
      if (!timer || !Number.isFinite(endsAt) || endsAt <= Date.now()) return;

      startWatchHourTimer(channelId, Number(timer.startedAt) || Date.now(), {
        endsAt,
        showClaimed: false,
      });
    } finally {
      watchHourRestoreInFlight = false;
    }
  }

  async function render() {
    if (displayPaused) {
      // 표시 끔이면 배지 제거 후 종료
      removeBadge();
      return;
    }

    // 라이브 페이지가 아니면 실행하지 않음
    if (!/\/live\/[a-f0-9]{32}/i.test(location.href)) {
      return;
    }

    const host = findContainer();
    if (!host) return;

    // 입력 영역이 교체되었으면(넓은화면 토글 등) 좁은 옵저버를 새 영역에 재부착.
    const currentArea = window.__conchzzkDom.findChatInputArea();
    if (
      currentArea &&
      (currentArea !== observedInputArea || !observedInputArea?.isConnected)
    ) {
      attachObserverTo(currentArea);
    }

    const badge = upsertBadge(host);
    const amt = await fetchChannelLogPower();

    if (amt != null) {
      updateAmountText(badge, amt);
      startWatchRewardTracking(amt);
    }
    restoreWatchHourTimer();
    restoreWatchRewardStatus();
    renderWatchHourTimer();
    applyTooltip();
  }

  // render()는 전체 구조 스캔 + 비동기 작업을 포함하므로 디바운스로 호출 빈도 제한.
  const debouncedRender = window.__conchzzkDom.debounce(() => render(), 400);

  // 좁은 옵저버가 감시 중인 입력 영역(도구 줄 포함). 이 영역이 DOM에서
  // 교체되면 옵저버를 재부착해야 하므로 추적해 둔다.
  let observedInputArea = null;
  // 입력 영역이 아직 없을 때만 잠깐 사용하는 폴링 타이머.
  let inputAreaWaitTimer = null;

  // 채팅 메시지 컨테이너 전체가 아니라, 통나무 파워 배지/타이머를 주입하는
  // 입력 영역(도구 줄 _tools 포함)만 좁게 감시한다. 채팅 메시지 변이는
  // 이 영역 밖이라 콜백을 깨우지 않아 CPU/메모리 부담이 크게 줄어든다.
  function attachObserverTo(area) {
    if (mo) {
      mo.disconnect();
      mo = null;
    }
    observedInputArea = area;
    mo = new MutationObserver((mutations) => {
      if (isConChzzkInsertion) return;
      if (mutations.length && mutations.every(isBadgeMutation)) return;
      // 입력 영역 내부 변경(후원 버튼 재배치 등)을 합쳐서 렌더 호출
      debouncedRender();
    });
    mo.observe(area, { childList: true, subtree: true });
  }

  // 좁은 옵저버와 대기 폴링을 모두 정리.
  function stopObserver() {
    if (mo) {
      mo.disconnect();
      mo = null;
    }
    observedInputArea = null;
    if (inputAreaWaitTimer) {
      clearInterval(inputAreaWaitTimer);
      inputAreaWaitTimer = null;
    }
  }

  function ensureObserver() {
    if (displayPaused) return;
    // 이미 살아있는 입력 영역을 감시 중이면 그대로 둔다.
    if (mo && observedInputArea && observedInputArea.isConnected) return;

    const area = window.__conchzzkDom.findChatInputArea();
    if (area) {
      if (inputAreaWaitTimer) {
        clearInterval(inputAreaWaitTimer);
        inputAreaWaitTimer = null;
      }
      attachObserverTo(area);
      return;
    }

    // 입력 영역이 아직 없으면(페이지 진입 직후 등) 나타날 때까지 짧게 폴링.
    // body 전체를 subtree로 감시하지 않으므로 채팅 변이의 영향을 받지 않는다.
    if (!inputAreaWaitTimer) {
      inputAreaWaitTimer = setInterval(() => {
        if (displayPaused || !/\/live\/[a-f0-9]{32}/i.test(location.href)) {
          clearInterval(inputAreaWaitTimer);
          inputAreaWaitTimer = null;
          return;
        }
        const a = window.__conchzzkDom.findChatInputArea();
        if (a) {
          clearInterval(inputAreaWaitTimer);
          inputAreaWaitTimer = null;
          attachObserverTo(a);
          render();
        }
      }, 1000);
    }
  }

  // URL 변경을 감지하고 뱃지를 다시 렌더링하는 함수
  function handleNavigation() {
    // 라이브 페이지인 경우에만 옵저버를 활성화하고 렌더링
    if (/\/live\/[a-f0-9]{32}/i.test(location.href)) {
      ensureObserver();
      render();
    } else {
      // 라이브를 벗어나면 좁은 옵저버/폴링을 정리하고 배지 제거.
      stopObserver();
      removeBadge();
    }
  }

  chrome.runtime.onMessage.addListener((request, _sender, _sendResponse) => {
    if (request?.type === "LOG_POWER_WATCH_REWARD_STATUS") {
      applyWatchRewardStatus(request);
      return;
    }

    if (request?.type === "LOG_POWER_LIVE_ENDED") {
      stopLogPowerLiveIndicators(request.channelId);
      return;
    }

    if (request?.type !== "CHANNEL_LOG_POWER_UPDATED") return;

    // 현재 탭이 보고 있는 채널과 일치할 때만 동작
    const here = extractChannelId();
    if (!here || here !== request.channelId) return;

    // 1) 캐시 무효화
    cachedAmount = null;
    lastFetchedAt = 0;
    lastRenderedHref = null;

    // 2) 즉시 UI에 새 값을 반영 → 체감상 "바로 반영"
    const host = findContainer();
    if (host) {
      const badge = upsertBadge(host);
      if (typeof request.newAmount === "number") {
        updateAmountText(badge, request.newAmount);
      }
    }

    if (request.watchHourClaimed) {
      const startedAt = Number(request.watchHourTimerStartedAt) || Date.now();
      const endsAt = Number(request.watchHourTimerEndsAt);
      startWatchHourTimer(request.channelId, startedAt, {
        endsAt: Number.isFinite(endsAt) ? endsAt : startedAt + 60 * 60 * 1000,
      });
    }

    // 3) 서버 반영이 느릴 수 있으니 재검증 렌더(즉시 + 약간 딜레이 둘 다 권장)
    render(); // 한번 즉시 시도
    setTimeout(render, 1200); // 잠시 후 다시(최종 일치 보정)
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[DISP_KEY]) return;
    displayPaused = !!changes[DISP_KEY].newValue;

    if (displayPaused) {
      stopObserver();
      removeBadge();
    } else {
      resetLogPowerDisplayRestoreState();
      ensureObserver();
      render();
    }
  });

  // 스크립트 초기화 함수
  function init() {
    chrome.storage.local.get({ [DISP_KEY]: false }, (data) => {
      displayPaused = !!data[DISP_KEY];
      if (displayPaused) {
        stopObserver();
        removeBadge();
      } else {
        ensureObserver();
        render();
      }
    });

    // SPA 네비게이션 감지 로직
    const originalPushState = history.pushState;
    history.pushState = function () {
      originalPushState.apply(this, arguments);
      setTimeout(handleNavigation, 0);
    };

    const originalReplaceState = history.replaceState;
    history.replaceState = function () {
      originalReplaceState.apply(this, arguments);
      setTimeout(handleNavigation, 0);
    };

    window.addEventListener("popstate", handleNavigation);

    // URL 변경을 놓치지 않기 위한 폴백(주기적인 체크)
    setInterval(() => {
      if (location.href !== lastHrefForPolling) {
        lastHrefForPolling = location.href;
        handleNavigation();
      }
    }, 500);

    // 탭이 다시 활성화될 때 렌더링
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        handleNavigation();
      }
    });

    // 초기 실행
    handleNavigation();
  }

  init(); // 즉시 초기화 함수 실행
})();

// === 통나무 파워 버튼 자동 감지/처리 ===
(function setupAutoPowerClaim() {
  // 라이브 페이지 여부
  function isLivePage() {
    return location.pathname.startsWith("/live/");
  }

  // 현재 URL에서 channelId 추출
  function getChannelIdFromUrl() {
    const m = location.pathname.match(/\/live\/([a-f0-9]{32})/i);
    return m ? m[1] : null;
  }

  let lastHandledAt = 0;

  // [class*=live_chatting_power_button__]가 보이면:
  async function clickPowerButtonIfExists() {
    if (!isLivePage()) return;

    const btn = window.__conchzzkDom.findPowerButton();
    if (!btn || btn.__conchzzkHandled) return;

    // 과열 방지(스팸 클릭/요청 방지)
    const now = Date.now();
    if (now - lastHandledAt < 5000) return;
    lastHandledAt = now;
    btn.__conchzzkHandled = true;

    const hidePopup = () => {
      try {
        btn.parentElement.style.display = "none";
      } catch (_) {}
    };

    const channelId = getChannelIdFromUrl();
    if (channelId) {
      // background에게 “이 채널의 claims를 지금 확인해 달라” 요청.
      // 설정에서 자동 획득이 꺼져 있으면(allowed=false) 보상 팝업을 숨기지 않아
      // 사용자가 직접 획득할 수 있게 둔다.
      try {
        chrome.runtime.sendMessage(
          { type: "LOG_POWER_CHECK_NOW", channelId },
          (res) => {
            void chrome.runtime.lastError; // 응답 에러 무시
            if (res && res.allowed === false) return; // 자동 획득 OFF → 팝업 유지
            hidePopup();
          },
        );
      } catch (e) {
        // 확장 업데이트 직후 고아 컨텍스트일 때 발생
        console.warn("[LOG_POWER_CHECK_NOW] dropped:", String(e?.message || e));
      }
    } else {
      hidePopup();
    }

    // 쿨다운 후 다시 처리 가능
    setTimeout(() => {
      btn.__conchzzkHandled = false;
    }, 5000);
  }

  let powerMo = null;
  let powerPollInterval = null;
  let observedPowerArea = null;

  function startPowerObserver() {
    if (document.hidden) return;

    // 5초 폴링은 옵저버 부착 여부와 무관하게 백업으로 항상 유지한다.
    // 또한 입력 영역이 아직 없으면 폴링 시점에 옵저버 부착을 재시도한다.
    if (!powerPollInterval) {
      powerPollInterval = setInterval(() => {
        clickPowerButtonIfExists();
        if (document.hidden) return;
        // 입력 영역이 교체되어 죽은 노드를 감시 중이면 옵저버를 재부착.
        if (powerMo && observedPowerArea && !observedPowerArea.isConnected) {
          powerMo.disconnect();
          powerMo = null;
          observedPowerArea = null;
        }
        if (!powerMo) attachPowerObserver();
      }, 5000);
    }

    attachPowerObserver();
  }

  // 채팅 메시지 컨테이너 전체(#aside-chatting)가 아니라, 보상 팝업이 뜨는
  // 입력 영역(도구 줄 포함)만 좁게 감시한다. 메시지 변이는 콜백을 깨우지 않는다.
  function attachPowerObserver() {
    if (powerMo || document.hidden) return;
    const root = window.__conchzzkDom.findChatInputArea();
    if (!root) return; // 입력 영역이 생기면 폴링 콜백이 다시 시도한다.

    const debouncedCheck = window.__conchzzkDom.debounce(() => {
      if (document.hidden) return;
      const btn = window.__conchzzkDom.findPowerButton();
      if (btn) clickPowerButtonIfExists();
    }, 500);
    powerMo = new MutationObserver(() => {
      if (document.hidden) return;
      debouncedCheck();
    });
    observedPowerArea = root;
    powerMo.observe(root, { childList: true, subtree: true });
  }
  function stopPowerObserver() {
    // 1. 인터벌 타이머 정리
    if (powerPollInterval) {
      clearInterval(powerPollInterval);
      powerPollInterval = null;
    }

    // 2. 기존 옵저버 정리
    if (powerMo) {
      powerMo.disconnect();
      powerMo = null;
    }
    observedPowerArea = null;
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPowerObserver();
    else startPowerObserver();
  });
  startPowerObserver();
})();

// 1) 하루 1회 Opening 스냅샷
async function snapshotDailyOpeningOnce() {
  const todayKey = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const storageKey = `logpower_open_${todayKey}`;

  const got = await chrome.storage.local.get(storageKey);
  if (got[storageKey]) return; // 이미 저장됨

  // balances 호출
  const res = await fetch(
    "https://api.chzzk.naver.com/service/v1/log-power/balances",
    { credentials: "include" },
  );
  const json = await res.json();
  const arr = json?.content?.data || [];

  // channelId -> {amount, name, imageUrl, verifiedMark}
  const openMap = Object.fromEntries(
    arr.map((x) => [
      x.channelId,
      {
        amount: Number(x.amount) || 0,
        name: x.channelName || "알 수 없음",
        imageUrl: x.channelImageUrl || "icon_128.png",
        verifiedMark: !!x.verifiedMark,
      },
    ]),
  );

  await chrome.storage.local.set({
    [storageKey]: { ts: Date.now(), map: openMap },
  });
}

async function ensureTodayOpeningSnapshot() {
  const todayKey = new Date().toISOString().slice(0, 10);
  const storageKey = `logpower_open_${todayKey}`;
  const got = await chrome.storage.local.get(storageKey);
  if (got[storageKey]) return true;
  try {
    await snapshotDailyOpeningOnce(); // 기존 함수 호출
    return true;
  } catch (_) {
    return false;
  }
}

// 페이지 상태와 무관하게 즉시 한 번 시도
ensureTodayOpeningSnapshot();

// 아직 문서가 로딩 중이면 DOMContentLoaded 때도 한 번 더
if (document.readyState === "loading") {
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      ensureTodayOpeningSnapshot();
    },
    { once: true },
  );
}

// 성공할 때까지 1분마다 재시도
const iv = setInterval(async () => {
  if (await ensureTodayOpeningSnapshot()) clearInterval(iv);
}, 60_000);
