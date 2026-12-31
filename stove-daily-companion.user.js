// ==UserScript==
// @name         Stove Daily Companion
// @namespace    stove-daily-companion
// @version      1.0.30
// @updateURL    https://raw.githubusercontent.com/mihile/stove-daily-companion/main/stove-daily-companion.user.js
// @downloadURL  https://raw.githubusercontent.com/mihile/stove-daily-companion/main/stove-daily-companion.user.js
// @supportURL   https://github.com/mihile/stove-daily-companion/issues
// @description  스토브 일일 보상 확인·수령과 현재 탭 캡슐 뽑기 및 결과 기록
// @match        https://reward.onstove.com/ko*
// @match        https://lostark.game.onstove.com/News/Notice/*
// @match        https://lostark.game.onstove.com/Inspection/*
// @match        https://event.onstove.com/ko/dailyshop/RIICHICITY_IND/*
// @match        https://event.onstove.com/ko/dailyshop/STOVEINDIE/*
// @match        https://store.onstove.com/ko/taps/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_openInTab
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

// Stove Daily Companion — standalone implementation
(function dailyRewards() {
  "use strict";
  const PREFIX = "stove_daily_v2:",
    LOCK = PREFIX + "lock";
  const TASKS = [
    { id: "riichi", name: "마작일번가 출석", game: "RIICHICITY_IND" },
    { id: "indie", name: "스토어 출석", game: "STOVEINDIE" },
    { id: "draw", name: "캡슐 뽑기", draw: true },
  ];
  const RESUME = PREFIX + "worker-resume";
  const token =
    new URLSearchParams(location.hash.slice(1)).get("stoveDaily") ||
    restoreWorkerToken();
  const rows = new Map();
  const activeJobs = new Set();
  let running = false,
    stopped = false,
    output,
    summary,
    mainButton,
    clickSummary,
    clickGrid,
    addTaskRow,
    clickTasks = [],
    modeSelect,
    leaseId = null;
  const HISTORY = PREFIX + "draw-history";
  let currentRun = null,
    historyBox,
    modeButtons = [];
  const text = (el) =>
    (el?.textContent || "").replace(/[\s\uE000-\uF8FF]/g, "");
  const visible = (el) =>
    !!el &&
    el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== "hidden";
  const enabled = (el) =>
    visible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true";
  const buttons = (root = document) =>
    [...root.querySelectorAll("button")].filter(
      (b) => visible(b) && !b.closest("#stove-daily-extension"),
    );
  const done = (b) => /^(받기완료|완료|수령완료|참여완료|받음)$/.test(text(b));
  const result = (state, detail = "") => ({ state, detail });
  const elapsed = (start) => ((Date.now() - start) / 1000).toFixed(1) + "초";
  let ownTimeoutDepth = 0;
  function ownSetTimeout(cb, ms) {
    ownTimeoutDepth++;
    try {
      return setTimeout(cb, ms);
    } finally {
      ownTimeoutDepth--;
    }
  }
  const sleep = (ms) => new Promise((resolve) => ownSetTimeout(resolve, ms));
  const FAST_ANIM_DELAYS = new Set([300, 1000, 1300, 2000, 2500, 3000]);
  let fastAnimDepth = 0,
    savedPageSetTimeout = null;
  async function withFastAnimations(fn) {
    const page = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
    if (fastAnimDepth === 0) {
      if (page && typeof page.setTimeout === "function") {
        savedPageSetTimeout = page.setTimeout;
        const raw = savedPageSetTimeout;
        page.setTimeout = function fastAnimTimeout(cb, delay, ...args) {
          const ms = Number(delay);
          if (
            ownTimeoutDepth === 0 &&
            FAST_ANIM_DELAYS.has(ms) &&
            typeof cb === "function" &&
            !/abort|timeout|poll|retry|reconnect|heartbeat/i.test(String(cb))
          ) {
            return raw.call(this, cb, 10, ...args);
          }
          return raw.call(this, cb, delay, ...args);
        };
      }
      if (!document.getElementById("stove-daily-fast-css")) {
        const style = document.createElement("style");
        style.id = "stove-daily-fast-css";
        style.textContent =
          ".stds-dialog-panel,[role='dialog']{animation-duration:1ms !important;transition-duration:1ms !important;}";
        (document.head || document.documentElement)?.append(style);
      }
    }
    fastAnimDepth++;
    try {
      return await fn();
    } finally {
      fastAnimDepth--;
      if (fastAnimDepth === 0) {
        if (savedPageSetTimeout && page) {
          page.setTimeout = savedPageSetTimeout;
          savedPageSetTimeout = null;
        }
        document.getElementById("stove-daily-fast-css")?.remove();
      }
    }
  }
  function dateParts() {
    return Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
        .formatToParts(new Date())
        .map((p) => [p.type, p.value]),
    );
  }
  function today() {
    const p = dateParts();
    return p.year + p.month + p.day;
  }
  function month() {
    return today().slice(0, 6);
  }
  function jobRead() {
    return token ? GM_getValue(PREFIX + token, null) : null;
  }
  function restoreWorkerToken() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(RESUME) || "null");
      if (!saved || window.name !== saved.name) return null;
      const job = GM_getValue(PREFIX + saved.token, null),
        lock = GM_getValue(LOCK, null);
      if (
        job?.task === "missions" &&
        job.host === location.hostname &&
        job.pendingVisit &&
        !job.cancelled &&
        !job.result &&
        job.date === today() &&
        lock?.id === job.owner &&
        Date.now() - lock.time < 15000 &&
        Date.now() - saved.time >= 0 &&
        Date.now() - saved.time < 120000
      )
        return saved.token;
      clearWorkerResume();
    } catch (_) {
      clearWorkerResume();
    }
    return null;
  }
  function clearWorkerResume() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(RESUME) || "null");
      if (saved && window.name === saved.name)
        window.name = saved.previousName || "";
    } catch (_) {}
    sessionStorage.removeItem(RESUME);
  }
  function checkpointMissionVisit(task) {
    const job = jobRead();
    if (job?.task !== "missions" || !job.host || !job.path) return;
    const old = JSON.parse(sessionStorage.getItem(RESUME) || "null");
    const saved = {
      token,
      name: PREFIX + "worker:" + token,
      previousName: old?.token === token ? old.previousName : window.name,
      time: Date.now(),
    };
    sessionStorage.setItem(RESUME, JSON.stringify(saved));
    window.name = saved.name;
    GM_setValue(PREFIX + token, {
      ...job,
      pendingVisit: task.id,
      items: {
        ...job.items,
        [task.id]: result("갱신 대기", "방문 중 · 수령 가능 여부 확인"),
      },
      visitedItems: { ...job.visitedItems, [task.id]: true },
    });
  }
  function returnToMissionPage(job, navigate = (url) => location.replace(url)) {
    if (job?.task !== "missions" || !job.host || !job.path) return false;
    if (
      job.host === location.hostname &&
      job.path === location.pathname &&
      new URLSearchParams(location.hash.slice(1)).get("stoveDaily") === token
    )
      return false;
    const count = (job.navigationRestores?.[job.pendingVisit] || 0) + 1;
    if (count > 2)
      throw new Error("미션 목록으로 돌아오지 못했습니다. 다시 실행하세요.");
    GM_setValue(PREFIX + token, {
      ...jobRead(),
      navigationRestores: {
        ...job.navigationRestores,
        [job.pendingVisit]: count,
      },
    });
    navigate(`https://${job.host}${job.path}#stoveDaily=${token}`);
    return true;
  }
  function check() {
    if (stopped) throw new Error("중단됨");
    if (token) {
      const job = jobRead(),
        lock = GM_getValue(LOCK, null);
      if (
        !job ||
        job.cancelled ||
        job.date !== today() ||
        !lock ||
        lock.id !== job.owner ||
        Date.now() - lock.time > 15000
      )
        throw new Error("실행 요청 만료 또는 중단됨");
    }
  }
  async function waitFor(fn, ms = 20000, interval = 100) {
    const end = Date.now() + ms;
    for (;;) {
      check();
      const value = fn();
      if (value) return value;
      const remaining = end - Date.now();
      if (remaining <= 0) return null;
      const delay = Math.min(remaining, interval);
      const target = document.body || document.documentElement;
      if (!target || typeof MutationObserver !== "function") {
        await sleep(delay);
        continue;
      }
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          observer.disconnect();
          clearTimeout(timer);
          resolve();
        };
        const observer = new MutationObserver(finish);
        const timer = ownSetTimeout(finish, delay);
        observer.observe(target, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["disabled", "aria-disabled", "class", "style", "hidden"],
        });
      });
    }
  }
  // 배경 탭에서도 버튼이 바뀌면 타이머를 기다리지 않고 확인한다.
  // 다른 탭에서 온 알림이나 중단 요청은 기존처럼 주기적으로 확인한다.
  async function waitForButton(read, test, ms) {
    const end = Date.now() + ms;
    for (;;) {
      check();
      const button = read();
      const value = test(button);
      if (value) return value;
      const remaining = end - Date.now();
      if (remaining <= 0) return null;
      const root =
        button?.closest(".stds-box,.module-card-item") || button?.parentElement;
      const delay = Math.min(remaining, 100);
      if (!root) {
        await sleep(delay);
        continue;
      }
      await new Promise((resolve) => {
        const observer = new MutationObserver(finish);
        const timer = setTimeout(finish, delay);
        function finish() {
          observer.disconnect();
          clearTimeout(timer);
          resolve();
        }
        observer.observe(root, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["disabled", "aria-disabled"],
        });
      });
    }
  }
  function publish(progress) {
    check();
    const job = jobRead();
    if (job) GM_setValue(PREFIX + token, { ...job, progress });
    else status("draw", progress);
  }
  function log(message) {
    if (output) {
      output.textContent += message + "\n";
      output.scrollTop = output.scrollHeight;
    }
    console.log("[일일 보상]", message);
  }
  function status(id, value) {
    const row = rows.get(id);
    if (!row) return;
    if (row.value?.state === value.state && row.value.detail === value.detail)
      return;
    row.value = value;
    const retryable = value.state === "확인 필요";
    row.badge.textContent = retryable
      ? "재시도"
      : {
          "스캔 중": "확인 중",
          중단됨: "중단",
          "갱신 대기": value.detail?.startsWith("방문 중")
            ? "방문 중"
            : "갱신 대기",
        }[value.state] || value.state;
    row.badge.disabled = !retryable || running;
    row.badge.title = retryable ? value.detail : "";
    row.detail.textContent = value.detail;
    row.badge.style.color =
      value.state === "완료됨" ? "#79dfa7" : retryable ? "#ffb884" : "#afd2ff";
    row.badge.style.background = retryable ? "#55351f" : "transparent";
    row.badge.style.border = retryable ? "1px solid #d98b4b" : "0";
    row.badge.style.borderRadius = retryable ? "4px" : "0";
    row.badge.style.padding = retryable ? "1px 5px" : "0";
    row.badge.style.cursor = retryable && !running ? "pointer" : "default";
    summary.textContent = `완료 ${[...rows.values()].filter((r) => r.value?.state === "완료됨").length}/${TASKS.length} · 확인·처리 중`;
    updateMissionSummary();
  }
  function failedTasks() {
    return TASKS.filter(
      (task) => rows.get(task.id)?.value?.state === "확인 필요",
    );
  }
  function updateMissionSummary() {
    if (mainButton) {
      mainButton.disabled = running;
      mainButton.textContent = running
        ? "보상 확인 중…"
        : failedTasks().length
          ? "실패 항목 다시 받기"
          : "일일 보상 한 번에 받기";
    }
    if (!clickSummary) return;
    const completed = clickTasks.filter(
      (t) => rows.get(t.id)?.value?.state === "완료됨",
    ).length;
    const failed = clickTasks.filter(
      (t) => rows.get(t.id)?.value?.state === "확인 필요",
    ).length;
    clickSummary.textContent = clickTasks.length
      ? `일일 미션 ${clickTasks.length}개 · 수령 완료 ${completed} · 남음 ${clickTasks.length - completed} · 재시도 ${failed}`
      : "일일 미션 · 실행 시 목록 확인";
  }
  function syncMissionCatalog(catalog) {
    clickTasks = catalog;
    for (let i = TASKS.length - 1; i >= 0; i--) {
      const task = TASKS[i];
      if (
        (task.mission && !catalog.some((current) => current.id === task.id)) ||
        task.id === "missions"
      ) {
        rows.get(task.id)?.element.remove();
        rows.delete(task.id);
        TASKS.splice(i, 1);
      }
    }
    const grid = document.getElementById("stove-daily-status-grid");
    for (const task of catalog) {
      const index = TASKS.findIndex((t) => t.id === task.id);
      if (index < 0) TASKS.push(task);
      else TASKS[index] = task;
      if (grid && !rows.has(task.id)) addTaskRow(task, grid);
      const row = rows.get(task.id);
      if (row && clickGrid) {
        row.name.textContent = task.name;
        clickGrid.append(row.element);
      }
    }
    updateMissionSummary();
  }
  function missionError(value) {
    if (!rows.has("missions")) {
      const task = { id: "missions", name: "데일리 미션", dynamic: true };
      TASKS.push(task);
      addTaskRow(task, clickGrid);
    }
    status("missions", value);
  }
  function discoverClickMissions() {
    const roots = [
      ...document.querySelectorAll('[id^="mission-widget-"]'),
    ].filter(
      (el) =>
        visible(el) &&
        [...el.querySelectorAll("span")].some((label) =>
          /^(클릭하고매일보상받기!?|데일리미션.*보상받기!?)$/.test(text(label)),
        ),
    );
    if (!roots.length) return null;
    const tasks = [];
    for (const card of roots
      .flatMap((root) => [...root.querySelectorAll(".stds-box")])
      .filter(visible)) {
      if (buttons(card).length !== 1) continue;
      const label = [...card.querySelectorAll("p")].find(visible);
      const name = label?.textContent.trim();
      if (!name || tasks.some((t) => t.name === name)) continue;
      tasks.push({
        id: "click:" + encodeURIComponent(name),
        name,
        mission: true,
        visitOnly: /방문|구경|보러가기|미리보기/.test(name),
        dynamic: true,
        clickReward: true,
      });
    }
    return tasks;
  }
  function refreshRetryButtons() {
    for (const row of rows.values()) {
      const retryable = row.value?.state === "확인 필요";
      row.badge.disabled = !retryable || running;
      row.badge.style.cursor = retryable && !running ? "pointer" : "default";
    }
    updateMissionSummary();
  }
  function missionButton(name) {
    const labels = [...document.querySelectorAll("p")].filter(
      (el) => visible(el) && text(el) === name.replace(/\s/g, ""),
    );
    if (labels.length !== 1) return null;
    for (
      let el = labels[0].parentElement;
      el && el !== document.body;
      el = el.parentElement
    ) {
      const found = buttons(el);
      if (found.length === 1) return found[0];
      if (found.length > 1) return null;
    }
    return null;
  }
  function shopCandidates() {
    const p = dateParts(),
      day = `${Number(p.month)}.${Number(p.day)}`;
    return [...document.querySelectorAll(".module-card-item")]
      .filter((card) =>
        [...card.querySelectorAll("span")].some((el) => text(el) === day),
      )
      .filter(visible)
      .flatMap((card) => buttons(card))
      .filter((b) => done(b) || text(b) === "오늘의아이템받기");
  }
  function shopButton() {
    const candidates = shopCandidates();
    // 모바일·PC 카드가 동시에 보이더라도 완료 표시가 모두 같으면 읽기만 한다.
    // 수령 클릭은 오늘의 버튼이 하나로 확정될 때만 허용한다.
    return candidates.length === 1 ||
      (candidates.length > 1 && candidates.every(done))
      ? candidates[0]
      : null;
  }
  function drawCount() {
    const boxes = [...document.querySelectorAll(".stds-box")]
      .filter((el) => visible(el) && text(el).includes("오늘뽑기"))
      .sort((a, b) => text(a).length - text(b).length);
    for (const box of boxes) {
      const m = text(box).match(/오늘뽑기(\d+)\/(\d+)회/);
      if (m) {
        const used = Number(m[1]),
          total = Number(m[2]);
        if (total === 30 && used >= 0 && used <= 30) return { used, total };
      }
    }
    return null;
  }
  function dialogs() {
    return [
      ...document.querySelectorAll('[role="dialog"],.stds-dialog-panel'),
    ].filter(visible);
  }
  async function closeOfferwall() {
    const modal = [
      ...document.querySelectorAll(".mission-offerwall-modal"),
    ].find(visible);
    if (!modal) return true;
    const close = modal.querySelector('button[aria-label="close"]');
    if (!enabled(close)) return false;
    check();
    close.click();
    return !!(await waitFor(() => !visible(modal), 5000));
  }
  function inspectModal() {
    const modal = dialogs()[0];
    if (!modal) return null;
    const message = (modal.innerText || modal.textContent || "").trim(),
      norm = text(modal);
    const success =
      /이미.*(받았|수령|지급|참여)|지급되었습니다|받았습니다|획득했습니다|수령이완료|지급이완료/.test(
        norm,
      ) && !/오류|실패|로그인|연동|불가|조건|않았|않습니다/.test(norm);
    return { modal, message, success };
  }
  async function claim(read) {
    const b = read();
    if (done(b)) return result("완료됨", "사이트의 완료 버튼 확인 · 건너뜀");
    if (!enabled(b)) return result("조건 미충족", "수령 버튼 비활성");
    if (dialogs().length)
      return result("확인 필요", "열린 안내 팝업을 확인하세요.");
    check();
    b.click();
    return (
      (await waitForButton(
        read,
        (current) => {
          const info = inspectModal();
          if (info) {
            if (info.success) {
              const close = buttons(info.modal).find((el) =>
                /^(확인|닫기)$/.test(text(el)),
              );
              if (close) {
                check();
                close.click();
              }
              return result("완료됨", info.message.slice(0, 140));
            }
            return result("확인 필요", info.message.slice(0, 180));
          }
          return done(current)
            ? result("완료됨", "클릭 후 사이트의 완료 상태 확인")
            : null;
        },
        15000,
      )) ||
      result(
        "확인 필요",
        "클릭했으나 완료 응답 미확인. 상태 스캔으로 확인하세요.",
      )
    );
  }
  function trackVisitTabs() {
    const page = unsafeWindow,
      original = page.open,
      anchorPrototype = page.HTMLAnchorElement.prototype,
      originalClick = anchorPrototype.click,
      opened = [];
    const openLink = (url, target, features) => {
      if (["_self", "_parent", "_top"].includes(String(target).toLowerCase()))
        return false;
      if (!url) return false;
      let helperKey;
      try {
        const u = new URL(String(url), location.href);
        if (!/^https?:$/.test(u.protocol)) return false;
        const needsLoad =
          u.hostname === "store.onstove.com" && /\/taps\//.test(u.pathname);
        helperKey = needsLoad ? prepareGameVisit(u) : null;
        const managedTab = GM_openInTab(u.href, {
          active: false,
          insert: true,
          setParent: true,
        });
        if (!managedTab || managedTab.closed) throw new Error("탭 열기 실패");
        opened.push({
          tab: managedTab,
          needsLoad,
          helperKey,
          url: u.href,
          openedAt: Date.now(),
        });
        // 사이트는 반환된 창의 closed 상태로 팝업 열기 성공 여부를 판정한다.
        // 대체 탭을 열고 null을 돌려주면 방문 보상 처리를 건너뛴다.
        return { handle: needsLoad ? managedTab : null };
      } catch (_) {
        if (helperKey) GM_deleteValue(helperKey);
        openingError = result("확인 필요", "백그라운드 탭 열기 실패");
        return { handle: null };
      }
    };
    // 탭스는 이름 있는 빈 창을 먼저 요청한 뒤 location.replace로 주소를 전달한다.
    // 실제 주소가 전달될 때 이 작업 전용 창 하나만 열어 기존 사용자 창과 분리한다.
    let openingError = null;
    const gameWindow = (game, features) => {
      let handle = null;
      const location = {
        href: "about:blank",
        replace(url) {
          if (handle || openingError) return;
          try {
            check();
            const u = new URL(url);
            if (
              u.origin !== "https://store.onstove.com" ||
              u.username ||
              u.password ||
              !new RegExp("^/(?:ko/)?taps/" + game + "/?$").test(u.pathname) ||
              u.searchParams.get("entry") !== "flakeshop_mission"
            )
              throw new Error("게임 방문 주소 불일치");
            handle = openLink(u.href, "_blank", features)?.handle;
            if (!handle || handle.closed) throw new Error("게임 창 열기 실패");
            location.href = u.href;
          } catch (error) {
            openingError = result("확인 필요", error.message);
            throw error;
          }
        },
      };
      return {
        location,
        get closed() {
          return !!openingError || !!handle?.closed;
        },
      };
    };
    // 링크 클릭과 빈 창 생성도 추적하며, 이 실행에서 연 창만 닫는다.
    const hook = function (url, target, features) {
      const game = /^stove-h5-(\d+)$/.exec(target)?.[1];
      if (
        game &&
        (url === "" || url === "about:blank") &&
        jobRead()?.task === "missions" &&
        location.hostname === "reward.onstove.com"
      )
        return gameWindow(game, features);
      const attempt = openLink(url, target, features);
      if (attempt) return attempt.handle;
      const handle = original.call(page, url, target, features);
      if (
        !["_self", "_parent", "_top"].includes(String(target).toLowerCase()) &&
        handle &&
        handle !== page &&
        typeof handle.close === "function"
      )
        opened.push({ tab: handle, needsLoad: true });
      return handle;
    };
    const openAnchor = (anchor) => {
      const target =
        anchor.target || document.querySelector("base[target]")?.target;
      return !!target && openLink(anchor.href, target);
    };
    const clickHook = function (...args) {
      if (!openAnchor(this)) return originalClick.apply(this, args);
    };
    const linkClick = (event) => {
      const anchor = event.target?.closest?.("a[href]");
      if (!event.defaultPrevented && anchor && openAnchor(anchor))
        event.preventDefault();
    };
    const closeOpened = () => {
      openingError = null;
      let failures = 0;
      for (const { tab, helperKey } of opened.splice(0)) {
        if (helperKey) GM_deleteValue(helperKey);
        try {
          tab.close();
        } catch (_) {
          failures++;
        }
      }
      if (failures) throw new Error("미션 방문 탭을 닫지 못했습니다.");
    };
    page.open = hook;
    anchorPrototype.click = clickHook;
    document.addEventListener("click", linkClick, true);
    return {
      get count() {
        return opened.length;
      },
      get error() {
        return openingError;
      },
      get gameClosed() {
        return opened.some(({ helperKey, tab }) => helperKey && tab?.closed);
      },
      get waitMs() {
        return opened.some((entry) => entry.helperKey)
          ? 14000
          : opened.some((entry) => entry.needsLoad)
            ? 10000
            : 250;
      },
      refreshUnstarted() {
        for (const entry of opened) {
          if (!entry.helperKey || Date.now() - entry.openedAt < 8000) continue;
          const request = GM_getValue(entry.helperKey, null);
          if (!request || request.phase !== "opening" || request.reloaded)
            continue;
          GM_setValue(entry.helperKey, { ...request, reloaded: true });
          try {
            entry.tab?.close();
          } catch (_) {}
          entry.tab = GM_openInTab(entry.url, {
            active: false,
            insert: true,
            setParent: true,
          });
        }
      },
      get problem() {
        for (const entry of opened) {
          if (!entry.helperKey) continue;
          const request = GM_getValue(entry.helperKey, null);
          if (gameVisitFinished(request)) continue;
          return request?.phase === "ready"
            ? "게임 창은 열렸지만 방문 반영을 확인하지 못했습니다."
            : "게임 창 자동 처리가 시작되지 않았습니다. 탭스 페이지의 스크립트 실행 허용 상태를 확인하세요.";
        }
        return null;
      },
      get gameFinished() {
        return opened.some(
          (entry) =>
            entry.helperKey &&
            gameVisitFinished(GM_getValue(entry.helperKey, null)),
        );
      },
      closeOpened,
      dispose() {
        if (page.open === hook) page.open = original;
        if (anchorPrototype.click === clickHook)
          anchorPrototype.click = originalClick;
        document.removeEventListener("click", linkClick, true);
        closeOpened();
      },
    };
  }
  function prepareGameVisit(url) {
    const parent = jobRead();
    if (!parent?.owner || parent.task !== "missions") return null;
    // 미션 링크의 /taps/가 /ko/taps/로 이동해도 같은 게임이다.
    if (/^\/taps\/\d+\/?$/.test(url.pathname))
      url.pathname = "/ko" + url.pathname;
    const id = crypto.randomUUID(),
      key = PREFIX + "visit:" + id;
    GM_setValue(key, {
      parent: token,
      owner: parent.owner,
      url: url.origin + url.pathname,
      expires: Date.now() + 30000,
      phase: "opening",
    });
    GM_setValue(PREFIX + token, {
      ...parent,
      visitKeys: [...(parent.visitKeys || []), key],
    });
    const hash = new URLSearchParams(url.hash.slice(1));
    hash.set("stoveVisit", id);
    url.hash = hash.toString();
    return key;
  }
  function gameVisitRequest() {
    const id = new URLSearchParams(location.hash.slice(1)).get("stoveVisit");
    if (!id) return null;
    const key = PREFIX + "visit:" + id,
      request = GM_getValue(key, null);
    const gamePath = (value) =>
      new URL(value).pathname
        .replace(/^\/ko\/taps\//, "/taps/")
        .replace(/\/$/, "");
    if (
      !request ||
      new URL(request.url).origin !== location.origin ||
      gamePath(request.url) !== gamePath(location.href)
    )
      return null;
    return { key, request };
  }
  function gameVisitActive(request) {
    const parent = GM_getValue(PREFIX + request.parent, null),
      lock = GM_getValue(LOCK, null);
    return (
      Date.now() < request.expires &&
      parent?.owner === request.owner &&
      !parent.cancelled &&
      !parent.result &&
      parent.date === today() &&
      lock?.id === request.owner &&
      Date.now() - lock.time < 15000
    );
  }
  function gameConsentClose() {
    const panels = [
      ...document.querySelectorAll('.stds-dialog-panel,[role="dialog"]'),
    ].filter(
      (panel) => visible(panel) && text(panel).includes("약관동의가필요해요."),
    );
    return panels
      .flatMap((panel) => buttons(panel))
      .find((button) => enabled(button) && text(button) === "닫기");
  }
  function gameVisitFinished(request) {
    return request?.phase === "dismissed" || request?.phase === "consentShown";
  }
  function gameConsentShown() {
    // 새 약관 안내에는 닫기가 없다. 동의나 확인 없이 방문 창만 정리한다.
    return [
      ...document.querySelectorAll('.taps-dialog-panel[role="alertdialog"]'),
    ].some(
      (panel) =>
        visible(panel) &&
        text(panel.querySelector("h4")) === "약관동의" &&
        text(panel).includes("서비스이용약관"),
    );
  }
  async function runGameVisit(
    close = () => window.close(),
    reload = () => location.reload(),
  ) {
    if (!new URLSearchParams(location.hash.slice(1)).get("stoveVisit")) return;
    // 새 탭 초기 저장소 동기화가 끝나기 전에 요청이 없다고 종료하지 않는다.
    const visit = await waitFor(gameVisitRequest, 3000);
    if (!visit) return;
    let finished = false,
      navigating = false;
    const started = Date.now();
    try {
      if (gameVisitActive(visit.request))
        GM_setValue(visit.key, { ...visit.request, phase: "ready" });
      // 이 실행에서 연 방문 창만 처리한다. 동의·계속하기 버튼은 누르지 않는다.
      while (GM_getValue(visit.key, null) && gameVisitActive(visit.request)) {
        if (!finished) {
          const button = gameConsentClose();
          if (button || gameConsentShown()) {
            button?.click();
            finished = true;
            if (GM_getValue(visit.key, null))
              GM_setValue(visit.key, {
                ...GM_getValue(visit.key),
                phase: button ? "dismissed" : "consentShown",
              });
          }
        }
        const current = GM_getValue(visit.key, null);
        if (
          !finished &&
          Date.now() - started >= 6000 &&
          current &&
          !current.reloaded
        ) {
          GM_setValue(visit.key, {
            ...current,
            phase: "opening",
            reloaded: true,
          });
          reload();
          navigating = true;
          return;
        }
        await new Promise((resolve) => {
          const target = document.body || document.documentElement;
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            observer?.disconnect();
            clearTimeout(timer);
            resolve();
          };
          const timer = ownSetTimeout(finish, 150);
          let observer = null;
          if (target && typeof MutationObserver === "function") {
            observer = new MutationObserver(finish);
            observer.observe(target, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ["disabled", "aria-disabled", "style", "class", "hidden"],
            });
          }
        });
      }
    } finally {
      if (!navigating) {
        GM_deleteValue(visit.key);
        close();
      }
    }
  }
  async function visit(b, read = () => null, session) {
    if (!(await closeOfferwall())) throw new Error("게임 목록 팝업 닫기 실패");
    const tabs = session
      ? (session.tabs ||= trackVisitTabs())
      : trackVisitTabs();
    try {
      check();
      b.click();
      const ready = (button) =>
        done(button) || (text(button) === "받기" && enabled(button));
      await waitForButton(
        read,
        (button) =>
          tabs.error ||
          ready(button) ||
          tabs.count ||
          [...document.querySelectorAll(".mission-offerwall-modal")].some(
            visible,
          ),
        8000,
      );
      // 탭스 게임은 페이지가 로드되어 방문이 반영될 시간을 준다.
      // 받기 전환이 확인되면 바로 닫아 추가 대기를 줄인다.
      if (tabs.error) return tabs.error;
      await waitForButton(
        read,
        (button) => {
          if (
            ready(button) ||
            tabs.gameFinished ||
            tabs.gameClosed ||
            tabs.error
          )
            return true;
          tabs.refreshUnstarted();
          return false;
        },
        tabs.waitMs,
      );
      if (tabs.error) return tabs.error;
      if ((tabs.gameFinished || tabs.gameClosed) && !ready(read())) {
        // 사이트가 미션 창으로 돌아온 뒤에만 버튼을 바꾸는 경우가 있다.
        tabs.closeOpened();
        if (!session || !document.hidden)
          await waitForButton(read, ready, 1200);
      }
      if (!(await closeOfferwall()))
        throw new Error("게임 목록 팝업 닫기 실패");
      const issue = tabs.problem;
      if (!ready(read()) && issue)
        return session
          ? {
              ...result("갱신 대기", "게임 방문 후 보상 다시 확인"),
              visitIssue: issue,
            }
          : result("확인 필요", issue);
    } finally {
      if (session) tabs.closeOpened();
      else tabs.dispose();
    }
  }
  async function runMission(task, job) {
    if (!(await closeOfferwall()))
      return result("확인 필요", "게임 목록 팝업 닫기 실패");
    const read = () => missionButton(task.name),
      b = job.catalogReady
        ? read()
        : await waitFor(
            () =>
              read() ||
              (discoverClickMissions() !== null ? { missing: true } : null),
            10000,
          );
    if (!b || b.missing)
      return result("탐지 안 됨", "현재 페이지에 이 미션이 없습니다.");
    if (done(b)) return result("완료됨", "받기 완료 확인 · 건너뜀");
    if (job.scan)
      return result(
        text(b) === "받기" ? "수령 가능" : "미완료",
        "사이트 상태: " + text(b),
      );
    const receive = async () => {
      const value = await claim(read);
      if (value.state === "완료됨" && !(await waitForButton(read, done, 5000)))
        return result("확인 필요", "수령 후 완료 표시를 확인하지 못했습니다.");
      return value;
    };
    if (text(b) === "받기") return await receive();
    if (text(b) === "미션하기" && enabled(b) && !job.visited) {
      publish(result("방문 중", "방문 후 최신 상태를 다시 읽습니다."));
      if (job.bundle) checkpointMissionVisit(task);
      const visitIssue = await visit(b, read, job.visitSession);
      if (visitIssue) return visitIssue;
      check();
      if (job.bundle && returnToMissionPage(jobRead())) return null;
      if (job.bundle) {
        const latest = read();
        if (done(latest)) return result("완료됨", "방문 후 완료 상태 확인");
        if (text(latest) === "받기") return await receive();
        return result("갱신 대기", "방문 후 일괄 확인 예정");
      }
      GM_setValue(PREFIX + token, { ...jobRead(), visited: true });
      location.reload();
      return null;
    }
    if (text(b) === "미션하기" && job.visited) {
      if (task.visitOnly ?? /방문|구경|보러가기|미리보기/.test(task.name)) {
        // 같은 목록에서 늦게 반영되는 미션들은 대기 시간을 공유한다.
        const until = job.visitSession
          ? (job.visitSession.recheckUntil ??= Date.now() + 3000)
          : Date.now() + 3000;
        await waitForButton(
          read,
          (btn) => text(btn) === "받기" || done(btn),
          until - Date.now(),
        );
        if (done(read())) return result("완료됨", "방문 후 완료 상태 확인");
        if (text(read()) === "받기") return await receive();
        return result(
          "확인 필요",
          job.items?.[task.id]?.visitIssue ||
            "방문 반영을 확인하지 못했습니다. 다시 시도하세요.",
        );
      }
      return result(
        "조건 미충족",
        "링크 방문 후 다시 확인했지만 받기로 바뀌지 않았습니다.",
      );
    }
    return result(
      "확인 필요",
      "미션 버튼을 실행할 수 없습니다. 다시 확인하세요.",
    );
  }
  function milestoneCards(kind) {
    if (kind === "shop")
      return [...document.querySelectorAll('li[id^="cumulative-"]')].filter(
        visible,
      );
    return [
      ...document.querySelectorAll(".l1l2-flakehub-common-draw_condition"),
    ]
      .filter(visible)
      .map((label) => {
        for (
          let el = label.parentElement;
          el && el !== document.body;
          el = el.parentElement
        ) {
          if (buttons(el).length === 1) return el;
          if (buttons(el).length > 1) return null;
        }
        return null;
      })
      .filter(Boolean);
  }
  function milestoneButton(card) {
    if (!card) return null;
    return buttons(card).find((b) =>
      /^(보상받기|완료|받기완료|수령완료|플레이크받기완료|[\d,]+플레이크받기)$/.test(
        text(b),
      ),
    );
  }
  const milestoneDone = (b) => done(b) || text(b) === "플레이크받기완료";
  async function runMilestones(kind, scan = false) {
    const cards = await waitFor(() => {
      const found = milestoneCards(kind);
      return found.length ? found : null;
    }, 10000);
    if (!cards) return result("확인 필요", "누적 보상 영역을 찾지 못했습니다.");
    let received = 0,
      available = 0;
    const names = [];
    for (let index = 0; index < cards.length; index++) {
      check();
      const read = () => milestoneButton(milestoneCards(kind)[index]);
      const b = read();
      if (!b)
        return result("확인 필요", "누적 보상 버튼을 확인할 수 없습니다.");
      if (milestoneDone(b) || !enabled(b)) continue;
      available++;
      if (scan) continue;
      const name = (cards[index].innerText || cards[index].textContent)
        .replace(/\s+/g, " ")
        .trim();
      const drawPopup = kind === "draw" ? rewardView() : null;
      if (drawPopup) {
        const close = buttons(drawPopup.panel).find(
          (el) => text(el) === "닫기",
        );
        if (!enabled(close))
          return result("확인 필요", "뽑기 결과 창을 닫고 재시도하세요.");
        close.click();
        if (!(await waitFor(() => !rewardView(), 5000)))
          return result("확인 필요", "뽑기 결과 창 닫기 실패");
      }
      if (dialogs().length)
        return result("확인 필요", "누적 보상 안내 창을 확인하세요.");
      check();
      const current = read();
      if (milestoneDone(current) || !enabled(current)) continue;
      current.click();
      let response = await waitFor(() => {
        const info = inspectModal();
        if (info) return info;
        return milestoneDone(read()) ? { success: true } : null;
      }, 15000);
      // 완료 버튼보다 수령 안내 애니메이션이 늦게 나타나는 경우도 기다린다.
      if (response?.success && !response.modal)
        response = (await waitFor(inspectModal, 200, 40)) || response;
      if (!response?.success)
        return result(
          "확인 필요",
          response?.message || "누적 보상 수령 결과 미확인",
        );
      if (response.modal) {
        const close = buttons(response.modal).find((el) =>
          /^(확인|닫기)$/.test(text(el)),
        );
        if (!enabled(close))
          return result("확인 필요", "누적 보상 안내 창을 닫아주세요.");
        check();
        close.click();
        if (!(await waitFor(() => !visible(response.modal), 5000)))
          return result("확인 필요", "누적 보상 안내 창 닫기 실패");
      }
      if (!(await waitFor(() => milestoneDone(read()), 5000)))
        return result("확인 필요", "누적 보상 완료 표시 미확인");
      received++;
      names.push(name);
    }
    return result(
      scan && available ? "수령 가능" : "완료됨",
      scan && available
        ? `누적 보상 ${available}개 수령 가능`
        : received
          ? `누적 보상 ${received}개 수령 · ${names.join(" / ")}`
          : "받을 누적 보상 없음",
    );
  }
  function withMilestones(base, bonus) {
    return result(
      base.state === "확인 필요" || bonus.state === "확인 필요"
        ? "확인 필요"
        : bonus.state === "수령 가능"
          ? "수령 가능"
          : base.state,
      `${base.detail} · ${bonus.detail}`,
    );
  }
  async function runShop(job, reload = () => location.reload()) {
    const daily = await runShopDaily(job, reload);
    if (!daily) return null;
    const bonus = await runMilestones("shop", job.scan);
    return withMilestones(daily, bonus);
  }
  async function runShopDaily(job, reload = () => location.reload()) {
    const canRefresh = token && !job.shopCardReloaded && !job.shopRecheck;
    const b = await waitFor(shopButton, canRefresh ? 5000 : 15000);
    if (!b) {
      check();
      if (canRefresh && !dialogs().length) {
        // 아직 수령을 눌러보지 않은 상태다. 클릭 후 오류를 확인하는 shopRecheck와 구분한다.
        GM_setValue(PREFIX + token, { ...jobRead(), shopCardReloaded: true });
        publish(result("확인 중", "오늘 출석 카드를 다시 불러오는 중"));
        reload();
        return null;
      }
      return result(
        "확인 필요",
        dialogs().length
          ? "출석 페이지에 안내 창이 열려 있습니다."
          : shopCandidates().length > 1
            ? "오늘 출석 버튼이 여러 개라 수령을 보류했습니다."
            : "오늘 출석 버튼을 찾지 못했습니다. 로그인 상태와 출석 페이지를 확인하세요.",
      );
    }
    if (done(b)) return result("완료됨", "오늘 날짜 카드의 완료 확인 · 건너뜀");
    if (job.shopRecheck)
      return result(
        "확인 필요",
        "오류 후 다시 확인했지만 출석 완료가 확인되지 않았습니다. 나중에 다시 실행하세요.",
      );
    if (job.scan)
      return result(
        enabled(b) ? "수령 가능" : "조건 미충족",
        "오늘 날짜 카드: " + text(b),
      );
    if (text(b) !== "오늘의아이템받기")
      return result("확인 필요", "알 수 없는 출석 버튼: " + text(b));
    const value = await claim(shopButton);
    if (
      token &&
      value.state === "확인 필요" &&
      /일시적인?\s*오류/.test(value.detail)
    ) {
      check();
      GM_setValue(PREFIX + token, { ...jobRead(), shopRecheck: true });
      publish(result("확인 중", "일시 오류 · 출석 상태 다시 확인"));
      reload();
      return null;
    }
    return value;
  }
  async function runMissionBatch(
    job,
    perform = runMission,
    reload = () => location.reload(),
  ) {
    await waitFor(discoverClickMissions, 10000);
    const catalog = discoverClickMissions();
    if (catalog === null)
      return result(
        "확인 필요",
        "일일 미션 목록을 불러오지 못했습니다. 로그인 상태를 확인하고 재시도하세요.",
      );
    const missions = job.selectedTasks
      ? catalog.filter((task) =>
          job.selectedTasks.some((selected) => selected.id === task.id),
        )
      : catalog;
    const items = Object.fromEntries(
      Object.entries(job.items || {}).filter(([id]) =>
        missions.some((task) => task.id === id),
      ),
    );
    const visited = { ...(job.visitedItems || {}) };
    const save = () => {
      check();
      GM_setValue(PREFIX + token, {
        ...jobRead(),
        items,
        visitedItems: visited,
        catalog,
      });
    };
    save();
    const visitSession = {};
    return await withFastAnimations(async () => {
      try {
        for (const task of missions) {
          check();
          if (items[task.id] && items[task.id].state !== "갱신 대기") continue;
          items[task.id] = result("스캔 중", "미션 탭에서 순서대로 확인");
          save();
          const value = await perform(task, {
            ...job,
            bundle: true,
            catalogReady: true,
            visited: !!visited[task.id],
            visitSession,
          });
          if (!value) return null;
          if (value.state === "갱신 대기") {
            visited[task.id] = true;
            if (job.refreshed) {
              value.state = "확인 필요";
              value.detail =
                value.visitIssue ||
                "방문 반영을 확인하지 못했습니다. 다시 시도하세요.";
            }
          }
          items[task.id] = value;
          save();
          if (dialogs().length) {
            for (const remaining of missions)
              if (
                !items[remaining.id] ||
                items[remaining.id].state === "갱신 대기"
              )
                items[remaining.id] = result(
                  "확인 필요",
                  "안내 팝업을 확인한 뒤 다시 실행하세요.",
                );
            save();
            break;
          }
        }
      } finally {
        visitSession.tabs?.dispose();
      }
      if (
        !job.refreshed &&
        Object.values(items).some((v) => v.state === "갱신 대기")
      ) {
        save();
        GM_setValue(PREFIX + token, { ...jobRead(), refreshed: true });
        reload();
        return null;
      }
      return result(
        Object.values(items).some((v) => v.state === "확인 필요")
          ? "확인 필요"
          : "처리 종료",
        `일일 미션 ${catalog?.length || 0}개 · 대상 ${missions.length}개 확인 종료`,
      );
    });
  }
  async function runDraw(job) {
    let count = await waitFor(drawCount);
    if (!count) return result("확인 필요", "오늘 뽑기 횟수를 찾지 못했습니다.");
    if (count.used === 30) return result("완료됨", "오늘 30/30회 · 건너뜀");
    if (job.scan)
      return result(
        "미완료",
        `오늘 ${count.used}/30회 · ${30 - count.used}회 남음`,
      );
    if (!["100", "1000"].includes(job.mode))
      return result("건너뜀", `뽑기 안 함 · 오늘 ${count.used}/30회`);
    const mainLabel = job.mode + "뽑기",
      norm = (b) => text(b).replace(/,/g, ""),
      initial = count.used;
    currentRun = {
      id: crypto.randomUUID(),
      date: today(),
      started: new Date().toISOString(),
      mode: job.mode,
      records: [],
    };
    saveRun();
    return await withFastAnimations(async () => {
      for (let n = initial; n < 30; n++) {
        if (today() !== currentRun.date)
          return result("확인 필요", "날짜가 바뀌어 뽑기를 중단했습니다.");
        check();
        count = drawCount();
        if (!count)
          return result("확인 필요", "뽑기 횟수 표시가 사라졌습니다.");
        if (count.used === 30) return result("완료됨", "오늘 30/30회");
        const previous = count.used;
        publish(result("뽑는 중", `${job.mode} 플레이크 · ${previous}/30회`));
        // 같은 금액의 '한번 더' 버튼을 우선 사용하여 결과 팝업을 유지한다.
        const old = rewardView();
        const moreLabel = mainLabel + "한번더!";
        const hasMore =
          old && buttons(old.panel).some((b) => norm(b) === moreLabel);
        if (old && !hasMore) {
          const close = buttons(old.panel).find((b) => text(b) === "닫기");
          if (!close)
            return result(
              "확인 필요",
              "이전 뽑기 결과의 닫기 버튼을 찾지 못했습니다.",
            );
          check();
          close.click();
          if (!(await waitFor(() => !rewardView(), 5000, 30)))
            return result("확인 필요", "이전 결과 창이 닫히지 않았습니다.");
        }
        const ready = await waitFor(
          () => {
            const popup = rewardView();
            if (popup) {
              const more = buttons(popup.panel).filter(
                (b) => norm(b) === moreLabel && enabled(b),
              );
              return more.length === 1 ? more[0] : null;
            }
            if (dialogs().length) return null;
            const main = buttons().filter(
              (b) => norm(b) === mainLabel && enabled(b),
            );
            return main.length === 1 ? main[0] : null;
          },
          15000,
          25,
        );
        if (!ready)
          return result("확인 필요", "뽑기 버튼 비활성/팝업 확인 필요");
        check();
        const entry = {
          index: previous + 1,
          time: new Date().toISOString(),
          cost: null,
          reward: null,
          flakes: null,
          state: "요청 중",
        };
        currentRun.records.push(entry);
        saveRun(false);
        ready.click();
        // 클릭 횟수가 아닌 서버에서 반영한 오늘 횟수 증가를 확인한 뒤에만 다음 클릭.
        const advanced = await waitFor(
          () => {
            const next = drawCount();
            return next && next.used > previous ? next : null;
          },
          20000,
          25,
        );
        if (!advanced) {
          entry.state = "횟수 미확인";
          saveRun();
          return result(
            "확인 필요",
            `클릭 후 횟수 증가 미확인 (${previous}/30). 추가 클릭 중지`,
          );
        }
        if (advanced.used !== previous + 1) {
          entry.state = "동시 참여 감지";
          saveRun();
          return result(
            "확인 필요",
            "다른 곳에서 뽑기가 진행된 것으로 보입니다. 기록 혼선을 막기 위해 중단합니다.",
          );
        }
        entry.cost = Number(job.mode);
        entry.state = "결과 확인 중";
        saveRun(false);
        // 회차 증가 직후 UI 렌더링이 안정될 때까지 짧게 확인한다.
        // 결과 문자열이 이전 회차와 같아도 새 회차의 정상 당첨으로 기록한다.
        let candidate = null;
        let stableSince = 0;
        const readSettledReward = () => {
          const view = rewardView();
          if (!view) {
            candidate = null;
            stableSince = 0;
            return null;
          }
          if (
            !candidate ||
            candidate.panel !== view.panel ||
            candidate.label !== view.label
          ) {
            candidate = view;
            stableSince = Date.now();
            return null;
          }
          return Date.now() - stableSince >= 40 ? view : null;
        };
        const settledDrawResult = await waitFor(readSettledReward, 15000, 20);
        if (!settledDrawResult) {
          entry.state = "보상 미확인";
          saveRun();
          return result(
            "확인 필요",
            "횟수와 사용량은 확인했으나 당첨 결과를 읽지 못해 중단했습니다.",
          );
        }
        entry.reward = settledDrawResult.label;
        entry.flakes = parseFlakes(settledDrawResult.label);
        entry.state = "확인됨";
        saveRun();
        log(
          `${previous + 1}/30회 · 사용 ${job.mode} · 당첨 ${settledDrawResult.label}`,
        );
        count = advanced;
      }
      count = drawCount();
      if (count?.used === 30)
        return result(
          "완료됨",
          `오늘 30/30회 · 이번 실행 ${30 - initial}회 (${job.mode} 플레이크)`,
        );
      return result("확인 필요", "최종 30/30회 확인 실패");
    });
  }
  function rewardView() {
    for (const panel of dialogs()) {
      const field = panel.querySelector(
        ".l1l2-flakehub-popup-common-received_reward",
      );
      if (field && visible(field)) {
        const label = (field.textContent || "").trim();
        if (label) return { panel, label };
      }
    }
    return null;
  }
  function parseFlakes(label) {
    const match = label
      .replace(/,/g, "")
      .trim()
      .match(/^(\d+)\s*플레이크$/);
    return match ? Number(match[1]) : null;
  }
  function history() {
    const value = GM_getValue(HISTORY, []);
    return Array.isArray(value) ? value : [];
  }
  function saveRun(render = true) {
    if (!currentRun) return;
    const all = history(),
      index = all.findIndex((run) => run.id === currentRun.id);
    if (index < 0) all.push(currentRun);
    else all[index] = currentRun;
    GM_setValue(HISTORY, all.slice(-100));
    if (render) renderHistory();
  }
  function totals(run) {
    const records = run?.records || [];
    return {
      spent: records.reduce((sum, r) => sum + (r.cost || 0), 0),
      gained: records.reduce((sum, r) => sum + (r.flakes || 0), 0),
      unknown: records.filter((r) => r.state !== "확인됨").length,
      items: records
        .filter((r) => r.state === "확인됨" && r.flakes === null)
        .map((r) => r.reward),
    };
  }
  function runTime(run) {
    return new Date(run.started).toLocaleString("ko-KR", {
      timeZone: "Asia/Seoul",
    });
  }
  function renderHistory() {
    if (!historyBox) return;
    historyBox.replaceChildren();
    const all = history(),
      run = currentRun || all.at(-1);
    const title = document.createElement("strong");
    title.textContent = run ? "뽑기 기록 · " + runTime(run) : "뽑기 기록";
    historyBox.append(title);
    if (!run) {
      const p = document.createElement("div");
      p.textContent = "이 버전으로 실행한 뽑기부터 기록됩니다.";
      historyBox.append(p);
      return;
    }
    const sum = totals(run),
      numbers = document.createElement("div");
    numbers.style.cssText = "padding:8px 0;color:#c9edff;font-size:14px";
    numbers.textContent = `사용 ${sum.spent.toLocaleString()} · 획득 ${sum.gained.toLocaleString()} · ${sum.unknown ? "확인된 순이득" : "순이득"} ${(sum.gained - sum.spent).toLocaleString()} 플레이크`;
    historyBox.append(numbers);
    const items = document.createElement("div");
    items.textContent =
      "상품·쿠폰 등: " +
      (sum.items.length ? sum.items.join(", ") : "기록 없음");
    historyBox.append(items);
    if (sum.unknown) {
      const warning = document.createElement("div");
      warning.textContent = `미확인 ${sum.unknown}회 — 미확인 사용량·보상은 합계에서 제외`;
      historyBox.append(warning);
    }
    const detail = document.createElement("details"),
      caption = document.createElement("summary");
    caption.textContent = `회차별 결과 ${run.records.length}건`;
    detail.append(caption);
    for (const entry of run.records) {
      const line = document.createElement("div");
      line.textContent = `${entry.index}회 · 사용 ${entry.cost ?? "?"} · ${entry.reward || entry.state}`;
      detail.append(line);
    }
    historyBox.append(detail);
    const archive = document.createElement("details"),
      head = document.createElement("summary");
    head.textContent = `이전 실행 기록 (${all.length}개)`;
    archive.append(head);
    for (const saved of [...all].reverse()) {
      const b = document.createElement("button");
      b.textContent = runTime(saved);
      b.style.cssText =
        "display:block;background:#384557;color:white;padding:5px;border:1px solid #65748c;margin:3px";
      b.onclick = () => {
        if (!running) {
          currentRun = saved;
          renderHistory();
        }
      };
      archive.append(b);
    }
    historyBox.append(archive);
  }
  function exportHistory() {
    const blob = new Blob([JSON.stringify(history(), null, 2)], {
        type: "application/json",
      }),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = "stove-draw-history-" + today() + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function worker() {
    const job = jobRead();
    if (!job) {
      clearWorkerResume();
      return;
    }
    try {
      check();
      if (job.task === "missions" && returnToMissionPage(job)) return;
      if (job.path !== location.pathname || job.host !== location.hostname)
        return;
      publish(result("스캔 중", "사이트 상태 확인 중"));
      const task =
        job.task === "missions"
          ? { bundle: true }
          : TASKS.find((t) => t.id === job.task) || job.missionTask;
      if (!task) throw new Error("알 수 없는 항목");
      const value = task.bundle
        ? await runMissionBatch(job)
        : task.game
          ? await runShop(job)
          : task.mission
            ? await runMission(task, job)
            : await runDraw(job);
      if (value) {
        check();
        GM_setValue(PREFIX + token, { ...jobRead(), result: value });
        clearWorkerResume();
      }
    } catch (e) {
      clearWorkerResume();
      const latest = jobRead();
      if (latest && !latest.cancelled)
        GM_setValue(PREFIX + token, {
          ...latest,
          result: result("확인 필요", e.message),
        });
    }
  }
  function readCookie(name) {
    try {
      const m = document.cookie.match(
        new RegExp("(?:^|;\\s*)" + name + "=([^;]*)"),
      );
      return m ? decodeURIComponent(m[1]) : "";
    } catch (_) {
      return "";
    }
  }
  async function dailyShopApi(path, method = "GET", body = null) {
    const suat = readCookie("SUAT");
    if (!suat || typeof fetch !== "function") return null;
    const headers = {
      Authorization: "Bearer " + suat,
      "X-Lang": "ko",
      "X-Nation": "KR",
      "X-Timezone": "Asia/Seoul",
      "X-Utc-Offset": "540",
      "Caller-Id": "event-hub",
    };
    if (body) headers["Content-Type"] = "application/json";
    try {
      const res = await fetch("https://api.onstove.com/dailyshop/v1.0" + path, {
        method,
        credentials: "include",
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const json = await res.json().catch(() => null);
      return { ok: res.ok, status: res.status, json };
    } catch (_) {
      return null;
    }
  }
  function cleanShopLabel(raw, fallback = "") {
    return (
      String(raw || "")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/gi, "&")
        .replace(/&nbsp;/gi, " ")
        .replace(/\s+/g, " ")
        .trim() || fallback
    );
  }
  function dailyShopRewardType(itemType) {
    const t = String(itemType || "").toUpperCase();
    return t === "FLAKE" ? "flake" : "coupon";
  }
  async function runShopApi(task, scan = false) {
    check();
    const info = await dailyShopApi(`/${month()}/services/${task.game}`);
    if (!info?.ok || info.json?.code !== 0 || !info.json?.value) return null;
    const v = info.json.value;
    const safeAccTypes = new Set([
      "FLAKE",
      "COUPON",
      "POINT",
      "BOX",
      "INDIE_SALE_COUPON",
      "INDIE_GAME_COUPON",
      "IN_GAME_COUPON",
    ]);
    const rewards = v.daily_attendances?.rewards;
    const accPlays = v.accumulated_plays?.rewards;
    if (
      (!Array.isArray(rewards) || !rewards.length) &&
      Array.isArray(accPlays) &&
      accPlays.length
    ) {
      if (v.event_ended) return result("완료됨", "이벤트 종료 · 건너뜀");
      if (v.event_not_started)
        return result("완료됨", "이벤트 시작 전 · 건너뜀");
      const totalPlayDays = Number(v.accumulated_plays?.total_play_days || 0);
      let received = 0,
        alreadyDone = 0,
        available = 0;
      const names = [];
      for (const m of accPlays) {
        check();
        if (m.is_received) {
          alreadyDone++;
          continue;
        }
        if (m.sold_out) continue;
        const need = Number(m.rewardable_days || 0);
        const days = Number(m.play_days ?? totalPlayDays);
        const eligible =
          m.eligible != null ? !!m.eligible : need > 0 && days >= need;
        if (!eligible) continue;
        available++;
        if (scan) {
          names.push(cleanShopLabel(m.item_name, `${need}일차`));
          continue;
        }
        const mType = String(m.item_type || "").toUpperCase();
        if (!safeAccTypes.has(mType) || m.has_game_character || m.product_no)
          return null;
        const mrt = dailyShopRewardType(mType);
        const accRes = await dailyShopApi(
          `/attendances/accumulate-play/${encodeURIComponent(mrt)}?item_no=${encodeURIComponent(m.item_no)}`,
          "POST",
          { item_no: m.item_no },
        );
        if (!accRes?.json) return null;
        const accCode = Number(accRes.json.code);
        if (accCode === 0) {
          received++;
          names.push(cleanShopLabel(m.item_name, `${need}일차`));
        } else if (accCode === 90514) {
          alreadyDone++;
        } else if (accCode === 90513 || accCode === 90515) {
          return result(
            "확인 필요",
            "누적 플레이 일수가 반영되지 않았습니다. 게임 실행 후 다시 시도하세요.",
          );
        } else {
          return null;
        }
      }
      if (scan) {
        if (available)
          return result(
            "수령 가능",
            `누적 플레이 보상 ${available}개 수령 가능 · ${names.join(" / ")}`,
          );
        if (alreadyDone > 0)
          return result(
            "완료됨",
            `누적 플레이 ${totalPlayDays}일 · 수령 완료 (${alreadyDone}/${accPlays.length})`,
          );
        return result(
          "조건 미충족",
          `누적 플레이 ${totalPlayDays}일 · 게임 실행 후 수령 가능`,
        );
      }
      if (received > 0)
        return result(
          "완료됨",
          `누적 플레이 보상 ${received}개 수령 (${totalPlayDays}일차) · ${names.join(" / ")}`,
        );
      if (alreadyDone > 0)
        return result(
          "완료됨",
          `누적 플레이 ${totalPlayDays}일 · 보상 완료 확인 (${alreadyDone}/${accPlays.length})`,
        );
      return result(
        "확인 필요",
        `누적 플레이 ${totalPlayDays}일 · 받을 보상이 없습니다. 게임 실행 후 다시 시도하세요.`,
      );
    }
    if (!Array.isArray(rewards) || !rewards.length) {
      if (v.event_ended) return result("완료됨", "이벤트 종료 · 건너뜀");
      return null;
    }
    const p = dateParts();
    const iso = `${p.year}-${p.month}-${p.day}`,
      dot = `${p.year}.${p.month}.${p.day}`,
      shortDot = `${Number(p.month)}.${Number(p.day)}`;
    const todayReward =
      rewards.find((r) => r.eligible === true) ||
      rewards.find((r) => {
        const d = String(r.attendance_date || "").trim();
        return d.includes(iso) || d.includes(dot) || d === shortDot;
      });
    if (!todayReward) {
      if (v.event_ended) return result("완료됨", "이벤트 종료 · 건너뜀");
      return null;
    }
    let totalDays = Number(
      v.accumulated_attendances?.total_attendance_days || 0,
    );
    let daily;
    if (todayReward.is_received) {
      daily = result("완료됨", "오늘 출석 완료 확인 · 건너뜀");
    } else if (scan) {
      daily = result(
        "수령 가능",
        "오늘 출석: " + cleanShopLabel(todayReward.item_name, "수령 가능"),
      );
    } else {
      const itemType = String(todayReward.item_type || "").toUpperCase();
      if (!itemType || itemType === "ITEMBOX" || todayReward.has_game_character)
        return null;
      const rt = dailyShopRewardType(itemType);
      check();
      const claimed = await dailyShopApi(
        `/attendances/daily/${encodeURIComponent(rt)}?item_no=${encodeURIComponent(todayReward.item_no)}&reward_type=${encodeURIComponent(rt)}`,
        "POST",
        { item_no: todayReward.item_no, reward_type: rt },
      );
      if (!claimed?.json) return null;
      const code = Number(claimed.json.code);
      if (code === 0) {
        daily = result(
          "완료됨",
          "즉시 출석 · " + cleanShopLabel(todayReward.item_name, "지급됨"),
        );
        if (claimed.json.value?.total_attendance_days != null)
          totalDays = Number(claimed.json.value.total_attendance_days);
        else totalDays++;
      } else if (code === 90514) {
        daily = result("완료됨", "이미 출석 완료");
      } else if (code === 90513) {
        daily = result(
          "확인 필요",
          "오늘 게임 플레이 기록이 없습니다. 게임 실행 후 다시 시도하세요.",
        );
      } else {
        return null;
      }
    }
    const accRewards = v.accumulated_attendances?.rewards || [];
    let received = 0,
      available = 0;
    const names = [];
    for (const m of accRewards) {
      check();
      if (m.is_received || m.sold_out) continue;
      const need = Number(m.rewardable_days || 0);
      const eligible = need > 0 ? totalDays >= need : !!m.eligible;
      if (!eligible) continue;
      available++;
      if (scan) continue;
      const mType = String(m.item_type || "").toUpperCase();
      if (!safeAccTypes.has(mType) || m.has_game_character || m.product_no)
        return null;
      const mrt = dailyShopRewardType(mType);
      const accRes = await dailyShopApi(
        `/attendances/accumulate/${encodeURIComponent(mrt)}?item_no=${encodeURIComponent(m.item_no)}`,
        "POST",
        { item_no: m.item_no },
      );
      if (!accRes?.json) return null;
      const accCode = Number(accRes.json.code);
      if (accCode === 0 || accCode === 90514) {
        received++;
        names.push(cleanShopLabel(m.item_name, `${need}일 누적`));
      } else {
        return null;
      }
    }
    const bonus = result(
      scan && available ? "수령 가능" : "완료됨",
      scan && available
        ? `누적 보상 ${available}개 수령 가능`
        : received
          ? `누적 보상 ${received}개 수령 · ${names.join(" / ")}`
          : "받을 누적 보상 없음",
    );
    return withMilestones(daily, bonus);
  }
  async function flakeShopApi(path, method = "GET", body = null) {
    const suat = readCookie("SUAT");
    if (!suat || typeof fetch !== "function") return null;
    let uuid = "";
    try {
      uuid = localStorage.getItem("sgs_da_uuid") || readCookie("sgs_da_uuid");
    } catch (_) {}
    const headers = {
      Authorization: "Bearer " + suat,
      "X-Lang": "ko",
      "X-Nation": "KR",
      "X-Timezone": "Asia/Seoul",
      "X-Utc-Offset": "540",
      "caller-id": "flake-fe",
      ...(uuid ? { "caller-detail": uuid } : {}),
    };
    if (body) headers["Content-Type"] = "application/json";
    try {
      const res = await fetch("https://api.onstove.com/flake-shop/v1" + path, {
        method,
        credentials: "include",
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const json = await res.json().catch(() => null);
      return { ok: res.ok, status: res.status, json };
    } catch (_) {
      return null;
    }
  }
  async function runMissionsApi(task, scan = false) {
    check();
    const page = await flakeShopApi("/page?page_type=MISSION");
    if (!page?.ok || page.json?.code !== 0 || !page.json?.value) return null;
    const singleComps = (page.json.value.component_list || []).filter(
      (c) => String(c.type || "").toUpperCase() === "SINGLE",
    );
    if (!singleComps.length) return null;
    const compResults = await Promise.all(
      singleComps.map((c) =>
        flakeShopApi(
          `/mission/component?component_no=${encodeURIComponent(c.component_no)}`,
        ),
      ),
    );
    const allMissions = [];
    for (let i = 0; i < compResults.length; i++) {
      const cr = compResults[i];
      if (!cr?.ok || cr.json?.code !== 0 || !cr.json?.value) return null;
      const compNo =
        cr.json.value.component_info?.component_no ??
        singleComps[i].component_no;
      for (const m of cr.json.value.missions || []) {
        if (!m?.title) continue;
        allMissions.push({ ...m, component_no: compNo });
      }
    }
    const catalog = [];
    for (const m of allMissions) {
      const name = String(m.title).trim();
      if (!name || catalog.some((t) => t.name === name)) continue;
      catalog.push({
        id: "click:" + encodeURIComponent(name),
        name,
        mission: true,
        visitOnly:
          !!m.is_visit_mission || /방문|구경|보러가기|미리보기/.test(name),
        dynamic: true,
        clickReward: true,
      });
    }
    if (!task.mission) syncMissionCatalog(catalog);
    const targetIds = task.mission
      ? new Set([task.id])
      : task.selectedTasks
        ? new Set(task.selectedTasks.map((t) => t.id))
        : null;
    const targets = allMissions.filter((m) => {
      const id = "click:" + encodeURIComponent(String(m.title).trim());
      return !targetIds || targetIds.has(id);
    });
    if (task.mission && !targets.length) {
      status(task.id, result("탐지 안 됨", "현재 페이지에 이 미션이 없습니다."));
      return { handled: true, fallbackTasks: [] };
    }
    const fallbackTasks = [];
    // 플레이크 잔액 갱신은 계정 단위 락이 걸리므로 미션 API를 순차(1건씩) 호출해 동시 충돌(6011)을 막는다.
    const postParticipate = async (missionNo, componentNo) => {
      let res = await flakeShopApi("/mission/participate", "POST", {
        mission_no: missionNo,
        component_no: componentNo,
      });
      if (Number(res?.json?.code) === 6011) {
        await sleep(200);
        res = await flakeShopApi("/mission/participate", "POST", {
          mission_no: missionNo,
          component_no: componentNo,
        });
      }
      return res;
    };
    for (const m of targets) {
      check();
      const name = String(m.title).trim();
      const id = "click:" + encodeURIComponent(name);
      const st = String(m.status || "").toUpperCase();
      if (st === "COMPLETE" || st === "COMPLETED") {
        status(id, result("완료됨", "수령 완료 확인 · 건너뜀"));
        continue;
      }
      if (scan) {
        status(
          id,
          result(
            st === "RECEIVABLE" ? "수령 가능" : "미완료",
            "사이트 상태: " + (st === "RECEIVABLE" ? "받기" : "미션하기"),
          ),
        );
        continue;
      }
      if (st !== "RECEIVABLE" && !m.is_visit_mission) {
        status(
          id,
          result("조건 미충족", "앱 로그인·미니게임·응모 등 직접 참여 필요"),
        );
        continue;
      }
      status(id, result("스캔 중", "API 즉시 처리 중"));
      const p1 = await postParticipate(m.mission_no, m.component_no);
      if (!p1?.json) {
        fallbackTasks.push(
          catalog.find((t) => t.id === id) || { id, name, mission: true },
        );
        continue;
      }
      const c1 = Number(p1.json.code);
      if (c1 === 6015) {
        status(id, result("완료됨", "이미 수령 완료"));
        continue;
      }
      if (c1 === 6017 || c1 === 6018) {
        status(
          id,
          result("조건 미충족", c1 === 6017 ? "선착순 마감" : "기간 종료"),
        );
        continue;
      }
      if (c1 === 6020) {
        if (m.is_visit_mission) {
          fallbackTasks.push(
            catalog.find((t) => t.id === id) || { id, name, mission: true },
          );
        } else {
          status(id, result("조건 미충족", "미션 조건 미충족"));
        }
        continue;
      }
      if (c1 !== 0) {
        fallbackTasks.push(
          catalog.find((t) => t.id === id) || { id, name, mission: true },
        );
        continue;
      }
      const st1 = String(p1.json.value?.status || "").toUpperCase();
      const rewardLabel = m.reward_amount
        ? `${Number(m.reward_amount).toLocaleString()} 플레이크`
        : "지급됨";
      if (st1 === "COMPLETE" || st1 === "COMPLETED") {
        status(id, result("완료됨", "즉시 완료 · " + rewardLabel));
        continue;
      }
      if (st1 === "RECEIVABLE") {
        const p2 = await postParticipate(m.mission_no, m.component_no);
        const c2 = Number(p2?.json?.code);
        const st2 = String(p2?.json?.value?.status || "").toUpperCase();
        if (
          c2 === 6015 ||
          (c2 === 0 && (st2 === "COMPLETE" || st2 === "COMPLETED"))
        ) {
          status(id, result("완료됨", "방문·수령 즉시 완료 · " + rewardLabel));
          continue;
        }
      }
      fallbackTasks.push(
        catalog.find((t) => t.id === id) || { id, name, mission: true },
      );
    }
    return { handled: true, fallbackTasks };
  }
  async function executeTask(task, scan, mode) {
    const started = Date.now();
    if (task.draw) {
      const draw = await runDraw({ scan, mode });
      const value = withMilestones(draw, await runMilestones("draw", scan));
      status(task.id, value);
      log(
        `${task.name} · ${elapsed(started)} · ${value.state} — ${value.detail}`,
      );
      return;
    }
    if (task.game) {
      status(task.id, result("스캔 중", "출석 API 즉시 확인 중"));
      const fast = await runShopApi(task, scan);
      if (fast) {
        status(task.id, fast);
        log(
          `${task.name} · ${elapsed(started)} · ${fast.state} — ${fast.detail}`,
        );
        return;
      }
    }
    if (task.id === "missions" || task.mission) {
      const fastMissions = await runMissionsApi(task, scan);
      if (fastMissions?.handled) {
        if (!fastMissions.fallbackTasks.length) {
          log(`${task.name} · ${elapsed(started)} · API 즉시 처리 완료`);
          return;
        }
        task = task.mission
          ? task
          : { ...task, selectedTasks: fastMissions.fallbackTasks };
      }
    }
    const id = crypto.randomUUID(),
      key = PREFIX + id,
      host = task.game ? "event.onstove.com" : "reward.onstove.com",
      path = task.game
        ? `/ko/dailyshop/${task.game}/${month()}`
        : task.draw
          ? "/ko/event"
          : "/ko";
    activeJobs.add(key);
    GM_setValue(key, {
      owner: leaseId,
      task: task.id,
      missionTask: task.mission ? task : undefined,
      selectedTasks: task.selectedTasks,
      host,
      path,
      date: today(),
      scan,
      mode,
    });
    status(task.id, result("스캔 중", "최신 페이지를 여는 중"));
    let value,
      tab,
      lastCatalog,
      listenerId = null,
      wakeResolve = null;
    const wake = () => {
      if (wakeResolve) {
        const resolve = wakeResolve;
        wakeResolve = null;
        resolve();
      }
    };
    if (typeof GM_addValueChangeListener === "function") {
      try {
        listenerId = GM_addValueChangeListener(key, wake);
      } catch (_) {}
    }
    try {
      tab = GM_openInTab(`https://${host}${path}#stoveDaily=${id}`, {
        active: false,
        insert: true,
        setParent: true,
      });
      const end =
        Date.now() + (task.id === "missions" || task.game ? 120000 : 75000);
      while (Date.now() < end) {
        check();
        const current = GM_getValue(key, null);
        if (Array.isArray(current?.catalog)) {
          const signature = JSON.stringify(current.catalog);
          if (signature !== lastCatalog) {
            syncMissionCatalog(current.catalog);
            lastCatalog = signature;
          }
        }
        if (current?.items)
          for (const [id, item] of Object.entries(current.items))
            status(id, item);
        if (current?.progress) status(task.id, current.progress);
        if (current?.result) {
          value = current.result;
          break;
        }
        if (tab?.closed) {
          value = result("확인 필요", "작업 탭이 닫혔습니다.");
          break;
        }
        await new Promise((resolve) => {
          wakeResolve = () => {
            clearTimeout(timer);
            resolve();
          };
          const timer = ownSetTimeout(() => {
            wakeResolve = null;
            resolve();
          }, 150);
        });
      }
      value =
        value ||
        result("확인 필요", "응답 시간 초과 · 로그인/스크립트 실행 상태 확인");
      status(task.id, value);
      if (task.id === "missions" && value.state === "확인 필요") {
        const items = GM_getValue(key, null)?.items || {};
        for (const mission of task.selectedTasks ||
          TASKS.filter((t) => t.mission))
          if (
            !items[mission.id] ||
            ["스캔 중", "갱신 대기"].includes(items[mission.id].state)
          )
            status(mission.id, value);
        if (!failedTasks().some((failed) => failed.mission))
          missionError(value);
      }
      log(
        `${task.name} · ${elapsed(started)} · ${value.state} — ${value.detail}`,
      );
    } finally {
      if (
        listenerId !== null &&
        typeof GM_removeValueChangeListener === "function"
      ) {
        try {
          GM_removeValueChangeListener(listenerId);
        } catch (_) {}
      }
      const current = GM_getValue(key, null);
      if (current) GM_setValue(key, { ...current, cancelled: true });
      for (const visitKey of current?.visitKeys || []) GM_deleteValue(visitKey);
      try {
        tab?.close();
      } catch (_) {}
      GM_deleteValue(key);
      activeJobs.delete(key);
    }
  }
  async function runPlan(scan, mode, date, execute = executeTask) {
    check();
    if (today() !== date)
      throw new Error("날짜가 바뀌었습니다. 다시 실행하세요.");
    const shopTasks = TASKS.filter((task) => task.game);
    const results = await Promise.allSettled([
      ...shopTasks.map((task) => execute(task, scan, mode)),
      execute({ id: "missions", name: "미션 묶음" }, scan, mode),
      execute(
        TASKS.find((task) => task.draw),
        scan,
        mode,
      ),
    ]);
    check();
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
    if (today() !== date)
      throw new Error("날짜가 바뀌었습니다. 다시 실행하세요.");
  }
  async function start(scan = false) {
    if (running) return;
    if (location.hostname === "lostark.game.onstove.com") {
      const existing = GM_getValue(LOCK, null);
      if (existing && Date.now() - existing.time < 15000) {
        summary.textContent = "이미 다른 탭에서 일일 보상을 처리 중입니다.";
        log("다른 창에서 일일 보상 실행 중입니다. 새 탭을 열지 않았습니다.");
        return;
      }
      const id = crypto.randomUUID();
      const key = PREFIX + "launch:" + id;
      GM_setValue(key, { scan, mode: modeSelect.value, time: Date.now() });
      running = true;
      try {
        GM_openInTab("https://reward.onstove.com/ko/event#stoveLaunch=" + id, {
          active: true,
          insert: true,
          setParent: true,
        });
        summary.textContent = "뽑기 탭에서 일괄 처리를 이어갑니다.";
        log(
          "선택한 금액과 실행 요청을 새 뽑기 탭으로 전달했습니다. 진행·결과는 새 탭에서 확인하세요.",
        );
      } catch (e) {
        GM_deleteValue(key);
        log("새 탭을 열지 못했습니다: " + e.message);
      } finally {
        setTimeout(() => {
          running = false;
        }, 2000);
        setTimeout(() => GM_deleteValue(key), 120000);
      }
      return;
    }
    if (
      location.hostname !== "reward.onstove.com" ||
      location.pathname !== "/ko/event"
    ) {
      if (location.hostname === "reward.onstove.com") {
        sessionStorage.setItem(
          PREFIX + "continue",
          JSON.stringify({ scan, mode: modeSelect.value, time: Date.now() }),
        );
        location.assign("https://reward.onstove.com/ko/event");
      } else
        log(
          "캡슐 뽑기 페이지에서 실행하세요: https://reward.onstove.com/ko/event",
        );
      return;
    }
    if (running) return;
    const existing = GM_getValue(LOCK, null);
    if (existing && Date.now() - existing.time < 15000) {
      summary.textContent = "이미 다른 탭에서 일일 보상을 처리 중입니다.";
      log("다른 창에서 일일 보상 실행 중입니다.");
      return;
    }
    running = true;
    leaseId = crypto.randomUUID();
    GM_setValue(LOCK, { id: leaseId, time: Date.now() });
    await sleep(80);
    if (GM_getValue(LOCK, null)?.id !== leaseId) {
      running = false;
      log("다른 창에서 실행을 시작했습니다.");
      return;
    }
    running = true;
    stopped = false;
    output.textContent = "";
    const mode = modeSelect.value;
    for (const b of modeButtons) b.disabled = true;
    const startDate = today();
    const started = Date.now();
    const heartbeat = setInterval(() => {
      if (GM_getValue(LOCK, null)?.id === leaseId)
        GM_setValue(LOCK, { id: leaseId, time: Date.now() });
    }, 1000);
    for (let i = TASKS.length - 1; i >= 0; i--) {
      if (!TASKS[i].dynamic) continue;
      rows.get(TASKS[i].id)?.element.remove();
      rows.delete(TASKS[i].id);
      TASKS.splice(i, 1);
    }
    clickTasks = [];
    for (const row of rows.values())
      document.getElementById("stove-daily-status-grid")?.append(row.element);
    for (const task of TASKS) status(task.id, result("대기"));
    try {
      await runPlan(scan, mode, startDate);
    } catch (e) {
      log(e.message);
      for (const [id, row] of rows)
        if (["대기", "스캔 중", "뽑는 중", "방문 중"].includes(row.value.state))
          status(id, result("중단됨"));
    } finally {
      clearInterval(heartbeat);
      if (GM_getValue(LOCK, null)?.id === leaseId) GM_deleteValue(LOCK);
      running = false;
      for (const b of modeButtons) b.disabled = false;
      refreshRetryButtons();
      const detected = [...rows.values()].filter(
        (r) => !["탐지 안 됨", "건너뜀"].includes(r.value.state),
      );
      const count = detected.filter((r) => r.value.state === "완료됨").length;
      summary.textContent =
        count === detected.length && detected.length
          ? `전체 완료됨 · ${elapsed(started)}`
          : `${scan ? "스캔" : "처리"} 종료 · 완료 ${count}/${detected.length} · 재시도 ${failedTasks().length} · ${elapsed(started)}`;
    }
  }
  async function retryTask(id, execute = executeTask) {
    if (running) return;
    const started = Date.now();
    const ids = Array.isArray(id) ? id : [id];
    const tasks = failedTasks().filter((task) => ids.includes(task.id));
    if (!tasks.length) return;
    if (
      location.hostname !== "reward.onstove.com" ||
      location.pathname !== "/ko/event"
    ) {
      log("재시도는 캡슐 뽑기 페이지의 결과 패널에서 실행하세요.");
      return;
    }
    const existing = GM_getValue(LOCK, null);
    if (existing && Date.now() - existing.time < 15000) {
      log("다른 창에서 일일 보상 실행 중입니다.");
      return;
    }
    running = true;
    stopped = false;
    leaseId = crypto.randomUUID();
    GM_setValue(LOCK, { id: leaseId, time: Date.now() });
    await sleep(80);
    if (GM_getValue(LOCK, null)?.id !== leaseId) {
      running = false;
      refreshRetryButtons();
      log("다른 창에서 실행을 시작했습니다.");
      return;
    }
    for (const b of modeButtons) b.disabled = true;
    refreshRetryButtons();
    const heartbeat = setInterval(() => {
      if (GM_getValue(LOCK, null)?.id === leaseId)
        GM_setValue(LOCK, { id: leaseId, time: Date.now() });
    }, 1000);
    try {
      const missionRetries = tasks.filter((task) => task.mission);
      const plan = tasks.filter((task) => !task.mission);
      if (missionRetries.length)
        plan.push({
          id: "missions",
          name: "미션 재시도",
          selectedTasks: missionRetries,
        });
      for (const task of plan) {
        check();
        const targets = task.selectedTasks || [task];
        for (const target of targets)
          status(
            target.id,
            result("재시도 중", "실패한 항목만 묶어서 확인합니다."),
          );
        try {
          const value = await execute(task, false, modeSelect.value);
          if (value) for (const target of targets) status(target.id, value);
        } catch (e) {
          for (const target of targets)
            status(target.id, result("확인 필요", e.message));
          log(`${task.name} 재시도 실패: ${e.message}`);
        }
      }
    } catch (e) {
      log(e.message);
    } finally {
      clearInterval(heartbeat);
      if (GM_getValue(LOCK, null)?.id === leaseId) GM_deleteValue(LOCK);
      running = false;
      for (const b of modeButtons) b.disabled = false;
      refreshRetryButtons();
      const completed = [...rows.values()].filter(
        (item) => item.value?.state === "완료됨",
      ).length;
      summary.textContent = `재시도 종료 · 완료 ${completed} · 재시도 필요 ${failedTasks().length} · ${elapsed(started)}`;
    }
  }
  function stop() {
    stopped = true;
    for (const key of activeJobs) {
      const job = GM_getValue(key, null);
      if (job) GM_setValue(key, { ...job, cancelled: true });
    }
    log("중단 요청됨 · 이미 전송된 수령/뽑기 1회는 취소되지 않습니다.");
  }
  function init() {
    if (location.hostname === "store.onstove.com") {
      runGameVisit().catch((e) => console.warn("[일일 보상] 방문 창 정리:", e));
      return;
    }
    if (token) {
      worker();
      return;
    }
    if (document.getElementById("stove-daily-extension")) return;
    const panel = document.createElement("section");
    panel.id = "stove-daily-extension";
    panel.style.cssText =
      "position:fixed;left:16px;bottom:16px;box-sizing:border-box;width:350px;max-width:calc(100vw - 32px);max-height:85vh;overflow:auto;padding:12px;background:#20242c;color:white;z-index:999998;border-radius:10px;font:13px/1.5 sans-serif;box-shadow:0 2px 12px #0006";
    const title = document.createElement("strong");
    title.textContent = "Stove Daily Companion · 1.0.30";
    panel.append(title);
    summary = document.createElement("div");
    summary.textContent =
      location.hostname === "lostark.game.onstove.com"
        ? location.pathname.startsWith("/Inspection/")
          ? "로스트아크 점검 중 · 보상은 뽑기 탭에서 진행합니다."
          : "시작하면 뽑기 탭에서 일괄 처리를 진행합니다."
        : "출석·미션 수령과 현재 탭 뽑기를 동시에 진행합니다.";
    summary.style.margin = "6px 0";
    panel.append(summary);
    modeSelect = { value: "100" };
    const group = document.createElement("div");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "뽑기 금액 선택");
    group.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;margin:8px 0";
    const updateChoice = (value) => {
      modeSelect.value = value;
      for (const b of modeButtons) {
        const chosen = b.dataset.value === value;
        b.setAttribute("aria-pressed", String(chosen));
        b.textContent = (chosen ? "✓ " : "") + b.dataset.label;
        b.style.cssText =
          "all:unset;box-sizing:border-box;display:block;font:700 13px/1.5 sans-serif;padding:9px 10px;border-radius:7px;border:2px solid " +
          (chosen ? "#86caff" : "#667489") +
          ";background:" +
          (chosen ? "#d9edff" : "#303d50") +
          ";color:" +
          (chosen ? "#09223e" : "#ffffff") +
          ";cursor:pointer";
      }
    };
    for (const [value, name] of [
      ["100", "100 플레이크"],
      ["1000", "1,000 플레이크"],
      ["none", "뽑기 안 함"],
    ]) {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.value = value;
      b.dataset.label = name;
      b.onclick = () => {
        if (!running) {
          GM_setValue(PREFIX + "drawMode", value);
          updateChoice(value);
        }
      };
      modeButtons.push(b);
      group.append(b);
    }
    const savedMode = GM_getValue(PREFIX + "drawMode", "100");
    updateChoice(
      ["100", "1000", "none"].includes(savedMode) ? savedMode : "100",
    );
    panel.append(group);
    const hint = document.createElement("div");
    hint.textContent = "하루 30회 · 오늘 남은 횟수만 뽑기";
    hint.style.cssText = "font-size:11px;color:#bbc4d2;margin:5px 0";
    panel.append(hint);
    const statusGrid = document.createElement("div");
    statusGrid.id = "stove-daily-status-grid";
    statusGrid.style.cssText =
      "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin-top:8px";
    addTaskRow = (task, statusGrid) => {
      const row = document.createElement("div");
      row.style.cssText =
        "box-sizing:border-box;min-width:0;padding:7px;border:1px solid #ffffff20;border-radius:7px;background:#29303b";
      const heading = document.createElement("div");
      heading.style.cssText =
        "display:flex;align-items:flex-start;justify-content:space-between;gap:4px;min-width:0;font-size:12px";
      const name = document.createElement("span");
      name.textContent =
        {
          riichi: "마작 출석",
          indie: "스토어 출석",
          draw: "캡슐 뽑기",
        }[task.id] || task.name;
      name.title = task.name;
      name.style.cssText = "min-width:0;overflow-wrap:anywhere";
      const badge = document.createElement("button");
      badge.type = "button";
      badge.disabled = true;
      badge.onclick = () => retryTask(task.id);
      badge.style.cssText =
        "all:unset;flex:0 0 auto;color:#afd2ff;white-space:nowrap;text-align:right;font-weight:700";
      badge.textContent = "미확인";
      const detail = document.createElement("div");
      detail.style.cssText =
        "font-size:11px;color:#bbc4d2;margin-top:3px;overflow-wrap:anywhere";
      heading.append(name, badge);
      row.append(heading, detail);
      statusGrid.append(row);
      rows.set(task.id, {
        name,
        badge,
        detail,
        element: row,
        value: result("미확인"),
      });
    };
    for (const task of TASKS) addTaskRow(task, statusGrid);
    clickSummary = document.createElement("div");
    clickSummary.id = "stove-daily-click-summary";
    clickSummary.style.cssText = "font-size:12px;color:#afd2ff;margin-top:8px";
    clickGrid = document.createElement("div");
    clickGrid.id = "stove-daily-click-grid";
    clickGrid.style.cssText = statusGrid.style.cssText;
    panel.append(clickSummary, clickGrid);
    updateMissionSummary();
    panel.append(statusGrid);
    const controls = document.createElement("div");
    controls.style.cssText =
      "display:flex;flex-wrap:wrap;gap:6px;margin-top:10px";
    for (const [name, handler] of [
      [
        "일일 보상 한 번에 받기",
        () =>
          failedTasks().length
            ? retryTask(failedTasks().map((t) => t.id))
            : start(false),
      ],
      ["상태만 스캔", () => start(true)],
      ["중단", stop],
    ]) {
      const b = document.createElement("button");
      b.textContent = name;
      b.onclick = handler;
      b.style.cssText =
        "background:#176bc0;color:white;border:0;border-radius:5px;padding:7px;cursor:pointer";
      controls.append(b);
    }
    panel.append(controls);
    historyBox = document.createElement("div");
    historyBox.style.cssText =
      "margin-top:12px;border-top:1px solid #ffffff40;padding-top:10px";
    panel.append(historyBox);
    const exportButton = document.createElement("button");
    exportButton.textContent = "기록 JSON 저장";
    exportButton.style.cssText =
      "background:#384557;color:white;padding:6px;border:1px solid #65748c;margin:6px 0";
    exportButton.onclick = exportHistory;
    panel.append(exportButton);
    const details = document.createElement("details"),
      caption = document.createElement("summary");
    caption.textContent = "상세 로그";
    details.append(caption);
    output = document.createElement("pre");
    output.style.cssText =
      "white-space:pre-wrap;max-height:120px;overflow:auto;font:11px/1.4 sans-serif";
    details.append(output);
    panel.append(details);
    const expandedContent = document.createElement("div");
    expandedContent.id = "stove-daily-expanded-content";
    expandedContent.append(...panel.childNodes);
    const compactBar = document.createElement("div");
    compactBar.style.cssText =
      "display:flex;align-items:center;justify-content:flex-end;gap:6px";
    const foldButton = document.createElement("button");
    foldButton.type = "button";
    foldButton.setAttribute("aria-controls", expandedContent.id);
    foldButton.style.cssText =
      "all:unset;cursor:pointer;color:#c4ddfa;font:12px/1.5 sans-serif;padding:4px 6px;white-space:nowrap";
    const runButton = controls.querySelector("button");
    mainButton = runButton;
    let collapsed = !!GM_getValue(PREFIX + "collapsed", false);
    const updateFold = () => {
      expandedContent.hidden = collapsed;
      expandedContent.style.display = collapsed ? "none" : "block";
      panel.style.width = collapsed ? "max-content" : "350px";
      panel.style.padding = collapsed ? "7px" : "12px";
      foldButton.textContent = collapsed ? "펼치기" : "접기";
      foldButton.setAttribute("aria-expanded", String(!collapsed));
      if (collapsed) compactBar.prepend(runButton);
      else controls.prepend(runButton);
    };
    foldButton.onclick = () => {
      collapsed = !collapsed;
      GM_setValue(PREFIX + "collapsed", collapsed);
      updateFold();
    };
    compactBar.append(foldButton);
    panel.append(compactBar, expandedContent);
    updateFold();
    document.body.append(panel);
    renderHistory();
    window.addEventListener("pagehide", () => {
      if (running) stop();
    });
    window.addEventListener("keydown", (e) => {
      if (
        e.ctrlKey &&
        e.altKey &&
        e.shiftKey &&
        !e.metaKey &&
        !e.repeat &&
        (e.code === "KeyD" || e.key?.toLowerCase() === "d")
      ) {
        e.preventDefault();
        if (running) return;
        log("단축키(Ctrl+Alt+Shift+D)로 일일 보상 실행을 시작합니다.");
        if (failedTasks().length) retryTask(failedTasks().map((t) => t.id));
        else start(false);
      }
    });
    if (
      location.hostname === "reward.onstove.com" &&
      location.pathname === "/ko/event"
    ) {
      const hashParams = new URLSearchParams(location.hash.slice(1));
      const launchId = hashParams.get("stoveLaunch");
      if (launchId) {
        const key = PREFIX + "launch:" + launchId;
        const launch = GM_getValue(key, null);
        GM_deleteValue(key);
        if (
          launch &&
          Date.now() - launch.time >= 0 &&
          Date.now() - launch.time < 120000 &&
          ["100", "1000", "none"].includes(launch.mode) &&
          typeof launch.scan === "boolean"
        ) {
          updateChoice(launch.mode);
          start(launch.scan);
        } else
          log(
            "실행 요청이 만료되었거나 이미 사용되었습니다. 실행 버튼을 다시 누르세요.",
          );
        return;
      }
      const autoRunRaw = hashParams.get("stoveAutoRun");
      if (autoRunRaw && /^\d{13}$/.test(autoRunRaw)) {
        const ts = Number(autoRunRaw);
        const usedKey = PREFIX + "autoRunUsed";
        const lastUsed = GM_getValue(usedKey, 0);
        try {
          window.history.replaceState(
            null,
            "",
            location.pathname + location.search,
          );
        } catch (_) {}
        if (
          ts > lastUsed &&
          Date.now() - ts >= -5000 &&
          Date.now() - ts < 60000
        ) {
          GM_setValue(usedKey, ts);
          log("자동 실행 요청(#stoveAutoRun)으로 일일 보상을 시작합니다.");
          start(false);
        } else {
          log("만료되었거나 이미 처리된 자동 실행 요청입니다.");
        }
        return;
      }
      const pending = sessionStorage.getItem(PREFIX + "continue");
      sessionStorage.removeItem(PREFIX + "continue");
      if (pending) {
        try {
          const p = JSON.parse(pending);
          if (
            Date.now() - p.time < 60000 &&
            ["100", "1000", "none"].includes(p.mode)
          ) {
            updateChoice(p.mode);
            start(!!p.scan);
          }
        } catch (_) {}
      }
    }
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
