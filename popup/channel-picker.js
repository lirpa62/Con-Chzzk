function initializeChannelNotificationSettings() {
  const wrapper = document.getElementById("channel-notification-settings-wrapper");
  if (!wrapper) return;

  const modes = wrapper.querySelectorAll('input[name="channel-notification-mode"]');
  const custom = document.getElementById("channel-notification-custom");
  const search = document.getElementById("channel-notification-search");
  const list = document.getElementById("channel-notification-list");
  const count = document.getElementById("channel-notification-count");
  const loadStatus = document.getElementById("channel-notification-load-status");
  const saveStatus = document.getElementById("channel-notification-save-status");
  const retry = document.getElementById("channel-notification-retry");
  const save = document.getElementById("channel-notification-save");
  const cancel = document.getElementById("channel-notification-cancel");
  const close = document.getElementById("channel-notification-close");
  const selectAll = document.getElementById("channel-notification-select-all");
  const clear = document.getElementById("channel-notification-clear");
  const remote = document.getElementById("off-all-notification-btn");
  const selectedPanel = document.getElementById("channel-notification-selected");
  const selectedList = document.getElementById("channel-notification-selected-list");
  const selectedCount = document.getElementById("channel-notification-selected-count");
  const selectedEmpty = document.getElementById("channel-notification-selected-empty");
  const selectedClear = document.getElementById("channel-notification-selected-clear");
  const title = document.getElementById("channel-notification-settings-title");
  const selectedLabel = document.getElementById("channel-notification-selected-label");
  const channelCheckboxes = new Map();
  const selectedRows = new Map();
  let channels = [];
  let knownChannels = new Map();
  let selected = new Set();
  const purpose = new URLSearchParams(location.search).get("purpose") === "bookmarks" ? "bookmarks" : "notifications";
  let mode = "chzzk";
  let saving = false;
  let generation = 0;

  const renderSelection = (revealId) => {
    count.textContent = `${channels.filter((channel) => selected.has(channel.id)).length} / ${channels.length}개 선택`;
    selectedCount.textContent = String(selected.size);
    clear.disabled = selectedClear.disabled = saving || selected.size === 0;
    for (const [id, checkbox] of channelCheckboxes) checkbox.checked = selected.has(id);

    const scrollTop = selectedList.scrollTop;
    const channelsById = knownChannels;
    const fragment = document.createDocumentFragment();
    let revealRow;
    for (const id of selectedRows.keys()) {
      if (!selected.has(id)) selectedRows.delete(id);
    }
    for (const id of selected) {
      const channel = channelsById.get(id);
      let entry = selectedRows.get(id);
      if (!entry) {
        const row = document.createElement("div");
        row.className = "channel-notification-selected-row";
        const image = createChannelListImage(channel?.image);
        const name = document.createElement("span");
        name.textContent = channel?.name || id;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "해제";
        remove.addEventListener("click", () => {
          const index = [...selected].indexOf(id);
          selected.delete(id);
          renderSelection();
          const buttons = selectedList.querySelectorAll("button");
          if (buttons.length) buttons[Math.min(index, buttons.length - 1)].focus();
          else search.focus();
        });
        row.append(image, name, remove);
        entry = { row, image, name, remove, imageSource: channel?.image };
        selectedRows.set(id, entry);
      }
      // 이미 로드된 프로필 요소를 유지하고 URL이 바뀐 경우에만 다시 요청한다.
      if (channel) {
        entry.name.textContent = channel.name;
        if (entry.imageSource !== channel.image) {
          const image = createChannelListImage(channel.image);
          entry.image.replaceWith(image);
          entry.image = image;
          entry.imageSource = channel.image;
        }
      }
      entry.row.title = entry.name.textContent;
      entry.remove.disabled = saving;
      entry.remove.setAttribute("aria-label", `${entry.name.textContent} 선택 해제`);
      fragment.appendChild(entry.row);
      if (id === revealId) revealRow = entry.row;
    }
    selectedList.replaceChildren(fragment);
    selectedList.scrollTop = scrollTop;
    selectedEmpty.classList.toggle("hidden", selected.size > 0);
    revealRow?.scrollIntoView({ block: "nearest" });
  };

  const render = () => {
    const isBookmarks = purpose === "bookmarks";
    const isCustom = isBookmarks || mode === "custom";
    wrapper.classList.toggle("is-custom", isCustom);
    wrapper.classList.toggle("is-bookmark-picker", isBookmarks);
    title.textContent = isBookmarks ? "북마크 채널 선택" : "채널 알림 설정";
    document.title = `${title.textContent} - 콘치즈`;
    selectedLabel.textContent = isBookmarks ? "북마크 채널" : "선택한 채널";
    custom.classList.toggle("hidden", !isCustom);
    selectedPanel.classList.toggle("hidden", !isCustom);
    modes.forEach((radio) => { radio.checked = radio.value === mode; });
    const query = search.value.trim().toLocaleLowerCase();
    const visible = channels.filter((channel) => channel.name.toLocaleLowerCase().includes(query));
    selectAll.disabled = saving || channels.length === 0;
    const scrollTop = list.scrollTop;
    list.replaceChildren();
    channelCheckboxes.clear();
    for (const channel of visible) {
      const row = document.createElement("label");
      row.className = "channel-notification-row";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = selected.has(channel.id);
      checkbox.disabled = saving;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selected.add(channel.id);
        else selected.delete(channel.id);
        renderSelection(checkbox.checked ? channel.id : undefined);
      });
      channelCheckboxes.set(channel.id, checkbox);
      const image = createChannelListImage(channel.image);
      const name = document.createElement("span");
      name.textContent = channel.name;
      row.append(checkbox, image, name);
      list.appendChild(row);
    }
    if (channels.length && !visible.length) {
      const empty = document.createElement("p");
      empty.textContent = "검색 결과가 없습니다.";
      list.appendChild(empty);
    }
    list.scrollTop = scrollTop;
    renderSelection();
  };

  const setSaving = (value) => {
    saving = value;
    save.disabled = cancel.disabled = close.disabled = remote.disabled = value;
    wrapper.querySelector("fieldset").disabled = value;
    search.disabled = value;
    retry.disabled = value;
    save.textContent = value ? "적용 중…" : purpose === "bookmarks" ? "북마크 저장" : "저장";
    render();
  };

  const loadChannels = async (currentGeneration) => {
    loadStatus.textContent = "팔로잉 채널을 불러오는 중…";
    retry.classList.add("hidden");
    try {
      const response = await chrome.runtime.sendMessage({ type: "GET_FOLLOWING_NOTIFICATION_CHANNELS" });
      if (currentGeneration !== generation) return;
      if (!response?.ok) throw new Error(response?.error || "팔로잉 채널을 불러오지 못했습니다.");
      channels = response.channels;
      channels.forEach((channel) => knownChannels.set(channel.id, channel));
      loadStatus.textContent = channels.length ? "" : "팔로잉 채널이 없습니다.";
      render();
    } catch (error) {
      if (currentGeneration !== generation) return;
      loadStatus.textContent = error.message;
      retry.classList.remove("hidden");
    }
  };

  const dismiss = () => {
    if (saving) return;
    generation++;
    window.close();
  };

  const open = async () => {
    if (saving) return;
    const currentGeneration = ++generation;
    saveStatus.textContent = "";
    loadStatus.textContent = "설정을 불러오는 중…";
    search.value = "";
    channels = [];
    knownChannels = new Map();
    setSaving(true);
    try {
      const data = purpose === "bookmarks"
        ? await chrome.runtime.sendMessage({ type: "bookmark:list" })
        : await chrome.storage.local.get("channelNotificationSettings");
      if (currentGeneration !== generation) return;
      if (purpose === "bookmarks") {
        if (!data?.ok) throw new Error(data?.error || "북마크 목록을 불러오지 못했습니다.");
        const bookmarks = data.bookmarks || [];
        selected = new Set(bookmarks.map((bookmark) => bookmark.channelId));
        knownChannels = new Map(bookmarks.map((bookmark) => [bookmark.channelId, {
          id: bookmark.channelId, name: bookmark.name, image: bookmark.image,
        }]));
        mode = "custom";
      } else {
        const settings = data.channelNotificationSettings || {};
        mode = ["chzzk", "custom", "off"].includes(settings.mode) ? settings.mode : "chzzk";
        selected = new Set(settings.channelIds || []);
      }
      // 창 너비는 CSS로 고정하고 저장된 모드에 맞춰 내용만 표시한다.
      setSaving(false);
      (purpose === "bookmarks" ? search : wrapper.querySelector('input[name="channel-notification-mode"]:checked')).focus();
      loadChannels(currentGeneration);
    } catch (error) {
      setSaving(false);
      saveStatus.textContent = "설정을 불러오지 못했습니다. 창을 닫고 다시 시도해주세요.";
      save.disabled = true;
    }
  };
  modes.forEach((radio) => radio.addEventListener("change", () => {
    mode = radio.value;
    render();
  }));
  search.addEventListener("input", () => {
    list.scrollTop = 0;
    render();
  });
  selectAll.addEventListener("click", () => {
    channels.forEach((channel) => selected.add(channel.id));
    renderSelection();
  });
  const clearSelection = () => {
    selected.clear();
    renderSelection();
    search.focus();
  };
  clear.addEventListener("click", clearSelection);
  selectedClear.addEventListener("click", clearSelection);
  retry.addEventListener("click", () => loadChannels(++generation));
  close.addEventListener("click", dismiss);
  cancel.addEventListener("click", dismiss);
  wrapper.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    } else if (event.key === "Tab") {
      const focusable = [...wrapper.querySelectorAll('button:not(:disabled), input:not(:disabled)')]
        .filter((element) => element.getClientRects().length);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    }
  });
  save.addEventListener("click", async () => {
    saveStatus.textContent = "";
    setSaving(true);
    try {
      const response = await chrome.runtime.sendMessage(purpose === "bookmarks" ? {
        type: "bookmark:saveSelection",
        channelIds: [...selected],
      } : {
        type: "SET_CHANNEL_NOTIFICATION_SETTINGS",
        settings: { mode, channelIds: [...selected] },
      });
      if (!response?.ok) throw new Error(response?.error || "설정을 저장하지 못했습니다.");
      setSaving(false);
      dismiss();
    } catch (error) {
      setSaving(false);
      saveStatus.textContent = error.message;
    }
  });
  open();
}

