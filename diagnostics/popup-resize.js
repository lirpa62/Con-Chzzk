// 채널 선택 창의 DevTools > Sources > Snippets에서 수동 실행한다.
// 재현 후 Console: copy(__conChzzkPopupDiag.stop())
(() => {
  const KEY = "__conChzzkPopupDiag";
  const PICKER = "#channel-notification-settings-wrapper";
  const PANEL = ".channel-notification-panel";
  if (typeof document === "undefined" || !document.querySelector(PICKER)) {
    throw new Error("채널 알림 설정 또는 북마크 채널 선택 창을 검사하고 channel-picker.html 실행 대상에서 실행해주세요.");
  }
  window[KEY]?.stop?.();

  const started = performance.now();
  const MAX_FRAMES = 200;
  const MAX_EVENTS = 400;
  const frames = [];
  const events = [];
  const disposers = [];
  const observers = [];
  const labels = new Map();
  let running = true;
  let stoppedReport;
  let raf = 0;
  let until = 0;
  let previousFrame = 0;
  let lastSignature = "";
  let timer;
  const counters = {
    sampledFrames: 0, panelMissingSamples: 0, clippedSamples: 0,
    headerOccludedSamples: 0, maxFrameGapMs: 0, frameGapsOver50ms: 0,
    longTasks: 0, longestTaskMs: 0, diagnosticReadMs: 0, maxDiagnosticReadMs: 0,
    droppedFrames: 0, droppedEvents: 0,
  };
  const round = (value) => Math.round(value * 10) / 10;
  const elapsed = () => round(performance.now() - started);
  const boundedPush = (items, value, limit, dropped) => {
    if (items.length >= limit) { items.shift(); counters[dropped]++; }
    items.push(value);
  };
  const event = (type, data = {}) => {
    if (running) boundedPush(events, { t: elapsed(), type, ...data }, MAX_EVENTS, "droppedEvents");
  };
  const label = (node) => {
    if (!node) return null;
    if (labels.has(node)) return labels.get(node);
    // 채널명, 이미지 URL, 채널별 data 속성은 기록하지 않는다.
    const id = node.id || "";
    return /^(channel-notification-|bookmark-|bookmarks-|control-|settings-|off-all-notification)/.test(id)
      ? `#${id}` : node.tagName?.toLowerCase() || "node";
  };
  const describe = (node) => {
    if (!node) return null;
    const box = node.getBoundingClientRect();
    const css = getComputedStyle(node);
    return {
      connected: node.isConnected,
      classes: typeof node.className === "string" ? node.className.slice(0, 200) : "",
      rect: { x: round(box.x), y: round(box.y), w: round(box.width), h: round(box.height) },
      display: css.display, visibility: css.visibility, opacity: css.opacity,
      position: css.position, backdropFilter: css.backdropFilter,
      transform: css.transform, overflowX: css.overflowX, overflowY: css.overflowY,
      transitionProperty: css.transitionProperty, transitionDuration: css.transitionDuration,
    };
  };
  const visible = (state) => state?.connected && state.rect.w > 0 && state.rect.h > 0 &&
    state.display !== "none" && state.visibility === "visible" && Number(state.opacity) > 0;
  const readState = () => {
    const root = document.querySelector(PICKER);
    const panel = root?.querySelector(PANEL);
    const picker = describe(root);
    const content = describe(panel);
    const body = describe(document.body);
    const html = describe(document.documentElement);
    const expectedOpen = document.body.classList.contains("channel-picker-open") ||
      !!root && !root.classList.contains("hidden");
    let headerHit = null;
    if (content?.rect.w > 0 && content.rect.h > 0) {
      const x = Math.min(innerWidth - 1, Math.max(0, content.rect.x + 24));
      const y = Math.min(innerHeight - 1, Math.max(0, content.rect.y + 24));
      const hit = document.elementFromPoint(x, y);
      headerHit = { target: label(hit), insidePicker: !!hit && !!root?.contains(hit) };
    }
    return {
      expectedOpen,
      document: { visibility: document.visibilityState, focused: document.hasFocus() },
      viewport: {
        innerW: innerWidth, innerH: innerHeight, outerW: outerWidth, outerH: outerHeight,
        clientW: document.documentElement.clientWidth, clientH: document.documentElement.clientHeight,
        scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
        scrollX: round(scrollX), scrollY: round(scrollY),
        visualW: round(window.visualViewport?.width || 0), visualH: round(window.visualViewport?.height || 0),
        visualScale: window.visualViewport?.scale || 1, dpr: devicePixelRatio,
      },
      html, body, picker, panel: content, headerHit,
    };
  };
  const capture = (reason, gapMs = 0) => {
    const start = performance.now();
    const state = readState();
    if (state.expectedOpen) {
      if (![state.html, state.body, state.picker, state.panel].every(visible)) counters.panelMissingSamples++;
      const rect = state.panel?.rect;
      if (rect && (rect.x < -1 || rect.y < -1 || rect.x + rect.w > innerWidth + 1 || rect.y + rect.h > innerHeight + 1)) {
        counters.clippedSamples++;
      }
      if (state.headerHit && !state.headerHit.insidePicker) counters.headerOccludedSamples++;
    }
    const signature = JSON.stringify(state);
    if (signature !== lastSignature || gapMs > 50 || reason !== "frame") {
      boundedPush(frames, { t: elapsed(), reason, gapMs: round(gapMs), ...state }, MAX_FRAMES, "droppedFrames");
      lastSignature = signature;
    }
    const cost = performance.now() - start;
    counters.diagnosticReadMs += cost;
    counters.maxDiagnosticReadMs = Math.max(counters.maxDiagnosticReadMs, cost);
  };
  const tick = (now) => {
    raf = 0;
    if (!running) return;
    const gap = previousFrame ? now - previousFrame : 0;
    previousFrame = now;
    counters.sampledFrames++;
    counters.maxFrameGapMs = Math.max(counters.maxFrameGapMs, gap);
    if (gap > 50) counters.frameGapsOver50ms++;
    capture("frame", gap);
    if (performance.now() < until) raf = requestAnimationFrame(tick);
    else previousFrame = 0;
  };
  const burst = () => {
    if (!running) return;
    until = performance.now() + 1200;
    if (!raf) raf = requestAnimationFrame(tick);
  };
  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    disposers.push(() => target.removeEventListener(type, handler, options));
  };
  const metadata = {
    startedAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    extensionVersion: globalThis.chrome?.runtime?.getManifest?.().version || null,
    path: location.pathname.endsWith("/popup/popup.html") ? "/popup/popup.html" : "other",
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    theme: document.documentElement.dataset.theme || "unset",
    performanceEntryTypes: globalThis.PerformanceObserver?.supportedEntryTypes || [],
    initialLayout: readState(),
  };
  const report = () => stoppedReport || ({
    schema: 1, running, metadata, durationMs: elapsed(),
    summary: Object.fromEntries(Object.entries(counters).map(([key, value]) => [key, round(value)])),
    frames: frames.slice(), events: events.slice(),
    note: "DOM·크기·히트 테스트가 정상이어도 OS/GPU의 실제 픽셀이 정상임을 증명하지는 않습니다.",
  });
  const stop = () => {
    if (!running) return stoppedReport;
    capture("stop");
    event("stop");
    running = false;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    observers.forEach((observer) => observer.disconnect());
    disposers.forEach((dispose) => dispose());
    stoppedReport = report();
    console.info("[Con:Chzzk 진단 종료] copy(__conChzzkPopupDiag.stop())로 JSON을 복사하세요.", stoppedReport.summary);
    return stoppedReport;
  };
  window[KEY] = {
    get running() { return running; },
    mark(note = "flicker") {
      if (!running) return;
      event("mark", { note: String(note).slice(0, 100) });
      capture("mark");
      burst();
    },
    report, stop,
  };

  const targets = [document.documentElement, document.body, document.querySelector(PICKER), document.querySelector(PANEL)];
  targets.forEach((target, index) => { if (target) labels.set(target, ["html", "body", "picker", "panel"][index]); });
  const attributeValue = (name, value) => {
    if (value === null) return null;
    if (name !== "style") return value.slice(0, 200);
    const allowed = /(?:^|;)\s*(display|visibility|opacity|width|height|position|overflow|overflow-x|overflow-y)\s*:\s*([^;]*)/gi;
    return Object.fromEntries([...value.matchAll(allowed)].map((match) => [match[1].toLowerCase(), match[2].trim().slice(0, 100)]));
  };
  const mutations = new MutationObserver((records) => {
    // 한 작업 안에서 hidden을 붙였다 떼어도 oldValue로 변경 순서를 복원한다.
    const after = new Map();
    const changes = new Array(records.length);
    for (let i = records.length - 1; i >= 0; i--) {
      const record = records[i];
      if (record.type !== "attributes") {
        const related = [...record.addedNodes, ...record.removedNodes].some((node) =>
          node.nodeType === 1 && (labels.has(node) || node.querySelector?.(`${PICKER}, ${PANEL}`)));
        if (related) changes[i] = { node: label(record.target), childReplacement: true };
        continue;
      }
      let attributes = after.get(record.target);
      if (!attributes) after.set(record.target, attributes = new Map());
      const next = attributes.has(record.attributeName)
        ? attributes.get(record.attributeName) : record.target.getAttribute(record.attributeName);
      changes[i] = {
        node: label(record.target), attribute: record.attributeName,
        before: attributeValue(record.attributeName, record.oldValue),
        after: attributeValue(record.attributeName, next),
      };
      attributes.set(record.attributeName, record.oldValue);
    }
    changes.filter(Boolean).forEach((change) => event("mutation", change));
    if (changes.some(Boolean)) burst();
  });
  targets.filter(Boolean).forEach((target) => mutations.observe(target, {
    attributes: true, attributeFilter: ["class", "style", "hidden"], attributeOldValue: true,
    childList: true,
  }));
  observers.push(mutations);
  if (globalThis.ResizeObserver) {
    const resize = new ResizeObserver((entries) => {
      entries.forEach((entry) => event("element-resize", {
        node: label(entry.target), w: round(entry.contentRect.width), h: round(entry.contentRect.height),
      }));
      burst();
    });
    targets.filter(Boolean).forEach((target) => resize.observe(target));
    observers.push(resize);
  }
  if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes("longtask")) {
    const tasks = new PerformanceObserver((list) => list.getEntries().forEach((entry) => {
      counters.longTasks++;
      counters.longestTaskMs = Math.max(counters.longestTaskMs, entry.duration);
      event("longtask", { startMs: round(entry.startTime - started), durationMs: round(entry.duration) });
      burst();
    }));
    tasks.observe({ type: "longtask", buffered: false });
    observers.push(tasks);
  }
  listen(document, "click", (input) => {
    const target = input.target instanceof Element ? input.target : null;
    if (!target?.closest(`${PICKER}, #bookmarks-wrapper, #channel-notification-settings-btn, #bookmark-btn`)) return;
    const control = target.closest("button,input,label,[role=button]") || target;
    const radio = control.matches('input[type="radio"]') ? control : control.querySelector('input[type="radio"]');
    event("click", { control: label(control), mode: ["chzzk", "custom", "off"].includes(radio?.value) ? radio.value : null });
    burst();
  }, true);
  ["resize", "focus", "blur"].forEach((type) => listen(window, type, () => { event(type); burst(); }));
  listen(document, "visibilitychange", () => { event("visibility", { state: document.visibilityState }); burst(); });
  if (window.visualViewport) {
    listen(window.visualViewport, "resize", () => { event("visual-viewport-resize"); burst(); });
  }
  listen(window, "pagehide", () => { event("pagehide"); stop(); });
  capture("start");
  burst();
  timer = setTimeout(stop, 60000);
  console.info("[Con:Chzzk 진단 시작] 60초 안에 재현한 뒤 copy(__conChzzkPopupDiag.stop())를 실행하세요. 깜빡임 시점 표시: __conChzzkPopupDiag.mark()");
})();