function initializeRemoteNotificationAction() {
  const offAllNotificationWrapper = document.getElementById("off-all-notification-check-wrapper");
  const closeOffAllNotificationBtn = document.querySelector(
    "#off-all-notification-check .close-btn"
  );
  if (closeOffAllNotificationBtn) {
    closeOffAllNotificationBtn.addEventListener("click", () => {
      offAllNotificationWrapper.style.display = "none";
    });
  }

  const offAllNotificationBtn = document.getElementById(
    "off-all-notification-btn"
  );
  if (offAllNotificationBtn) {
    offAllNotificationBtn.addEventListener("click", () => {
      offAllNotificationWrapper.style.display = "flex";
    });
  }

  const offAllNotificationConfirmBtn = document.getElementById(
    "off-all-notification-confrim-btn"
  );
  if (offAllNotificationConfirmBtn) {
    offAllNotificationConfirmBtn.addEventListener("click", async () => {
      const originalButtonText = offAllNotificationConfirmBtn.textContent;

      try {
        const tabs = await chrome.tabs.query({
          active: true,
          url: "https://chzzk.naver.com/*",
        });

        if (tabs.length === 0) {
          alert("알림을 끄기 위해 치지직 탭을 먼저 열어주세요.");
          offAllNotificationWrapper.style.display = "none";
          return; // 함수를 여기서 종료
        }

        const chzzkTabId = tabs[0].id;

        // --- 핸드셰이크 로직 시작 ---
        try {
          // 1. "준비됐니?" 라고 PING 메시지를 보냄
          const response = await chrome.tabs.sendMessage(chzzkTabId, {
            type: "PING",
          });
          // 2. "준비됐다"는 응답을 확인
          if (response?.status !== "ready") {
            throw new Error(
              "content.js가 응답했지만, 준비되지 않은 상태입니다."
            );
          }
        } catch (e) {
          // PING 메시지 전송에 실패하면 (연결 오류 등), 사용자에게 알리고 작업을 중단
          console.error("Content script 연결 실패:", e.message);
          alert(
            "치지직 페이지가 아직 로딩 중입니다. 잠시 후 다시 시도하거나 페이지를 새로고침 해주세요."
          );
          return; // 함수를 여기서 종료
        }

        // 2. 버튼을 비활성화하고 텍스트를 변경해 처리 중임을 알림
        closeOffAllNotificationBtn.style.visibility = "hidden";
        offAllNotificationConfirmBtn.disabled = true;
        offAllNotificationConfirmBtn.textContent = "처리 중...";

        // 핸드셰이크에 성공했으므로, 이제 안전하게 실제 명령을 보냄
        // 3. 찾은 탭(content.js)으로 메시지를 보냄
        chrome.tabs.sendMessage(chzzkTabId, {
          type: "TURN_OFF_ALL_NOTIFICATIONS",
        });

        // 메시지를 보낸 후 1.5초 정도 기다렸다가 창을 닫아
        // 사용자에게 작업이 시작되었음을 인지시킴
        await new Promise((resolve) => setTimeout(resolve, 1500));
      } catch (error) {
        console.error("알림을 끄는 도중 에러 발생:", error);
      } finally {
        // 4. 작업이 성공하든 실패하든, 버튼 상태를 원래대로 복구
        closeOffAllNotificationBtn.style.visibility = "visible";
        offAllNotificationConfirmBtn.disabled = false;
        offAllNotificationConfirmBtn.textContent = originalButtonText;

        // 5. 모든 작업이 끝난 후 확인 창을 닫음
        offAllNotificationWrapper.style.display = "none";
      }
    });
  }

}

initializeRemoteNotificationAction();
initializeChannelNotificationSettings();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.popupTheme) {
    document.documentElement.dataset.theme = changes.popupTheme.newValue === "dark" ? "dark" : "light";
  }
});
