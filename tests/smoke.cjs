const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
let code = fs.readFileSync(
  path.join(__dirname, "..", "stove-daily-companion.user.js"),
  "utf8",
);
const entry = code.lastIndexOf("if (document.readyState");
const matches = [...code.matchAll(/^\/\/ @match\s+(\S+)/gm)].map((m) => m[1]);
if (entry < 0) throw new Error("Initialization entry not found");
code =
  code.slice(0, entry) +
  "globalThis.h={init,start,stop,today,runPlan,runMissionBatch,month,runDraw,claim,runShop,runShopApi,runMissionsApi,runMilestones,runMission,trackVisitTabs,prepareGameVisit,gameVisitRequest,gameVisitActive,gameConsentClose,runGameVisit,checkpointMissionVisit,restoreWorkerToken,clearWorkerResume,returnToMissionPage,shopButton,missionButton,drawCount,closeOfferwall,parseFlakes,totals,history,executeTask,status,retryTask,discoverClickMissions,syncMissionCatalog,failedTasks,withFastAnimations};})();";
let passed = 0;
const missionID = (name) => "click:" + encodeURIComponent(name);
function missionHTML(names, button = "받기") {
  return (
    '<div id="mission-widget-349"><span>클릭하고 매일 보상받기!</span>' +
    names
      .map(
        (name) =>
          `<div class="stds-box"><p>${name}</p><p>방문 보상 안내</p><button>${button}</button></div>`,
      )
      .join("") +
    "</div>"
  );
}
function octoberMissions(button = "받기") {
  const names = [
    "오늘의 1등 참여하기",
    "스토어 온라인 게임관 방문하기",
    "스토브 메인 방문하기",
    "앱 미니게임 플레이하기",
    "스토브 앱 로그인하기",
    "경품 응모하기",
  ];
  return (
    '<div id="mission-widget-377"><span>데일리 미션 참여하고 매일 보상받기!</span>' +
    names
      .map(
        (name) =>
          `<div class="stds-box"><p>${name}</p><p>${name} 미션 조건</p><button>${button}</button></div>`,
      )
      .join("") +
    "</div>"
  );
}
function fixture(html = "", options = {}) {
  const dom = new JSDOM(html, {
      url: options.url || "https://reward.onstove.com/ko/event",
      runScripts: "outside-only",
    }),
    w = dom.window,
    store = options.store || new Map();
  let now = options.time ?? Date.UTC(2026, 8, 5, 10);
  class Clock extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }
  w.Date = Clock;
  w.setTimeout = (fn, ms) => {
    now += ms;
    queueMicrotask(fn);
  };
  w.GM_getValue = (k, d) => (store.has(k) ? structuredClone(store.get(k)) : d);
  w.GM_setValue = (k, v) => store.set(k, structuredClone(v));
  w.GM_deleteValue = (k) => store.delete(k);
  if (options.windowName) w.name = options.windowName;
  for (const [key, value] of Object.entries(options.session || {}))
    w.sessionStorage.setItem(key, value);
  w.HTMLElement.prototype.getClientRects = function () {
    return !this.isConnected || this.closest("[hidden]") ? [] : [{}];
  };
  w.console.log = () => {};
  w.eval(code);
  return {
    w,
    h: w.h,
    doc: w.document,
    store,
    navigate: (url) => dom.reconfigure({ url }),
    close: () => w.close(),
  };
}
async function test(name, fn) {
  await fn();
  passed++;
  console.log("PASS", name);
}
function drawFixture(
  initial,
  mode,
  rewards = ["100 플레이크"],
  advance = true,
) {
  const f = fixture(
    `<div class="stds-box">오늘 뽑기 <span id="count">${initial}</span>/30회</div><button id="draw">${mode === "1000" ? "1,000" : "100"} 뽑기</button>`,
  );
  let clicks = 0;
  f.doc.querySelector("#draw").onclick = () => {
    clicks++;
    if (!advance) return;
    f.doc.querySelector("#count").textContent = initial + clicks;
    const p = f.doc.createElement("div");
    p.className = "stds-dialog-panel";
    const r = f.doc.createElement("span");
    r.className = "l1l2-flakehub-popup-common-received_reward";
    r.textContent = rewards[(clicks - 1) % rewards.length];
    p.append(r);
    const close = f.doc.createElement("button");
    close.textContent = "닫기";
    close.onclick = () => p.remove();
    p.append(close);
    f.doc.body.append(p);
  };
  return Object.assign(f, { clicks: () => clicks });
}
(async () => {
  for (const mode of ["100", "1000"])
    await test(`팝업 유지 ${mode} 한번 더 / 동일 보상 5회 기록`, async () => {
      const label = mode === "1000" ? "1,000" : "100";
      const f = fixture(
        `<div class="stds-box">오늘 뽑기 <span id="count">25</span>/30회</div><button id="main">${label} 뽑기</button><div class="stds-dialog-panel"><span class="l1l2-flakehub-popup-common-received_reward">100 플레이크</span><button id="more">${label} 뽑기 한번 더!</button><button id="close">닫기</button></div>`,
      );
      let n = 0;
      const panel = f.doc.querySelector(".stds-dialog-panel");
      f.doc.querySelector("#main").onclick = () => {
        throw Error("메인 재클릭 금지");
      };
      f.doc.querySelector("#close").onclick = () => {
        throw Error("팝업 닫기 금지");
      };
      f.doc.querySelector("#more").onclick = () => {
        n++;
        f.doc.querySelector("#count").textContent = 25 + n;
      };
      assert.equal((await f.h.runDraw({ mode })).state, "완료됨");
      assert.equal(n, 5);
      assert.equal(f.doc.querySelector(".stds-dialog-panel"), panel);
      const run = f.h.history().at(-1);
      assert.equal(run.records.length, 5);
      assert.equal(f.h.totals(run).gained, 500);
      assert.equal(f.h.totals(run).spent, 5 * Number(mode));
      f.close();
    });
  await test("한번 더 요청 후 회차 미증가 시 재클릭 금지", async () => {
    const f = fixture(
      '<div class="stds-box">오늘 뽑기 10/30회</div><div class="stds-dialog-panel"><span class="l1l2-flakehub-popup-common-received_reward">100 플레이크</span><button>100 뽑기 한번 더!</button></div>',
    );
    let n = 0;
    f.doc.querySelector("button").onclick = () => n++;
    assert.equal((await f.h.runDraw({ mode: "100" })).state, "확인 필요");
    assert.equal(n, 1);
    assert.equal(f.h.totals(f.h.history().at(-1)).gained, 0);
    f.close();
  });
  await test("비활성 한번 더 버튼은 활성화 우회하지 않음", async () => {
    const f = fixture(
      '<div class="stds-box">오늘 뽑기 10/30회</div><button>100 뽑기</button><div class="stds-dialog-panel"><span class="l1l2-flakehub-popup-common-received_reward">100 플레이크</span><button disabled>100 뽑기 한번 더!</button></div>',
    );
    let n = 0;
    for (const b of f.doc.querySelectorAll("button")) b.onclick = () => n++;
    assert.equal((await f.h.runDraw({ mode: "100" })).state, "확인 필요");
    assert.equal(n, 0);
    f.close();
  });
  await test("방문 미션은 묶어서 1회 갱신 / 완료 항목 재처리 금지", async () => {
    const names = [
      "다양한 게임 보러가기",
      "MY홈 방문하기",
      "스토브 메인 방문하기",
      "스토브 앱 로그인하기",
      "게임 플레이하기",
    ];
    const f = fixture(missionHTML(names, "미션하기"), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const job = { owner: "owner", date: f.h.today(), task: "missions" };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    let reloads = 0;
    const calls = [];
    const perform = async (task, context) => {
      calls.push(task.id);
      return { state: !context.visited ? "갱신 대기" : "완료됨" };
    };
    assert.equal(
      await f.h.runMissionBatch(job, perform, () => reloads++),
      null,
    );
    await f.h.runMissionBatch(
      f.store.get("stove_daily_v2:batch"),
      perform,
      () => reloads++,
    );
    assert.equal(reloads, 1);
    assert.equal(calls.length, 10);
    assert.equal(calls.filter((id) => id === missionID(names[3])).length, 2);
    f.close();
  });
  await test("뽑기·미션·출석 2종 모두 동시 시작 / 모든 작업 완료까지 대기", async () => {
    const f = fixture(),
      started = [],
      releases = [];
    const pending = f.h.runPlan(false, "100", f.h.today(), (task) => {
      started.push(task.id);
      return new Promise((resolve) => releases.push(resolve));
    });
    let finished = false;
    pending.then(() => {
      finished = true;
    });
    assert.deepEqual(started, ["riichi", "indie", "missions", "draw"]);
    releases[0]();
    releases[1]();
    releases[2]();
    await new Promise(setImmediate);
    assert.equal(finished, false);
    releases[3]();
    await pending;
    assert.equal(finished, true);
    f.close();
  });
  await test("병렬 처리 중 중단하면 중단 오류를 반환", async () => {
    const f = fixture(),
      started = [],
      releases = [];
    const pending = f.h.runPlan(false, "100", f.h.today(), (task) => {
      started.push(task.id);
      return new Promise((resolve) => releases.push(resolve));
    });
    f.h.stop();
    releases.forEach((resolve) => resolve());
    await assert.rejects(pending, /중단됨/);
    assert.deepEqual(started, ["riichi", "indie", "missions", "draw"]);
    f.close();
  });
  await test("뽑기 실패 시 다른 보상 작업이 끝날 때까지 대기", async () => {
    const f = fixture(),
      releases = [];
    let ended = false;
    const pending = f.h.runPlan(false, "100", f.h.today(), (task) => {
      if (task.draw) return Promise.reject(new Error("뽑기 오류"));
      return new Promise((resolve) => releases.push(resolve));
    });
    const checked = assert.rejects(pending, /뽑기 오류/).then(() => {
      ended = true;
    });
    await new Promise(setImmediate);
    assert.equal(ended, false);
    releases[0]();
    await new Promise(setImmediate);
    releases[1]();
    assert.equal(ended, false);
    releases[2]();
    await checked;
    f.close();
  });
  await test("한 미션 탭에서 5개 수령 직렬 처리 및 결과 전달", async () => {
    const names = [
      "다양한 게임 보러가기",
      "MY홈 방문하기",
      "스토브 메인 방문하기",
      "스토브 앱 로그인하기",
      "게임 플레이하기",
    ];
    const f = fixture(missionHTML(names), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const job = {
      owner: "owner",
      date: f.h.today(),
      task: "missions",
      items: {},
    };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    let active = 0,
      max = 0,
      clicks = 0;
    for (const b of f.doc.querySelectorAll("button"))
      b.onclick = () => {
        active++;
        max = Math.max(max, active);
        clicks++;
        queueMicrotask(() => {
          b.textContent = "받기 완료";
          active--;
        });
      };
    await f.h.runMissionBatch(job);
    assert.equal(clicks, 5);
    assert.equal(max, 1);
    assert.equal(
      Object.values(f.store.get("stove_daily_v2:batch").items).filter(
        (v) => v.state === "완료됨",
      ).length,
      5,
    );
    f.close();
  });
  await test("클릭 보상 자동 발견과 외부 영역 제외 / 현재 목록만 수령", async () => {
    const names = [
      "다양한 게임 보러가기",
      "MY홈 방문하기",
      "스토브 메인 방문하기",
      "오늘의 1등 미리보기",
      "이클립스 공식 홈페이지 방문하기",
    ];
    const html =
      '<div id="mission-widget-999"><span>클릭하고 매일 보상받기!</span>' +
      names
        .map(
          (name) =>
            `<div class="stds-box"><p>${name}</p><p>안내</p><button>받기</button></div>`,
        )
        .join("") +
      '</div><div><p>스토브 앱 로그인하기</p><button>받기</button></div><div class="stds-box"><p>경품 응모하기</p><button id="outside">미션하기</button></div>';
    const f = fixture(html, {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const job = { owner: "owner", date: f.h.today(), task: "missions" };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    let clicks = 0;
    for (const b of f.doc.querySelectorAll("button"))
      b.onclick = () => {
        assert.notEqual(b.id, "outside");
        clicks++;
        b.textContent = "받기 완료";
      };
    assert.equal(f.h.discoverClickMissions().length, 5);
    await f.h.runMissionBatch(job);
    const saved = f.store.get("stove_daily_v2:batch");
    assert.equal(saved.catalog.length, 5);
    assert.equal(Object.keys(saved.items).length, 5);
    assert.equal(saved.items.mission4, undefined);
    assert.equal(
      Object.values(saved.items).filter((x) => x.state === "완료됨").length,
      5,
    );
    assert.equal(clicks, 5);
    f.close();
  });
  await test("동적 클릭 목록은 개수·완료·남음·실패를 표시하고 누락은 실패와 구분", () => {
    const f = fixture();
    f.h.init();
    const catalog = [
      {
        id: "mission0",
        name: "다양한 게임 보러가기",
        mission: true,
        visit: true,
      },
      {
        id: "click:new",
        name: "새 방문 미션",
        mission: true,
        visit: true,
        dynamic: true,
      },
    ];
    f.h.syncMissionCatalog(catalog);
    f.h.status("mission0", { state: "완료됨" });
    f.h.status("click:new", { state: "확인 필요" });
    f.h.status("mission4", { state: "탐지 안 됨" });
    const report = f.doc.querySelector(
      "#stove-daily-click-summary",
    ).textContent;
    assert(report.includes("일일 미션 2개"));
    assert(report.includes("수령 완료 1"));
    assert(report.includes("남음 1"));
    assert(report.includes("재시도 1"));
    assert.equal(
      f.doc.querySelector("#stove-daily-click-grid").children.length,
      2,
    );
    assert.equal(f.h.failedTasks().length, 1);
    assert(
      [...f.doc.querySelectorAll("button")].some(
        (b) => b.textContent === "실패 항목 다시 받기",
      ),
    );
    f.close();
  });
  await test("메인 일괄 재시도는 실패 두 건만 실행 / 완료 뽑기와 탐지 안 됨 제외", async () => {
    const f = fixture();
    f.h.init();
    f.h.status("riichi", { state: "확인 필요" });
    f.h.status("indie", { state: "확인 필요" });
    f.h.status("draw", { state: "완료됨" });
    f.h.status("mission4", { state: "탐지 안 됨" });
    const calls = [];
    f.w.GM_openInTab = (url) => {
      const id = new URL(url).hash.split("=")[1];
      const key = "stove_daily_v2:" + id;
      const job = f.store.get(key);
      calls.push(job.task);
      f.store.set(key, {
        ...job,
        result: { state: "완료됨", detail: "완료 확인" },
      });
      return { close() {}, closed: false };
    };
    const main = [...f.doc.querySelectorAll("button")].find(
      (b) => b.textContent === "실패 항목 다시 받기",
    );
    await main.onclick();
    assert.deepEqual(calls, ["riichi", "indie"]);
    assert.equal(main.textContent, "일일 보상 한 번에 받기");
    assert.equal(f.h.failedTasks().length, 0);
    f.close();
  });
  await test("일괄 재시도 중 중단하면 다음 실패 항목은 실행하지 않음", async () => {
    const f = fixture();
    f.h.init();
    f.h.status("riichi", { state: "확인 필요" });
    f.h.status("indie", { state: "확인 필요" });
    const calls = [];
    await f.h.retryTask(["riichi", "indie"], async (task) => {
      calls.push(task.id);
      f.h.stop();
      return { state: "완료됨" };
    });
    assert.deepEqual(calls, ["riichi"]);
    assert.equal(f.h.failedTasks().length, 1);
    f.close();
  });
  await test("미션 수령 성공 안내만 있고 완료 표시가 없으면 재시도 필요", async () => {
    const f = fixture(
      "<div><p>스토브 앱 로그인하기</p><button>받기</button></div>",
    );
    f.doc.querySelector("button").onclick = () => {
      const modal = f.doc.createElement("div");
      modal.className = "stds-dialog-panel";
      modal.innerHTML = "지급되었습니다<button>확인</button>";
      modal.querySelector("button").onclick = () => modal.remove();
      f.doc.body.append(modal);
    };
    assert.equal(
      (await f.h.runMission({ name: "스토브 앱 로그인하기" }, {})).state,
      "확인 필요",
    );
    f.close();
  });
  await test("10월 통합 데일리 목록 6개만 탐지 / 위클리 제외", () => {
    const f = fixture(
      octoberMissions("미션하기") +
        '<div id="mission-widget-380"><span>위클리 미션 참여하고 보상받기!</span><div class="stds-box"><p>매일 스토브 앱 로그인하기</p><button>미션하기</button></div></div>',
    );
    const catalog = f.h.discoverClickMissions();
    assert.equal(catalog.length, 6);
    assert.deepEqual(
      Array.from(catalog, (t) => t.name),
      [
        "오늘의 1등 참여하기",
        "스토어 온라인 게임관 방문하기",
        "스토브 메인 방문하기",
        "앱 미니게임 플레이하기",
        "스토브 앱 로그인하기",
        "경품 응모하기",
      ],
    );
    f.close();
  });
  await test("새 목록 스캔은 현재 6개만 확인 / 사라진 미션을 추가하지 않음", async () => {
    const f = fixture(octoberMissions(), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const job = {
      owner: "owner",
      date: f.h.today(),
      task: "missions",
      scan: true,
    };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    const began = f.w.Date.now();
    await f.h.runMissionBatch(job);
    const saved = f.store.get("stove_daily_v2:batch");
    assert.equal(saved.catalog.length, 6);
    assert.equal(Object.keys(saved.items).length, 6);
    assert.equal(saved.items.mission0, undefined);
    assert.equal(saved.items.mission1, undefined);
    assert.equal(
      saved.items[missionID("스토브 메인 방문하기")].state,
      "수령 가능",
    );
    assert(f.w.Date.now() - began < 1000);
    f.close();
  });
  await test("개별 확인에서도 없는 미션은 로딩 완료 즉시 판정", async () => {
    const f = fixture(octoberMissions());
    const began = f.w.Date.now();
    assert.equal(
      (await f.h.runMission({ name: "다양한 게임 보러가기", visit: true }, {}))
        .state,
      "탐지 안 됨",
    );
    assert(f.w.Date.now() - began < 1000);
    f.close();
  });
  await test("묶음 재시도는 선택한 미션만 수령하고 다른 받기 버튼은 유지", async () => {
    const f = fixture(octoberMissions(), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const catalog = f.h.discoverClickMissions();
    const selectedTasks = catalog.filter((t) => t.name.includes("방문하기"));
    const job = {
      owner: "owner",
      date: f.h.today(),
      task: "missions",
      selectedTasks,
    };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    const clicks = [];
    for (const card of f.doc.querySelectorAll(".stds-box"))
      card.querySelector("button").onclick = (e) => {
        clicks.push(card.querySelector("p").textContent);
        e.target.textContent = "받기 완료";
      };
    await f.h.runMissionBatch(job);
    assert.deepEqual(clicks, [
      "스토어 온라인 게임관 방문하기",
      "스토브 메인 방문하기",
    ]);
    assert.equal(
      Object.keys(f.store.get("stove_daily_v2:batch").items).length,
      2,
    );
    assert.equal(f.h.missionButton("스토브 앱 로그인하기").textContent, "받기");
    f.close();
  });
  await test("일괄 미션 재시도는 작업 탭 한 개 / 완료 출석과 뽑기 제외", async () => {
    const f = fixture();
    f.h.init();
    f.h.syncMissionCatalog([
      { id: "mission0", name: "첫 미션", mission: true, dynamic: true },
      { id: "mission2", name: "둘째 미션", mission: true, dynamic: true },
    ]);
    f.h.status("mission0", { state: "확인 필요" });
    f.h.status("mission2", { state: "확인 필요" });
    f.h.status("draw", { state: "완료됨" });
    const opened = [];
    f.w.GM_openInTab = (url) => {
      const key = "stove_daily_v2:" + new URL(url).hash.split("=")[1];
      const job = f.store.get(key);
      opened.push(job);
      assert.equal(job.task, "missions");
      assert.deepEqual(
        job.selectedTasks.map((t) => t.id),
        ["mission0", "mission2"],
      );
      f.store.set(key, {
        ...job,
        items: {
          mission0: { state: "탐지 안 됨" },
          mission2: { state: "완료됨" },
        },
        result: { state: "처리 종료" },
      });
      return { closed: false, close() {} };
    };
    await f.h.retryTask(["mission0", "mission2"]);
    assert.equal(opened.length, 1);
    assert.equal(f.h.failedTasks().length, 0);
    f.close();
  });
  await test("묶음 재시도 방문 후 새로고침은 한 번 / 완료 항목 재방문 금지", async () => {
    const f = fixture(octoberMissions("미션하기"), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const selectedTasks = f.h
      .discoverClickMissions()
      .filter((t) => t.name.includes("방문하기"));
    const job = {
      owner: "owner",
      date: f.h.today(),
      task: "missions",
      selectedTasks,
    };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    let reloads = 0;
    const calls = [];
    const perform = async (task, context) => {
      calls.push(task.id);
      return { state: context.visited ? "완료됨" : "갱신 대기" };
    };
    assert.equal(
      await f.h.runMissionBatch(job, perform, () => reloads++),
      null,
    );
    await f.h.runMissionBatch(
      f.store.get("stove_daily_v2:batch"),
      perform,
      () => reloads++,
    );
    assert.equal(reloads, 1);
    assert.equal(calls.length, 4);
    assert.equal(
      Object.keys(f.store.get("stove_daily_v2:batch").items).length,
      2,
    );
    f.close();
  });
  await test("참여·앱 미션도 먼저 링크 방문 / 새로고침 후 수령 또는 조건 미충족", async () => {
    const names = ["오늘의 1등 참여하기", "앱 미니게임 플레이하기"];
    const f = fixture(missionHTML(names, "미션하기"), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const job = { owner: "owner", date: f.h.today(), task: "missions" };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    f.w.unsafeWindow = f.w;
    const original = f.w.open;
    let visits = 0,
      closed = 0,
      claims = 0,
      reloads = 0;
    f.w.GM_openInTab = () => {
      visits++;
      return {
        close() {
          closed++;
        },
      };
    };
    for (const b of f.doc.querySelectorAll("button"))
      b.onclick = () => {
        if (b.textContent === "미션하기")
          f.w.open("https://reward.onstove.com/ko/today", "_blank");
        else {
          claims++;
          b.textContent = "받기 완료";
        }
      };
    const reload = () => {
      reloads++;
      f.h.missionButton(names[0]).textContent = "받기";
    };
    assert.equal(await f.h.runMissionBatch(job, undefined, reload), null);
    let saved = f.store.get("stove_daily_v2:batch");
    assert(Object.values(saved.items).every((v) => v.state === "갱신 대기"));
    await f.h.runMissionBatch(saved, undefined, reload);
    saved = f.store.get("stove_daily_v2:batch");
    assert.equal(saved.items[missionID(names[0])].state, "완료됨");
    assert.equal(saved.items[missionID(names[1])].state, "조건 미충족");
    assert.equal(visits, 2);
    assert.equal(closed, 2);
    assert.equal(claims, 1);
    assert.equal(reloads, 1);
    assert.equal(f.w.open, original);
    f.close();
  });
  await test("미션 스캔에서는 참여 링크도 열지 않음", async () => {
    const f = fixture(octoberMissions("미션하기"), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const job = {
      owner: "owner",
      date: f.h.today(),
      task: "missions",
      scan: true,
    };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    for (const b of f.doc.querySelectorAll("button"))
      b.onclick = () => {
        throw Error("스캔 중 클릭 금지");
      };
    await f.h.runMissionBatch(job);
    assert(
      Object.values(f.store.get("stove_daily_v2:batch").items).every(
        (v) => v.state === "미완료",
      ),
    );
    f.close();
  });
  await test("목록 갱신 시 사라진 상태 칸·실패 항목 제거 / 기존 완료 상태 유지", () => {
    const f = fixture(octoberMissions());
    f.h.init();
    const catalog = f.h.discoverClickMissions();
    f.h.syncMissionCatalog(catalog);
    f.h.status(catalog[0].id, { state: "확인 필요" });
    f.h.status(catalog[1].id, { state: "완료됨" });
    f.h.syncMissionCatalog(catalog.slice(1));
    const grid = f.doc.querySelector("#stove-daily-click-grid");
    assert.equal(grid.children.length, 5);
    assert(!grid.textContent.includes(catalog[0].name));
    assert.equal(f.h.failedTasks().length, 0);
    assert(
      f.doc
        .querySelector("#stove-daily-click-summary")
        .textContent.includes("수령 완료 1"),
    );
    f.h.syncMissionCatalog([]);
    assert.equal(grid.children.length, 0);
    assert.equal(
      f.doc.querySelector("#stove-daily-status-grid").children.length,
      3,
    );
    f.close();
  });
  await test("재시도 중 사라진 미션은 목록과 결과에서 제외 / 이전 목록 부활 금지", async () => {
    const f = fixture(octoberMissions(), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const current = f.h.discoverClickMissions()[0];
    const old = {
      id: "click:old",
      name: "없어진 미션",
      mission: true,
      dynamic: true,
    };
    const job = {
      owner: "owner",
      date: f.h.today(),
      task: "missions",
      selectedTasks: [current, old],
      catalog: [old],
      items: { [old.id]: { state: "갱신 대기" } },
    };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    const calls = [];
    await f.h.runMissionBatch(job, async (task) => {
      calls.push(task.id);
      return { state: "완료됨" };
    });
    assert.deepEqual(calls, [current.id]);
    assert.deepEqual(Object.keys(f.store.get("stove_daily_v2:batch").items), [
      current.id,
    ]);
    f.close();
  });
  await test("목록 로딩 실패도 메인 재시도 가능 / 성공하면 오류 칸 제거", async () => {
    const f = fixture();
    f.h.init();
    f.h.status("riichi", { state: "확인 필요" });
    f.w.GM_openInTab = (url) => {
      const key = "stove_daily_v2:" + new URL(url).hash.split("=")[1];
      f.store.set(key, {
        ...f.store.get(key),
        result: { state: "확인 필요", detail: "미션 목록 로딩 실패" },
      });
      return { closed: false, close() {} };
    };
    await f.h.executeTask({ id: "missions", name: "미션 묶음" }, false, "100");
    assert(f.h.failedTasks().some((t) => t.id === "missions"));
    const task = {
      id: "click:new",
      name: "현재 미션",
      mission: true,
      dynamic: true,
    };
    f.w.GM_openInTab = (url) => {
      const key = "stove_daily_v2:" + new URL(url).hash.split("=")[1];
      f.store.set(key, {
        ...f.store.get(key),
        catalog: [task],
        items: { [task.id]: { state: "완료됨" } },
        result: { state: "처리 종료" },
      });
      return { closed: false, close() {} };
    };
    await f.h.retryTask("missions");
    assert.deepEqual(
      Array.from(f.h.failedTasks(), (t) => t.id),
      ["riichi"],
    );
    const grid = f.doc.querySelector("#stove-daily-click-grid");
    assert.equal(grid.children.length, 1);
    assert(grid.textContent.includes("현재 미션"));
    f.close();
  });
  await test("앱 안내 링크를 분리된 a.click으로 열어도 방문 후 탭 닫기", async () => {
    const f = fixture(missionHTML(["앱 미니게임 플레이하기"], "미션하기"));
    f.h.init();
    f.w.unsafeWindow = f.w;
    const originalOpen = f.w.open;
    const originalClick = f.w.HTMLAnchorElement.prototype.click;
    const opened = [];
    let closed = 0;
    f.w.GM_openInTab = (url) => {
      opened.push(url);
      return {
        close() {
          closed++;
        },
      };
    };
    const b = f.h.missionButton("앱 미니게임 플레이하기");
    b.onclick = () => {
      const a = f.doc.createElement("a");
      a.href = "https://store.onstove.com/ko/stoveApp";
      a.target = "_blank";
      a.click();
    };
    assert.equal(
      (
        await f.h.runMission(
          { name: "앱 미니게임 플레이하기" },
          { bundle: true },
        )
      ).state,
      "갱신 대기",
    );
    assert.deepEqual(opened, ["https://store.onstove.com/ko/stoveApp"]);
    assert.equal(closed, 1);
    assert.equal(f.w.open, originalOpen);
    assert.equal(f.w.HTMLAnchorElement.prototype.click, originalClick);
    f.close();
  });
  await test("빈 창 생성 후 주소를 바꾸는 미션도 원래 창 핸들을 닫음", async () => {
    const f = fixture(missionHTML(["앱 미니게임 플레이하기"], "미션하기"));
    f.h.init();
    f.w.unsafeWindow = f.w;
    let closed = 0;
    const handle = {
      location: { href: "about:blank" },
      close() {
        closed++;
      },
    };
    const original = () => handle;
    f.w.open = original;
    f.w.GM_openInTab = () => {
      throw Error("빈 창은 관리 탭 URL로 변환하면 안 됨");
    };
    f.h.missionButton("앱 미니게임 플레이하기").onclick = () => {
      const opened = f.w.open("", "_blank");
      opened.location.href = "https://store.onstove.com/ko/stoveApp";
    };
    assert.equal(
      (
        await f.h.runMission(
          { name: "앱 미니게임 플레이하기" },
          { bundle: true },
        )
      ).state,
      "갱신 대기",
    );
    assert.equal(handle.location.href, "https://store.onstove.com/ko/stoveApp");
    assert.equal(closed, 1);
    assert.equal(f.w.open, original);
    f.close();
  });
  await test("관리 탭 열기 실패 시 전경 창을 열지 않음", () => {
    const f = fixture();
    f.w.unsafeWindow = f.w;
    let closed = 0;
    f.w.open = () => ({
      close() {
        closed++;
      },
    });
    f.w.GM_openInTab = () => {
      throw Error("관리 탭 열기 실패");
    };
    const tracker = f.h.trackVisitTabs();
    f.w.open("https://store.onstove.com/ko/stoveApp", "_blank");
    assert.ok(tracker.error);
    tracker.dispose();
    assert.equal(closed, 0);
    f.close();
  });
  await test("현재·부모 탭은 닫기 대상에서 제외 / 기본 target 새창 링크 추적", () => {
    const f = fixture(
      '<base target="_blank"><a href="https://store.onstove.com/ko/stoveApp">앱 안내</a>',
    );
    f.w.unsafeWindow = f.w;
    let protectedClosed = 0,
      helperClosed = 0;
    f.w.open = () => ({
      close() {
        protectedClosed++;
      },
    });
    f.w.GM_openInTab = () => ({
      close() {
        helperClosed++;
      },
    });
    const tracker = f.h.trackVisitTabs();
    for (const target of ["_self", "_parent", "_top"])
      f.w.open("https://example.com/", target);
    const anchor = f.doc.querySelector("a");
    const event = new f.w.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    anchor.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    tracker.dispose();
    assert.equal(protectedClosed, 0);
    assert.equal(helperClosed, 1);
    f.close();
  });
  await test("늦게 열린 탭도 미션 묶음이 끝나면 정리 / 처리 오류에도 후킹 복원", async () => {
    const f = fixture(missionHTML(["첫 미션", "둘째 미션"], "미션하기"), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const job = { owner: "owner", date: f.h.today(), task: "missions" };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    f.w.unsafeWindow = f.w;
    const original = f.w.open;
    const originalClick = f.w.HTMLAnchorElement.prototype.click;
    let closed = 0;
    f.w.GM_openInTab = () => ({
      close() {
        closed++;
      },
    });
    f.h.missionButton("첫 미션").onclick = () =>
      f.w.open("https://store.onstove.com/ko/", "_blank");
    await assert.rejects(
      f.h.runMissionBatch(job, async (task, context) => {
        if (task.name === "첫 미션") return await f.h.runMission(task, context);
        // 이전 방문 처리 이후에도 지연된 이동을 추적한다.
        f.w.open("https://store.onstove.com/ko/stoveApp", "_blank");
        throw Error("다음 미션 처리 오류");
      }),
      /다음 미션 처리 오류/,
    );
    assert.equal(closed, 2);
    assert.equal(f.w.open, original);
    assert.equal(f.w.HTMLAnchorElement.prototype.click, originalClick);
    f.close();
  });
  await test("탭 닫기 실패는 완료로 숨기지 않고 오류로 반환", () => {
    const f = fixture();
    f.w.unsafeWindow = f.w;
    const original = f.w.open;
    f.w.GM_openInTab = () => ({
      close() {
        throw Error("닫기 실패");
      },
    });
    const tracker = f.h.trackVisitTabs();
    f.w.open("https://store.onstove.com/ko/stoveApp", "_blank");
    assert.throws(() => tracker.dispose(), /미션 방문 탭을 닫지 못했습니다/);
    assert.equal(f.w.open, original);
    f.close();
  });
  await test("경품 페이지 전체 이동 후 작업 복원 / 방문 미션 3개 수령 / 재방문 금지", async () => {
    const f = fixture(octoberMissions("미션하기"), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    f.w.name = "original-worker-name";
    const catalog = f.h.discoverClickMissions();
    const job = {
      owner: "owner",
      date: f.h.today(),
      task: "missions",
      host: "reward.onstove.com",
      path: "/ko",
      catalog,
      items: Object.fromEntries(
        catalog.map((t) => [
          t.id,
          { state: t.name === "스토브 앱 로그인하기" ? "완료됨" : "갱신 대기" },
        ]),
      ),
      visitedItems: Object.fromEntries(
        catalog.slice(0, 4).map((t) => [t.id, true]),
      ),
    };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    f.h.checkpointMissionVisit(catalog.at(-1));
    const checkpoint = f.store.get("stove_daily_v2:batch");
    assert.equal(checkpoint.pendingVisit, catalog.at(-1).id);
    assert.equal(checkpoint.visitedItems[catalog.at(-1).id], true);
    const session = {
      "stove_daily_v2:worker-resume": f.w.sessionStorage.getItem(
        "stove_daily_v2:worker-resume",
      ),
    };
    const diverted = fixture(
      "<h1>행운 득템! 경품 이벤트</h1><button>응모하기</button>",
      {
        url: "https://reward.onstove.com/ko/event#apply",
        store: f.store,
        session,
        windowName: f.w.name,
      },
    );
    assert.equal(diverted.h.restoreWorkerToken(), "batch");
    const routes = [];
    assert.equal(
      diverted.h.returnToMissionPage(checkpoint, (url) => routes.push(url)),
      true,
    );
    assert.deepEqual(routes, [
      "https://reward.onstove.com/ko#stoveDaily=batch",
    ]);
    const resumed = fixture(octoberMissions("미션하기"), {
      url: routes[0],
      store: f.store,
      session,
      windowName: f.w.name,
    });
    let received = 0;
    for (const task of catalog) {
      const button = resumed.h.missionButton(task.name);
      if (catalog.slice(0, 3).some((t) => t.id === task.id))
        button.textContent = "받기";
      button.onclick = () => {
        assert.equal(button.textContent, "받기");
        received++;
        button.textContent = "받기 완료";
      };
    }
    let reloads = 0;
    await resumed.h.runMissionBatch(
      f.store.get("stove_daily_v2:batch"),
      undefined,
      () => reloads++,
    );
    const finished = f.store.get("stove_daily_v2:batch");
    assert.equal(received, 3);
    assert.equal(reloads, 0);
    assert.equal(
      Object.values(finished.items).filter((x) => x.state === "완료됨").length,
      4,
    );
    assert.equal(finished.items[catalog[3].id].state, "조건 미충족");
    assert.equal(finished.items[catalog[5].id].state, "조건 미충족");
    resumed.h.clearWorkerResume();
    assert.equal(resumed.w.name, "original-worker-name");
    assert.equal(
      resumed.w.sessionStorage.getItem("stove_daily_v2:worker-resume"),
      null,
    );
    resumed.close();
    diverted.close();
    f.close();
  });
  await test("현재 작업 탭의 주소만 바뀌어도 원래 미션 주소로 복귀 / 원래 주소는 유지", () => {
    const f = fixture("", {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const job = {
      owner: "owner",
      date: f.h.today(),
      task: "missions",
      host: "reward.onstove.com",
      path: "/ko",
      pendingVisit: "click:prize",
    };
    f.store.set("stove_daily_v2:batch", job);
    const routes = [];
    assert.equal(
      f.h.returnToMissionPage(job, (url) => routes.push(url)),
      false,
    );
    f.navigate("https://reward.onstove.com/ko/event#apply");
    assert.equal(
      f.h.returnToMissionPage(job, (url) => routes.push(url)),
      true,
    );
    assert.deepEqual(routes, [
      "https://reward.onstove.com/ko#stoveDaily=batch",
    ]);
    f.close();
  });
  await test("다른 탭에 복사된 세션은 작업을 복원하지 않음", () => {
    const time = Date.UTC(2026, 8, 5, 10);
    const store = new Map([
      [
        "stove_daily_v2:batch",
        {
          owner: "owner",
          date: "20260905",
          task: "missions",
          host: "reward.onstove.com",
          path: "/ko",
          pendingVisit: "click:prize",
        },
      ],
      ["stove_daily_v2:lock", { id: "owner", time }],
    ]);
    const session = {
      "stove_daily_v2:worker-resume": JSON.stringify({
        token: "batch",
        name: "stove_daily_v2:worker:batch",
        previousName: "",
        time,
      }),
    };
    const f = fixture("", {
      url: "https://reward.onstove.com/ko/event#apply",
      store,
      session,
      time,
    });
    assert.equal(f.h.restoreWorkerToken(), null);
    f.h.init();
    assert(f.doc.querySelector("#stove-daily-extension"));
    assert.equal(
      store.get("stove_daily_v2:batch").navigationRestores,
      undefined,
    );
    f.close();
  });
  await test("중단·만료·완료된 작업은 페이지 이동 후 자동 재개하지 않음", () => {
    const time = Date.UTC(2026, 8, 5, 10);
    for (const reason of [
      "cancelled",
      "result",
      "missing",
      "lock",
      "age",
      "date",
    ]) {
      const job = {
        owner: "owner",
        date: "20260905",
        task: "missions",
        host: "reward.onstove.com",
        path: "/ko",
        pendingVisit: "click:prize",
      };
      if (reason === "cancelled") job.cancelled = true;
      if (reason === "result") job.result = { state: "처리 종료" };
      if (reason === "date") job.date = "20260904";
      const store = new Map([
        ["stove_daily_v2:batch", job],
        [
          "stove_daily_v2:lock",
          { id: "owner", time: reason === "lock" ? time - 16000 : time },
        ],
      ]);
      if (reason === "missing") store.delete("stove_daily_v2:batch");
      const name = "stove_daily_v2:worker:batch";
      const session = {
        "stove_daily_v2:worker-resume": JSON.stringify({
          token: "batch",
          name,
          previousName: "original",
          time: reason === "age" ? time - 120001 : time,
        }),
      };
      const f = fixture("", {
        url: "https://reward.onstove.com/ko/event#apply",
        store,
        session,
        windowName: name,
        time,
      });
      assert.equal(f.h.restoreWorkerToken(), null, reason);
      assert.equal(f.w.name, "original", reason);
      assert.equal(
        f.w.sessionStorage.getItem("stove_daily_v2:worker-resume"),
        null,
        reason,
      );
      f.close();
    }
  });
  await test("돌아오는 주소가 계속 바뀌면 무한 복귀 대신 오류로 중단", () => {
    const f = fixture("", {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    let job = {
      task: "missions",
      host: "reward.onstove.com",
      path: "/ko",
      pendingVisit: "prize",
    };
    f.store.set("stove_daily_v2:batch", job);
    f.navigate("https://reward.onstove.com/ko/event#apply");
    let navigations = 0;
    for (let i = 0; i < 2; i++) {
      f.h.returnToMissionPage(job, () => navigations++);
      job = f.store.get("stove_daily_v2:batch");
    }
    assert.throws(
      () => f.h.returnToMissionPage(job, () => navigations++),
      /미션 목록으로 돌아오지 못했습니다/,
    );
    assert.equal(navigations, 2);
    f.close();
  });
  await test("페이지 복귀가 필요하면 묶음 처리를 멈추고 이동 전 저장한 상태 유지", async () => {
    const f = fixture(octoberMissions("미션하기"), {
      url: "https://reward.onstove.com/ko#stoveDaily=batch",
    });
    const job = {
      owner: "owner",
      date: f.h.today(),
      task: "missions",
      host: "reward.onstove.com",
      path: "/ko",
    };
    f.store.set("stove_daily_v2:batch", job);
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    let calls = 0;
    assert.equal(
      await f.h.runMissionBatch(job, async (task) => {
        calls++;
        f.h.checkpointMissionVisit(task);
        return null;
      }),
      null,
    );
    assert.equal(calls, 1);
    const saved = f.store.get("stove_daily_v2:batch");
    assert.equal(saved.items[saved.pendingVisit].state, "갱신 대기");
    assert.equal(saved.visitedItems[saved.pendingVisit], true);
    assert.equal(saved.result, undefined);
    f.close();
  });
  for (const [name, game, delay] of [
    ["용사단 키우기 방문하기", "105914", 2500],
    ["수박 만들기 2048 방문하기", "105883", 7000],
  ])
    await test(`${name}: 게임 로드 전 닫기 금지 / 받기 전환 후 수령`, async () => {
      const f = fixture(missionHTML([name], "미션하기"));
      f.h.init();
      f.w.unsafeWindow = f.w;
      f.w.open = () => null;
      const started = f.w.Date.now();
      const timer = f.w.setTimeout;
      const b = f.h.missionButton(name);
      let opened = false,
        closed = false,
        claims = 0;
      f.w.GM_openInTab = (url, options) => {
        assert.equal(
          url,
          `https://store.onstove.com/ko/taps/${game}?entry=flakeshop_mission`,
        );
        assert.equal(options.active, false);
        opened = true;
        return {
          close() {
            assert.equal(b.textContent, "받기");
            assert(f.w.Date.now() - started >= delay);
            closed = true;
          },
        };
      };
      f.w.setTimeout = (fn, ms) =>
        timer(() => {
          if (
            opened &&
            !closed &&
            f.w.Date.now() - started >= delay &&
            b.textContent === "미션하기"
          )
            b.textContent = "받기";
          fn();
        }, ms);
      b.onclick = () => {
        if (b.textContent === "미션하기")
          f.w.open(
            `https://store.onstove.com/ko/taps/${game}?entry=flakeshop_mission`,
            "_blank",
          );
        else {
          assert(closed);
          claims++;
          b.textContent = "받기 완료";
        }
      };
      const value = await f.h.runMission(f.h.discoverClickMissions()[0], {
        bundle: true,
      });
      assert.equal(value.state, "완료됨");
      assert.equal(claims, 1);
      assert.equal(closed, true);
      assert(f.w.Date.now() - started < delay + 500);
      f.close();
    });
  await test("탭스 게임이 즉시 받기로 바뀌면 10초를 채우지 않고 종료", async () => {
    const name = "새 탭스 게임 방문하기";
    const f = fixture(missionHTML([name], "미션하기"));
    f.h.init();
    f.w.unsafeWindow = f.w;
    f.w.open = () => null;
    let closed = 0;
    f.w.GM_openInTab = () => ({
      close() {
        closed++;
      },
    });
    const b = f.h.missionButton(name);
    b.onclick = () => {
      if (b.textContent === "미션하기") {
        f.w.open(
          "https://store.onstove.com/ko/taps/999999?entry=flakeshop_mission",
          "_blank",
        );
        b.textContent = "받기";
      } else b.textContent = "받기 완료";
    };
    const started = f.w.Date.now();
    assert.equal(
      (await f.h.runMission(f.h.discoverClickMissions()[0], { bundle: true }))
        .state,
      "완료됨",
    );
    assert.equal(closed, 1);
    assert(f.w.Date.now() - started < 500);
    f.close();
  });
  await test("방문 반영 미확인은 조건 미충족 대신 개별·일괄 재시도 가능", async () => {
    const name = "용사단 키우기 방문하기";
    const f = fixture(missionHTML([name], "미션하기"));
    f.h.init();
    const task = f.h.discoverClickMissions()[0];
    f.h.syncMissionCatalog([task]);
    f.h.missionButton(name).onclick = () => {
      throw Error("상태 재확인 중 방문 반복 금지");
    };
    const value = await f.h.runMission(task, {
      visited: true,
      catalogReady: true,
    });
    assert.equal(value.state, "확인 필요");
    f.h.status(task.id, value);
    assert.equal(f.h.failedTasks()[0].id, task.id);
    assert.equal(
      f.doc.querySelector("#stove-daily-click-grid button").textContent,
      "재시도",
    );
    assert(
      [...f.doc.querySelectorAll("button")].some(
        (b) => b.textContent === "실패 항목 다시 받기",
      ),
    );
    f.close();
  });
  await test("새로고침 후 늦게 반영된 방문 보상도 추가 방문 없이 수령", async () => {
    const name = "수박 만들기 2048 방문하기";
    const f = fixture(missionHTML([name], "미션하기"));
    const task = f.h.discoverClickMissions()[0];
    const b = f.h.missionButton(name),
      started = f.w.Date.now(),
      timer = f.w.setTimeout;
    f.w.setTimeout = (fn, ms) =>
      timer(() => {
        if (f.w.Date.now() - started >= 1500 && b.textContent === "미션하기")
          b.textContent = "받기";
        fn();
      }, ms);
    let claimed = 0;
    b.onclick = () => {
      assert.equal(b.textContent, "받기");
      claimed++;
      b.textContent = "받기 완료";
    };
    assert.equal(
      (await f.h.runMission(task, { visited: true, catalogReady: true })).state,
      "완료됨",
    );
    assert.equal(claimed, 1);
    f.close();
  });
  await test("일반 방문 링크는 기존 짧은 대기와 배경 탭 유지", async () => {
    const name = "스토브 메인 방문하기";
    const f = fixture(missionHTML([name], "미션하기"));
    f.h.init();
    f.w.unsafeWindow = f.w;
    let closed = 0;
    f.w.GM_openInTab = (url, options) => {
      assert.equal(options.active, false);
      return {
        close() {
          closed++;
        },
      };
    };
    f.h.missionButton(name).onclick = () =>
      f.w.open("https://store.onstove.com/ko/", "_blank");
    const started = f.w.Date.now();
    assert.equal(
      (await f.h.runMission(f.h.discoverClickMissions()[0], { bundle: true }))
        .state,
      "갱신 대기",
    );
    assert.equal(closed, 1);
    assert(f.w.Date.now() - started < 1000);
    f.close();
  });
  await test("탭스 방문 대기는 시간 제한 뒤 닫고 결과를 추측하지 않음", async () => {
    const name = "새 게임 방문하기";
    const f = fixture(missionHTML([name], "미션하기"));
    f.h.init();
    f.w.unsafeWindow = f.w;
    f.w.open = () => null;
    let closed = 0;
    f.w.GM_openInTab = () => ({
      close() {
        closed++;
      },
    });
    f.h.missionButton(name).onclick = () =>
      f.w.open(
        "https://store.onstove.com/ko/taps/999999?entry=flakeshop_mission",
        "_blank",
      );
    const started = f.w.Date.now();
    assert.equal(
      (await f.h.runMission(f.h.discoverClickMissions()[0], { bundle: true }))
        .state,
      "갱신 대기",
    );
    assert.equal(closed, 1);
    assert(f.w.Date.now() - started >= 10000);
    assert(f.w.Date.now() - started < 10500);
    f.close();
  });
  await test("탭스 방문은 백그라운드 탭 사용 / 수령 전에 해당 창 정리", async () => {
    const name = "용사단 키우기 방문하기";
    const f = fixture(missionHTML([name], "미션하기"));
    f.h.init();
    f.w.unsafeWindow = f.w;
    let closed = 0,
      opens = 0;
    const managedTab = {
      closed: false,
      close() {
        closed++;
      },
    };
    const original = () => { throw Error("전경 창 금지"); };
    f.w.open = original;
    f.w.GM_openInTab = (url, options) => {
      opens++;
      assert.equal(
        url,
        "https://store.onstove.com/ko/taps/105914?entry=flakeshop_mission",
      );
      assert.equal(options.active, false);
      return managedTab;
    };
    const b = f.h.missionButton(name);
    b.onclick = () => {
      if (b.textContent === "미션하기") {
        const opened = f.w.open(
          "https://store.onstove.com/ko/taps/105914?entry=flakeshop_mission",
          "_blank",
        );
        assert.equal(opened, managedTab);
        b.textContent = "받기";
      } else {
        assert.equal(closed, 1);
        b.textContent = "받기 완료";
      }
    };
    assert.equal(
      (await f.h.runMission(f.h.discoverClickMissions()[0], { bundle: true }))
        .state,
      "완료됨",
    );
    assert.equal(opens, 1);
    assert.equal(closed, 1);
    assert.equal(f.w.open, original);
    f.close();
  });
  function gameVisitFixture(
    html = '<div class="stds-dialog-panel" role="dialog"><p>약관 동의가 필요해요.<br>절차를 마치면 바로 이용할 수 있어요.</p><button id="cancel">닫기</button><button id="agree">동의하기</button></div><button id="continue">계속하기</button>',
  ) {
    const f = fixture(html, {
      url: "https://store.onstove.com/ko/taps/105883?entry=flakeshop_mission#stoveVisit=helper",
    });
    const key = "stove_daily_v2:visit:helper";
    const request = {
      parent: "parent",
      owner: "owner",
      url: "https://store.onstove.com/ko/taps/105883",
      expires: f.w.Date.now() + 20000,
      phase: "opening",
    };
    f.store.set(key, request);
    f.store.set("stove_daily_v2:parent", {
      task: "missions",
      owner: "owner",
      date: f.h.today(),
    });
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    return { ...f, key, request };
  }
  await test("게임 방문 안내에서 닫기만 한 번 / 동의·계속하기는 누르지 않음", async () => {
    const f = gameVisitFixture();
    let dismissed = 0,
      closed = 0;
    f.doc.querySelector("#agree").onclick = () => {
      throw Error("약관 동의 금지");
    };
    f.doc.querySelector("#continue").onclick = () => {
      throw Error("게임 시작 금지");
    };
    f.doc.querySelector("#cancel").onclick = () => dismissed++;
    const timer = f.w.setTimeout;
    f.w.setTimeout = (fn, ms) =>
      timer(() => {
        assert.equal(f.store.get(f.key).phase, "dismissed");
        f.store.delete(f.key);
        fn();
      }, ms);
    await f.h.runGameVisit(() => closed++);
    assert.equal(dismissed, 1);
    assert.equal(closed, 1);
    assert.equal(f.store.has(f.key), false);
    f.close();
  });
  await test("게임 안내가 늦게 나타나도 감지 / 취소 후 창을 자동 정리", async () => {
    const f = gameVisitFixture("<button>닫기</button>");
    const start = f.w.Date.now(),
      timer = f.w.setTimeout;
    let clicks = 0,
      closed = 0;
    f.doc.querySelector("button").onclick = () => {
      throw Error("관련 없는 닫기 클릭 금지");
    };
    f.w.setTimeout = (fn, ms) =>
      timer(() => {
        if (
          !f.doc.querySelector('[role="dialog"]') &&
          f.w.Date.now() - start >= 600
        ) {
          const panel = f.doc.createElement("div");
          panel.setAttribute("role", "dialog");
          panel.innerHTML =
            "<p>약관 동의가 필요해요.</p><button>닫기</button><button>동의하기</button>";
          panel.querySelector("button").onclick = () => clicks++;
          f.doc.body.append(panel);
        }
        if (clicks)
          f.store.set("stove_daily_v2:parent", {
            ...f.store.get("stove_daily_v2:parent"),
            cancelled: true,
          });
        fn();
      }, ms);
    await f.h.runGameVisit(() => closed++);
    assert.equal(clicks, 1);
    assert.equal(closed, 1);
    assert(f.w.Date.now() - start < 1200);
    f.close();
  });
  await test("일반 사용자가 연 게임 창에는 안내 자동 클릭·닫기·패널 없음", async () => {
    const f = gameVisitFixture();
    f.navigate(
      "https://store.onstove.com/ko/taps/105883?entry=flakeshop_mission",
    );
    f.doc.querySelector("#cancel").onclick = () => {
      throw Error("수동 게임 창 개입 금지");
    };
    let closed = 0;
    await f.h.runGameVisit(() => closed++);
    f.h.init();
    assert.equal(closed, 0);
    assert.equal(f.doc.querySelector("#stove-daily-extension"), null);
    f.close();
  });
  await test("게임 방문 요청의 경로가 다르면 안내와 창에 개입하지 않음", async () => {
    const f = gameVisitFixture();
    f.navigate("https://store.onstove.com/ko/taps/OTHER#stoveVisit=helper");
    let closed = 0;
    f.doc.querySelector("#cancel").onclick = () => {
      throw Error("다른 게임 클릭 금지");
    };
    await f.h.runGameVisit(() => closed++);
    assert.equal(closed, 0);
    f.close();
  });
  for (const reason of ["cancelled", "expired", "lock", "result", "missing"])
    await test(`종료된 방문 요청 ${reason}: 안내를 누르지 않고 방문 창 정리`, async () => {
      const f = gameVisitFixture();
      const parent = f.store.get("stove_daily_v2:parent");
      if (reason === "cancelled") parent.cancelled = true;
      if (reason === "result") parent.result = { state: "처리 종료" };
      f.store.set("stove_daily_v2:parent", parent);
      if (reason === "missing") f.store.delete("stove_daily_v2:parent");
      if (reason === "expired")
        f.store.set(f.key, { ...f.request, expires: f.w.Date.now() - 1 });
      if (reason === "lock")
        f.store.set("stove_daily_v2:lock", {
          id: "other",
          time: f.w.Date.now(),
        });
      f.doc.querySelector("#cancel").onclick = () => {
        throw Error("만료된 작업에서 클릭 금지");
      };
      let closed = 0;
      await f.h.runGameVisit(() => closed++);
      assert.equal(closed, 1);
      assert(!f.store.has(f.key));
      f.close();
    });
  await test("방문 안내가 없거나 닫기 실행 오류가 나도 시간 제한과 창 정리 보장", async () => {
    const f = gameVisitFixture("<button>계속하기</button>");
    f.store.set(f.key, { ...f.request, reloaded: true });
    let closed = 0;
    const started = f.w.Date.now();
    await f.h.runGameVisit(() => closed++);
    assert.equal(closed, 1);
    assert(f.w.Date.now() - started <= 20150);
    f.close();
    const errorCase = gameVisitFixture();
    errorCase.doc.querySelector("#cancel").click = () => {
      throw Error("닫기 처리 오류");
    };
    await assert.rejects(
      errorCase.h.runGameVisit(() => closed++),
      /닫기 처리 오류/,
    );
    assert.equal(closed, 2);
    assert(!errorCase.store.has(errorCase.key));
    errorCase.close();
  });
  await test("방문 게임에 실행 표식을 넣고 닫기 확인 시 10초 대기 대신 바로 수령", async () => {
    const name = "용사단 키우기 방문하기";
    const f = fixture(missionHTML([name], "미션하기"), {
      url: "https://reward.onstove.com/ko#stoveDaily=parent",
    });
    f.store.set("stove_daily_v2:parent", {
      task: "missions",
      owner: "owner",
      date: f.h.today(),
    });
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    f.w.unsafeWindow = f.w;
    f.w.open = () => null;
    let helper,
      closed = 0,
      claimed = 0;
    const b = f.h.missionButton(name),
      timer = f.w.setTimeout,
      started = f.w.Date.now();
    f.w.GM_openInTab = (url) => {
      const u = new URL(url),
        id = new URLSearchParams(u.hash.slice(1)).get("stoveVisit");
      assert(id);
      assert.equal(u.searchParams.get("entry"), "flakeshop_mission");
      helper = "stove_daily_v2:visit:" + id;
      assert(f.store.get("stove_daily_v2:parent").visitKeys.includes(helper));
      return {
        close() {
          closed++;
          assert(!f.store.has(helper));
        },
      };
    };
    f.w.setTimeout = (fn, ms) =>
      timer(() => {
        if (helper && f.store.has(helper))
          f.store.set(helper, { ...f.store.get(helper), phase: "dismissed" });
        if (f.w.Date.now() - started >= 700 && b.textContent === "미션하기")
          b.textContent = "받기";
        fn();
      }, ms);
    b.onclick = () => {
      if (b.textContent === "미션하기")
        f.w.open(
          "https://store.onstove.com/ko/taps/105914?entry=flakeshop_mission",
          "_blank",
        );
      else {
        claimed++;
        b.textContent = "받기 완료";
      }
    };
    // 사이트 상태가 안내 닫기 직후 반영되는 흐름을 재현한다.
    const value = await f.h.runMission(f.h.discoverClickMissions()[0], {
      bundle: true,
    });
    assert.equal(value.state, "완료됨");
    assert.equal(closed, 1);
    assert.equal(claimed, 1);
    assert(f.w.Date.now() - started < 2500);
    f.close();
  });
  for (const outcome of ["error", "timeout", "stop"])
    await test(`작업 ${outcome} 뒤 실패 탭·방문 요청도 남기지 않음`, async () => {
      const f = fixture();
      f.h.init();
      let closed = 0,
        helper;
      f.w.GM_openInTab = (url) => {
        const key = "stove_daily_v2:" + new URL(url).hash.split("=")[1],
          job = f.store.get(key);
        helper = key + ":helper";
        f.store.set(helper, { phase: "opening" });
        f.store.set(key, {
          ...job,
          visitKeys: [helper],
          ...(outcome === "error"
            ? { result: { state: "확인 필요", detail: "실패" } }
            : {}),
        });
        if (outcome === "stop") f.h.stop();
        return {
          closed: false,
          close() {
            closed++;
          },
        };
      };
      if (outcome === "stop")
        await assert.rejects(
          f.h.executeTask({ id: "missions", name: "미션 묶음" }, false, "none"),
          /중단됨/,
        );
      else
        await f.h.executeTask(
          { id: "missions", name: "미션 묶음" },
          false,
          "none",
        );
      assert.equal(closed, 1);
      assert(!f.store.has(helper));
      f.close();
    });
  await test("게임 탭의 초기 저장소 전달이 늦어도 요청을 기다려 안내 닫기", async () => {
    const f = gameVisitFixture();
    f.store.delete(f.key);
    let clicked = 0,
      closed = 0;
    const timer = f.w.setTimeout,
      started = f.w.Date.now();
    f.doc.querySelector("#cancel").onclick = () => clicked++;
    f.w.setTimeout = (fn, ms) =>
      timer(() => {
        if (!clicked && f.w.Date.now() - started >= 500 && !f.store.has(f.key))
          f.store.set(f.key, f.request);
        if (clicked) f.store.delete(f.key);
        fn();
      }, ms);
    await f.h.runGameVisit(() => closed++);
    assert.equal(clicked, 1);
    assert.equal(closed, 1);
    assert(f.w.Date.now() - started >= 500);
    f.close();
  });
  await test("새 게임 창이 보조 코드를 시작했음을 부모에 먼저 알림", async () => {
    const f = gameVisitFixture("<button>계속하기</button>");
    let closed = 0;
    const timer = f.w.setTimeout;
    f.w.setTimeout = (fn, ms) =>
      timer(() => {
        assert.equal(f.store.get(f.key).phase, "ready");
        f.store.delete(f.key);
        fn();
      }, ms);
    await f.h.runGameVisit(() => closed++);
    assert.equal(closed, 1);
    f.close();
  });
  await test("첫 게임 로딩에서 안내를 놓치면 한 번 갱신 / 갱신 중 요청·창 유지", async () => {
    const f = gameVisitFixture("<button>계속하기</button>");
    let closed = 0,
      reloaded = 0;
    await f.h.runGameVisit(
      () => closed++,
      () => reloaded++,
    );
    assert.equal(reloaded, 1);
    assert.equal(closed, 0);
    assert.equal(f.store.get(f.key).reloaded, true);
    const refreshed = fixture(
      '<div role="dialog"><p>약관 동의가 필요해요.</p><button>닫기</button></div>',
      { url: f.w.location.href, store: f.store, time: f.w.Date.now() },
    );
    let clicked = 0;
    const timer = refreshed.w.setTimeout;
    refreshed.doc.querySelector("button").onclick = () => clicked++;
    refreshed.w.setTimeout = (fn, ms) =>
      timer(() => {
        if (clicked) refreshed.store.delete(f.key);
        fn();
      }, ms);
    await refreshed.h.runGameVisit(
      () => closed++,
      () => reloaded++,
    );
    assert.equal(clicked, 1);
    assert.equal(closed, 1);
    assert.equal(reloaded, 1);
    refreshed.close();
    f.close();
  });
  await test("게임 안내가 계속 없어도 갱신은 한 번만 / 무한 새창 방지", async () => {
    const f = gameVisitFixture("<button>계속하기</button>");
    f.store.set(f.key, { ...f.request, reloaded: true });
    let closed = 0,
      reloaded = 0;
    await f.h.runGameVisit(
      () => closed++,
      () => reloaded++,
    );
    assert.equal(reloaded, 0);
    assert.equal(closed, 1);
    f.close();
  });
  await test("게임 탭 보조 실행이 누락되면 8초 후 창을 정리하고 한 번 다시 열기", () => {
    const f = fixture("", {
      url: "https://reward.onstove.com/ko#stoveDaily=parent",
    });
    f.store.set("stove_daily_v2:parent", {
      task: "missions",
      owner: "owner",
      date: f.h.today(),
    });
    f.w.unsafeWindow = f.w;
    f.w.open = () => null;
    const opened = [];
    let closed = 0;
    f.w.GM_openInTab = (url) => {
      opened.push(url);
      return {
        close() {
          closed++;
        },
      };
    };
    const tracker = f.h.trackVisitTabs();
    f.w.open(
      "https://store.onstove.com/ko/taps/105883?entry=flakeshop_mission",
      "_blank",
    );
    const key = f.store.get("stove_daily_v2:parent").visitKeys[0];
    const ActualDate = f.w.Date;
    f.w.Date = class extends ActualDate {
      static now() {
        return ActualDate.now() + 8100;
      }
    };
    tracker.refreshUnstarted();
    tracker.refreshUnstarted();
    assert.equal(opened.length, 2);
    assert.equal(opened[0], opened[1]);
    assert.equal(closed, 1);
    assert.equal(f.store.get(key).reloaded, true);
    tracker.dispose();
    assert.equal(closed, 2);
    assert(!f.store.has(key));
    f.close();
  });
  await test("게임 보조 실행이 준비되면 부모에서 다시 열지 않음", () => {
    const f = fixture("", {
      url: "https://reward.onstove.com/ko#stoveDaily=parent",
    });
    f.store.set("stove_daily_v2:parent", {
      task: "missions",
      owner: "owner",
      date: f.h.today(),
    });
    f.w.unsafeWindow = f.w;
    f.w.open = () => null;
    let opened = 0;
    f.w.GM_openInTab = () => {
      opened++;
      return { close() {} };
    };
    const tracker = f.h.trackVisitTabs();
    f.w.open(
      "https://store.onstove.com/ko/taps/105883?entry=flakeshop_mission",
      "_blank",
    );
    const key = f.store.get("stove_daily_v2:parent").visitKeys[0];
    f.store.set(key, { ...f.store.get(key), phase: "ready" });
    const ActualDate = f.w.Date;
    f.w.Date = class extends ActualDate {
      static now() {
        return ActualDate.now() + 8100;
      }
    };
    tracker.refreshUnstarted();
    assert.equal(opened, 1);
    tracker.dispose();
    f.close();
  });
  for (const phase of ["opening", "ready"])
    await test(`보조 코드 ${phase} 상태 미진행은 구체적인 재시도 사유 표시`, async () => {
      const name = "수박 만들기 2048 방문하기";
      const f = fixture(missionHTML([name], "미션하기"), {
        url: "https://reward.onstove.com/ko#stoveDaily=parent",
      });
      f.store.set("stove_daily_v2:parent", {
        task: "missions",
        owner: "owner",
        date: f.h.today(),
      });
      f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
      const timer = f.w.setTimeout;
      f.w.setTimeout = (fn, ms) =>
        timer(() => {
          f.store.set("stove_daily_v2:lock", {
            id: "owner",
            time: f.w.Date.now(),
          });
          fn();
        }, ms);
      f.w.unsafeWindow = f.w;
      f.w.open = () => null;
      let opened = 0,
        closed = 0,
        key;
      f.w.GM_openInTab = (url) => {
        opened++;
        key = "stove_daily_v2:visit:" + new URL(url).hash.split("=")[1];
        if (phase === "ready") f.store.set(key, { ...f.store.get(key), phase });
        return {
          close() {
            closed++;
          },
        };
      };
      f.h.missionButton(name).onclick = () =>
        f.w.open(
          "https://store.onstove.com/ko/taps/105883?entry=flakeshop_mission",
          "_blank",
        );
      const value = await f.h.runMission(f.h.discoverClickMissions()[0], {
        bundle: true,
      });
      assert.equal(value.state, "확인 필요");
      assert(
        value.detail.includes(
          phase === "ready" ? "게임 창은 열렸지만" : "자동 처리가 시작되지",
        ),
      );
      assert.equal(opened, phase === "ready" ? 1 : 2);
      assert.equal(closed, opened);
      assert(!f.store.has(key));
      f.close();
    });
  for (const game of ["105914", "105883"])
    await test(`실제 미션 주소 /taps/${game}에서 /ko/taps/${game}로 이동해도 요청 인식`, async () => {
      const f = gameVisitFixture();
      f.navigate(
        `https://store.onstove.com/ko/taps/${game}?entry=flakeshop_mission#stoveVisit=helper`,
      );
      f.store.set(f.key, {
        ...f.request,
        url: `https://store.onstove.com/taps/${game}`,
      });
      let clicked = 0,
        closed = 0;
      const timer = f.w.setTimeout;
      f.doc.querySelector("#cancel").onclick = () => clicked++;
      f.w.setTimeout = (fn, ms) =>
        timer(() => {
          if (clicked) f.store.delete(f.key);
          fn();
        }, ms);
      await f.h.runGameVisit(() => closed++);
      assert.equal(clicked, 1);
      assert.equal(closed, 1);
      f.close();
    });
  await test("로케일 없는 게임 주소는 한국어 주소로 열고 같은 주소로 요청 저장", () => {
    const f = fixture("", {
      url: "https://reward.onstove.com/ko#stoveDaily=parent",
    });
    f.store.set("stove_daily_v2:parent", {
      task: "missions",
      owner: "owner",
      date: f.h.today(),
    });
    f.w.unsafeWindow = f.w;
    f.w.open = () => null;
    let opened;
    f.w.GM_openInTab = (url) => {
      opened = new URL(url);
      return { close() {} };
    };
    const tracker = f.h.trackVisitTabs();
    f.w.open(
      "https://store.onstove.com/taps/105883?entry=flakeshop_mission",
      "_blank",
    );
    assert.equal(opened.pathname, "/ko/taps/105883");
    assert.equal(opened.searchParams.get("entry"), "flakeshop_mission");
    const key =
      "stove_daily_v2:visit:" +
      new URLSearchParams(opened.hash.slice(1)).get("stoveVisit");
    assert.equal(
      f.store.get(key).url,
      "https://store.onstove.com/ko/taps/105883",
    );
    tracker.dispose();
    f.close();
  });
  await test("주소가 비슷해도 다른 게임·다른 호스트는 자동 닫기 금지", async () => {
    for (const url of [
      "https://store.onstove.com/taps/105914",
      "https://example.com/taps/105883",
    ]) {
      const f = gameVisitFixture();
      f.store.set(f.key, { ...f.request, url });
      let closed = 0;
      f.doc.querySelector("#cancel").onclick = () => {
        throw Error("잘못된 창 클릭 금지");
      };
      await f.h.runGameVisit(() => closed++);
      assert.equal(closed, 0);
      f.close();
    }
  });
  for (const game of ["105914", "105883"])
    await test(`팝업 차단 시 /taps/${game} 대체 탭의 실제 상태 반환 / 사이트 보상 처리 지속`, async () => {
      const name =
        game === "105914"
          ? "용사단 키우기 방문하기"
          : "수박 만들기 2048 방문하기";
      const f = fixture(missionHTML([name], "미션하기"), {
        url: "https://reward.onstove.com/ko#stoveDaily=parent",
      });
      f.store.set("stove_daily_v2:parent", {
        task: "missions",
        owner: "owner",
        date: f.h.today(),
      });
      f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
      f.w.unsafeWindow = f.w;
      f.w.open = () => null;
      const handle = {
        closed: false,
        close() {
          this.closed = true;
        },
      };
      let opened = 0,
        processed = 0;
      f.w.GM_openInTab = (url) => {
        opened++;
        assert.equal(new URL(url).pathname, `/ko/taps/${game}`);
        return handle;
      };
      const button = f.h.missionButton(name);
      button.onclick = () => {
        if (button.textContent === "미션하기") {
          // 실제 사이트의 팝업 헬퍼는 !popup || popup.closed 일 때 보상 처리를 중단한다.
          const popup = f.w.open(
            `https://store.onstove.com/taps/${game}?entry=flakeshop_mission`,
            `stove-h5-${game}`,
            "width=540,height=960",
          );
          if (!popup || popup.closed) return;
          processed++;
          button.textContent = "받기";
        } else button.textContent = "받기 완료";
      };
      assert.equal(
        (await f.h.runMission(f.h.discoverClickMissions()[0], { bundle: true }))
          .state,
        "완료됨",
      );
      assert.equal(opened, 1);
      assert.equal(processed, 1);
      assert.equal(handle.closed, true);
      f.close();
    });
  await test("대체 방문 창의 닫힘 상태는 실제 탭 상태를 그대로 따른다", () => {
    const f = fixture();
    f.w.unsafeWindow = f.w;
    f.w.open = () => null;
    const handle = {
      closed: false,
      close() {
        this.closed = true;
      },
    };
    f.w.GM_openInTab = () => handle;
    const tracker = f.h.trackVisitTabs();
    const popup = f.w.open(
      "https://store.onstove.com/taps/105883",
      "stove-h5-105883",
    );
    assert.equal(popup, handle);
    assert.equal(popup.closed, false);
    tracker.dispose();
    assert.equal(popup.closed, true);
    f.close();
  });
  function tapsFixture() {
    const f = fixture(missionHTML(["게임 방문하기"], "미션하기"), {
      url: "https://reward.onstove.com/ko#stoveDaily=parent",
    });
    f.store.set("stove_daily_v2:parent", {
      task: "missions",
      owner: "owner",
      date: f.h.today(),
      host: "reward.onstove.com",
      path: "/ko",
    });
    f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    f.w.unsafeWindow = f.w;
    return f;
  }
  for (const native of [true, false])
    await test(`빈 창 → 주소 지정 → 창 닫힘 후 받기 전환 (${native ? "새 창" : "관리 탭"})`, async () => {
      const f = tapsFixture(),
        task = f.h.discoverClickMissions()[0];
      const button = f.h.missionButton(task.name);
      let popup,
        helperKey,
        claims = 0;
      const opened = [];
      const handle = {
        closed: false,
        close() {
          assert(!f.store.has(helperKey));
          this.closed = true;
          button.textContent = "받기";
        },
      };
      const launch = (url) => {
        opened.push(url);
        const u = new URL(url);
        helperKey = "stove_daily_v2:visit:" + u.hash.split("=")[1];
        const request = f.store.get(helperKey);
        assert.equal(request.phase, "opening");
        f.store.set(helperKey, { ...request, phase: "dismissed" });
        return handle;
      };
      f.w.open = (url, target) => {
        assert.equal(target, "_blank");
        return native ? launch(url) : null;
      };
      f.w.GM_openInTab = launch;
      button.onclick = () => {
        if (button.textContent === "미션하기") {
          popup = f.w.open("", "stove-h5-105914", "width=540,height=960");
          if (!popup || popup.closed || popup.location.href !== "about:blank")
            return;
          popup.location.replace(
            "https://store.onstove.com/taps/105914?entry=flakeshop_mission&parent_origin=https%3A%2F%2Freward.onstove.com",
          );
        } else {
          claims++;
          button.textContent = "받기 완료";
        }
      };
      const started = f.w.Date.now();
      const summary = await f.h.runMissionBatch(
        f.store.get("stove_daily_v2:parent"),
      );
      assert.equal(summary.state, "처리 종료");
      assert.equal(opened.length, 1);
      const url = new URL(opened[0]);
      assert.equal(url.pathname, "/ko/taps/105914");
      assert.equal(url.searchParams.get("parent_origin"), f.w.location.origin);
      assert.equal(popup.closed, true);
      assert.equal(claims, 1);
      assert(f.w.Date.now() - started < 1000);
      f.close();
    });
  await test("다른 게임·외부 주소·미션 외 주소로 빈 창 전환 금지", () => {
    const f = tapsFixture();
    let opened = 0;
    f.w.open = f.w.GM_openInTab = () => {
      opened++;
    };
    const tabs = f.h.trackVisitTabs();
    for (const link of [
      "https://store.onstove.com/taps/105883?entry=flakeshop_mission",
      "https://example.com/taps/105914?entry=flakeshop_mission",
      "https://store.onstove.com/ko/taps/105914",
    ]) {
      const popup = f.w.open("", "stove-h5-105914");
      assert.throws(() => popup.location.replace(link), /불일치/);
      assert.equal(tabs.error.state, "확인 필요");
      tabs.closeOpened();
    }
    assert.equal(opened, 0);
    tabs.dispose();
    f.close();
  });
  await test("빈 창에서 실제 게임을 열지 못하면 즉시 실패 및 작업 표식 정리", () => {
    const f = tapsFixture();
    f.w.open = () => null;
    f.w.GM_openInTab = () => {
      throw Error("열기 실패");
    };
    const tabs = f.h.trackVisitTabs();
    const popup = f.w.open("", "stove-h5-105883");
    assert.throws(
      () =>
        popup.location.replace(
          "https://store.onstove.com/ko/taps/105883?entry=flakeshop_mission",
        ),
      /열기 실패/,
    );
    assert.equal(tabs.count, 0);
    assert.equal(tabs.error.state, "확인 필요");
    assert(![...f.store.keys()].some((k) => k.includes("visit:")));
    tabs.dispose();
    f.close();
  });
  await test("세 방문 미션의 재확인은 총 3초 이내 / 늦게 바뀐 받기는 수령", async () => {
    const names = [
      "돌돌디 방문하기",
      "용사단 키우기 방문하기",
      "수박 만들기 2048 방문하기",
    ];
    const f = fixture(missionHTML(names, "미션하기"));
    const began = f.w.Date.now(),
      timer = f.w.setTimeout;
    const late = f.h.missionButton(names[2]);
    f.w.setTimeout = (fn, ms) =>
      timer(() => {
        if (f.w.Date.now() - began >= 1900 && late.textContent === "미션하기")
          late.textContent = "받기";
        fn();
      }, ms);
    late.onclick = () => {
      late.textContent = "받기 완료";
    };
    const visitSession = {},
      states = [];
    for (const task of f.h.discoverClickMissions())
      states.push(
        (await f.h.runMission(task, { visited: true, visitSession })).state,
      );
    assert.deepEqual(states, ["확인 필요", "확인 필요", "완료됨"]);
    assert.equal(f.w.Date.now() - began, 3000);
    f.close();
  });
  await test("배경 탭에서 타이머 실행 전 버튼 변경만으로 수령 확인", async () => {
    const f = fixture(missionHTML(["게임 방문하기"]));
    const b = f.h.missionButton("게임 방문하기");
    const fallback = [];
    f.w.setTimeout = (fn) => {
      fallback.push(fn);
      return fallback.length;
    };
    b.onclick = () =>
      queueMicrotask(() => {
        b.textContent = "받기 완료";
      });
    const value = await Promise.race([
      f.h.claim(() => b),
      new Promise((resolve) => setImmediate(() => resolve(null))),
    ]);
    assert.equal(value?.state, "완료됨");
    assert(fallback.length);
    f.close();
  });
  const consentMarkup =
    '<div class="taps-dialog-panel" role="alertdialog" aria-modal="true"><h4>약관 동의</h4><p>한 번만 동의하면 계속 플레이할 수 있어요.</p><label><input type="checkbox">아래 내용에 모두 동의 합니다.</label><button>[필수] 서비스 이용약관</button><button disabled>확인</button></div><button>패널 닫기</button>';
  await test("12월 탭스 약관은 조작 없이 로드만 알리고 게임 창 정리", async () => {
    const f = gameVisitFixture(consentMarkup);
    let clicks = 0,
      closed = 0,
      reloads = 0,
      phase;
    f.doc.addEventListener("click", () => clicks++);
    const timer = f.w.setTimeout;
    f.w.setTimeout = (fn, ms) =>
      timer(() => {
        phase = f.store.get(f.key).phase;
        f.store.delete(f.key);
        fn();
      }, ms);
    await f.h.runGameVisit(
      () => closed++,
      () => reloads++,
    );
    assert.equal(phase, "consentShown");
    assert.equal(closed, 1);
    assert.equal(reloads, 0);
    assert.equal(clicks, 0);
    assert.equal(f.doc.querySelector("input").checked, false);
    f.close();
  });
  for (const phase of ["consentShown", "ready"]) {
    await test(`게임 창 ${phase} / 첫 화면 그대로여도 새로고침 후 실제 받기로 수령`, async () => {
      const f = tapsFixture(),
        key = "stove_daily_v2:parent";
      const task = f.h.discoverClickMissions()[0];
      const b = f.h.missionButton(task.name);
      let visits = 0,
        claims = 0,
        closes = 0,
        reloads = 0;
      f.w.open = () => null;
      f.w.GM_openInTab = (url) => {
        const helper =
          "stove_daily_v2:visit:" + new URL(url).hash.split("=")[1];
        f.store.set(helper, { ...f.store.get(helper), phase });
        return {
          close() {
            closes++;
          },
        };
      };
      b.onclick = () => {
        if (b.textContent === "미션하기") {
          visits++;
          f.w
            .open("", "stove-h5-106431")
            .location.replace(
              "https://store.onstove.com/taps/106431?entry=flakeshop_mission",
            );
        } else {
          claims++;
          b.textContent = "받기 완료";
        }
      };
      const start = f.w.Date.now();
      const reload = () => {
        reloads++;
      };
      await f.h.runMissionBatch(f.store.get(key), undefined, reload);
      if (phase === "consentShown") assert(f.w.Date.now() - start < 1500);
      assert.equal(f.store.get(key).items[task.id].state, "갱신 대기");
      assert.equal(claims, 0);
      assert.equal(closes, 1);
      b.textContent = "받기";
      await f.h.runMissionBatch(f.store.get(key), undefined, reload);
      assert.equal(f.store.get(key).items[task.id].state, "완료됨");
      assert.equal(visits, 1);
      assert.equal(claims, 1);
      assert.equal(reloads, 1);
      f.close();
    });
  }
  await test("공지사항에서 선택 금액 전달 및 뽑기 탭 활성화", async () => {
    const f = fixture("", {
      url: "https://lostark.game.onstove.com/News/Notice/List",
    });
    f.w.setTimeout = () => {};
    let opened;
    f.w.GM_openInTab = (url, options) => {
      opened = { url, options };
    };
    f.h.init();
    f.doc.querySelector('[data-value="1000"]').click();
    await f.h.start(false);
    assert(
      opened.url.startsWith("https://reward.onstove.com/ko/event#stoveLaunch="),
    );
    assert.equal(opened.options.active, true);
    const key = "stove_daily_v2:launch:" + opened.url.split("=")[1];
    assert.equal(f.store.get(key).mode, "1000");
    assert.equal(f.store.get(key).scan, false);
    assert.equal(f.w.location.hostname, "lostark.game.onstove.com");
    f.close();
  });
  await test("로스트아크 점검 주소에서도 패널 표시와 선택 금액 전달", async () => {
    const url = "https://lostark.game.onstove.com/Inspection/Information";
    assert(
      matches.some((pattern) =>
        new RegExp(
          "^" +
            pattern
              .split("*")
              .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
              .join(".*") +
            "$",
        ).test(url),
      ),
    );
    const f = fixture("<h3>서비스 점검 중 입니다.</h3>", {
      url,
      store: new Map([["stove_daily_v2:drawMode", "1000"]]),
    });
    f.w.setTimeout = () => {};
    let opened;
    f.w.GM_openInTab = (tabUrl, options) => {
      opened = { url: tabUrl, options };
    };
    f.h.init();
    assert(f.doc.querySelector("#stove-daily-extension"));
    assert(f.doc.body.textContent.includes("로스트아크 점검 중"));
    const button = [...f.doc.querySelectorAll("button")].find(
      (b) => b.textContent === "일일 보상 한 번에 받기",
    );
    await button.onclick();
    assert(
      opened.url.startsWith("https://reward.onstove.com/ko/event#stoveLaunch="),
    );
    assert.equal(opened.options.active, true);
    const request = f.store.get(
      "stove_daily_v2:launch:" + opened.url.split("=")[1],
    );
    assert.equal(request.mode, "1000");
    assert.equal(f.w.location.href, url);
    f.close();
  });
  await test("기존 실행 중에는 공지사항에서 중복 탭 생성 금지", async () => {
    const f = fixture("", {
      url: "https://lostark.game.onstove.com/News/Notice/List",
    });
    f.store.set("stove_daily_v2:lock", {
      id: "running",
      time: f.w.Date.now(),
    });
    f.w.GM_openInTab = () => {
      throw Error("중복 탭 생성 금지");
    };
    f.h.init();
    await f.h.start(false);
    assert(f.doc.body.textContent.includes("이미 다른 탭에서"));
    f.close();
  });
  await test("접힌 패널 실행 버튼 동작 / 펼치기 및 설정 복원", () => {
    const f = fixture("", {
      url: "https://lostark.game.onstove.com/News/Notice/List",
    });
    f.w.setTimeout = () => {};
    let opened;
    f.w.GM_openInTab = (url) => {
      opened = url;
    };
    f.store.set("stove_daily_v2:collapsed", true);
    f.h.init();
    const content = f.doc.querySelector("#stove-daily-expanded-content");
    const toggle = f.doc.querySelector(
      '[aria-controls="stove-daily-expanded-content"]',
    );
    const run = [...f.doc.querySelectorAll("button")].find(
      (b) => b.textContent === "일일 보상 한 번에 받기",
    );
    assert.equal(content.hidden, true);
    assert(!content.contains(run));
    run.click();
    assert(
      opened.startsWith("https://reward.onstove.com/ko/event#stoveLaunch="),
    );
    toggle.click();
    assert.equal(content.hidden, false);
    assert(content.contains(run));
    assert.equal(f.store.get("stove_daily_v2:collapsed"), false);
    toggle.click();
    assert.equal(content.hidden, true);
    assert.equal(f.store.get("stove_daily_v2:collapsed"), true);
    f.close();
  });
  await test("일회성 실행 요청 소비 및 선택 유지", () => {
    const f = fixture("", {
      url: "https://reward.onstove.com/ko/event#stoveLaunch=test",
    });
    f.store.set("stove_daily_v2:launch:test", {
      mode: "none",
      scan: true,
      time: f.w.Date.now(),
    });
    f.store.set("stove_daily_v2:lock", {
      id: "existing",
      time: f.w.Date.now(),
    });
    f.h.init();
    assert(!f.store.has("stove_daily_v2:launch:test"));
    assert.equal(
      f.doc.querySelector('[data-value="none"]').getAttribute("aria-pressed"),
      "true",
    );
    f.close();
  });
  await test("만료된 요청은 자동 실행하지 않음", () => {
    const f = fixture("", {
      url: "https://reward.onstove.com/ko/event#stoveLaunch=old",
    });
    f.store.set("stove_daily_v2:launch:old", {
      mode: "1000",
      scan: false,
      time: f.w.Date.now() - 121000,
    });
    f.h.init();
    assert(f.doc.body.textContent.includes("만료"));
    assert(!f.store.has("stove_daily_v2:lock"));
    f.close();
  });
  await test("한국 시간 월말·연말 URL 연월 전환", () => {
    for (const [time, expected] of [
      [Date.UTC(2026, 8, 30, 14, 59, 59), "202609"],
      [Date.UTC(2026, 8, 30, 15), "202610"],
      [Date.UTC(2026, 11, 31, 15), "202701"],
    ]) {
      const f = fixture("", { time });
      assert.equal(f.h.month(), expected);
      f.close();
    }
  });
  await test("기본 100 선택과 대비 색상 / 1000 선택 표시", () => {
    const f = fixture();
    f.h.init();
    const group = f.doc.querySelector('[aria-label="뽑기 금액 선택"]');
    const choices = group.querySelectorAll("button");
    assert.equal(choices[0].getAttribute("aria-pressed"), "true");
    assert(choices[0].textContent.includes("✓"));
    assert.notEqual(choices[0].style.color, choices[0].style.backgroundColor);
    choices[1].click();
    assert.equal(choices[0].getAttribute("aria-pressed"), "false");
    assert.equal(choices[1].getAttribute("aria-pressed"), "true");
    assert.equal(f.doc.querySelectorAll("select").length, 0);
    f.close();
  });
  await test("뽑기 선택은 다음 날 다른 페이지에서도 유지", () => {
    const first = fixture();
    first.h.init();
    first.doc.querySelector('[data-value="1000"]').click();
    const store = first.store;
    first.close();
    const next = fixture("", {
      store,
      time: Date.UTC(2026, 8, 6, 10),
      url: "https://lostark.game.onstove.com/News/Notice/List",
    });
    next.h.init();
    assert.equal(
      next.doc
        .querySelector('[data-value="1000"]')
        .getAttribute("aria-pressed"),
      "true",
    );
    next.doc.querySelector('[data-value="100"]').click();
    next.close();
    const reopened = fixture("", { store });
    reopened.h.init();
    assert.equal(
      reopened.doc
        .querySelector('[data-value="100"]')
        .getAttribute("aria-pressed"),
      "true",
    );
    reopened.close();
  });
  await test("유효하지 않은 저장 금액은 기본 100으로 표시", () => {
    const f = fixture("", {
      store: new Map([["stove_daily_v2:drawMode", "invalid"]]),
    });
    f.h.init();
    assert.equal(
      f.doc.querySelector('[data-value="100"]').getAttribute("aria-pressed"),
      "true",
    );
    f.close();
  });
  await test("상태 항목은 최대 너비에서 2열 카드로 표시", () => {
    const f = fixture();
    f.h.init();
    const panel = f.doc.querySelector("#stove-daily-extension");
    const grid = f.doc.querySelector("#stove-daily-status-grid");
    assert.equal(panel.style.width, "350px");
    assert.equal(grid.children.length, 3);
    assert.equal(
      f.doc.querySelector("#stove-daily-click-grid").children.length,
      0,
    );
    assert(grid.style.gridTemplateColumns.includes("repeat(2"));
    f.close();
  });
  await test("실패 항목만 재시도하고 결과에 따라 버튼 상태 변경", async () => {
    const f = fixture();
    f.h.init();
    const retry = f.doc.querySelector("#stove-daily-status-grid button");
    f.h.status("riichi", { state: "확인 필요", detail: "일시 오류" });
    assert.equal(retry.textContent, "재시도");
    assert.equal(retry.disabled, false);
    assert.equal(typeof retry.onclick, "function");
    const calls = [];
    await f.h.retryTask("riichi", async (task, scan, mode) => {
      calls.push({ id: task.id, scan, mode });
      return { state: "완료됨", detail: "재시도 성공" };
    });
    assert.deepEqual(calls, [{ id: "riichi", scan: false, mode: "100" }]);
    assert.equal(retry.textContent, "완료됨");
    assert.equal(retry.disabled, true);
    f.h.status("riichi", { state: "확인 필요", detail: "다시 실패" });
    await f.h.retryTask("riichi", async () => ({
      state: "확인 필요",
      detail: "다시 실패",
    }));
    assert.equal(retry.textContent, "재시도");
    assert.equal(retry.disabled, false);
    assert(retry.title.includes("다시 실패"));
    f.close();
  });
  for (const [initial, mode, n] of [
    [0, "100", 30],
    [10, "1000", 20],
    [30, "100", 0],
    [12, "none", 0],
  ])
    await test(`현재 탭 ${initial}/30 ${mode} => ${n}회 및 회계`, async () => {
      const f = drawFixture(initial, mode);
      f.w.GM_openInTab = () => {
        throw Error("뽑기에서 새 탭 생성 금지");
      };
      const r = await f.h.executeTask(
        { id: "draw", draw: true, name: "뽑기" },
        false,
        mode,
      );
      assert.equal(f.clicks(), n);
      if (n) {
        const saved = f.h.history().at(-1),
          t = f.h.totals(saved);
        assert.equal(saved.records.length, n);
        assert.equal(t.spent, n * Number(mode));
        assert.equal(t.gained, n * 100);
        assert.equal(t.unknown, 0);
      }
      f.close();
    });
  await test("동일 보상 연속 + 실물/쿠폰 이름 기록", async () => {
    const f = drawFixture(26, "100", [
      "1,000 플레이크",
      "1,000 플레이크",
      "맘스터치 싸이버거 세트",
      "스토어 1천원 할인쿠폰",
    ]);
    await f.h.runDraw({ mode: "100" });
    const saved = f.h.history().at(-1),
      t = f.h.totals(saved);
    assert.equal(t.spent, 400);
    assert.equal(t.gained, 2000);
    assert.equal(t.items.length, 2);
    assert.equal(saved.records.length, 4);
    assert(f.doc.querySelector(".stds-dialog-panel"), "마지막 결과 유지");
    f.close();
  });
  await test("서버 횟수 미증가: 추가 클릭/사용량 추측 금지", async () => {
    const f = drawFixture(0, "100", ["100 플레이크"], false);
    assert.equal((await f.h.runDraw({ mode: "100" })).state, "확인 필요");
    assert.equal(f.clicks(), 1);
    const t = f.h.totals(f.h.history().at(-1));
    assert.equal(t.spent, 0);
    assert.equal(t.unknown, 1);
    f.close();
  });
  await test("결과 미확인: 사용량만 저장하고 중단", async () => {
    const f = fixture(
      '<div class="stds-box">오늘 뽑기 <span id="count">0</span>/30회</div><button id="draw">100 뽑기</button>',
    );
    f.doc.querySelector("#draw").onclick = () => {
      f.doc.querySelector("#count").textContent = "1";
    };
    assert.equal((await f.h.runDraw({ mode: "100" })).state, "확인 필요");
    const t = f.h.totals(f.h.history().at(-1));
    assert.equal(t.spent, 100);
    assert.equal(t.gained, 0);
    assert.equal(t.unknown, 1);
    f.close();
  });
  await test("완료 항목 클릭 없이 넘김", async () => {
    const f = fixture('<button id="b" disabled>받기 완료</button>');
    let n = 0;
    f.doc.querySelector("#b").onclick = () => n++;
    assert.equal(
      (await f.h.claim(() => f.doc.querySelector("#b"))).state,
      "완료됨",
    );
    assert.equal(n, 0);
    f.close();
  });
  await test("출석 일시 오류 후 1회 갱신 확인 / 재클릭 금지", async () => {
    for (const completed of [true, false]) {
      const f = fixture(
        '<div class="module-card-item"><span>9.5</span><button>오늘의 아이템 받기</button></div><li id="cumulative-1"><button disabled>완료</button></li>',
        {
          url: "https://event.onstove.com/ko/dailyshop/STOVEINDIE/202609#stoveDaily=shop",
        },
      );
      const job = { owner: "owner", date: f.h.today(), task: "indie" };
      f.store.set("stove_daily_v2:shop", job);
      f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
      let clicks = 0,
        reloads = 0;
      const b = f.doc.querySelector("button");
      b.onclick = () => {
        clicks++;
        const modal = f.doc.createElement("div");
        modal.className = "stds-dialog-panel";
        modal.textContent = "일시적인 오류가 발생하였습니다.";
        f.doc.body.append(modal);
      };
      assert.equal(await f.h.runShop(job, () => reloads++), null);
      f.doc.querySelector(".stds-dialog-panel").remove();
      if (completed) b.textContent = "완료";
      const value = await f.h.runShop(
        f.store.get("stove_daily_v2:shop"),
        () => reloads++,
      );
      assert.equal(value.state, completed ? "완료됨" : "확인 필요");
      assert.equal(clicks, 1);
      assert.equal(reloads, 1);
      f.close();
    }
  });
  function storeFixture(html = "", scan = false) {
    const f = fixture(
      '<div class="module-card-item"><span>12.11</span><button disabled>완료</button></div>' +
        '<button>오늘의 아이템 확인</button><li id="cumulative-1"><button disabled>완료</button></li>' +
        html,
      {
        url: "https://event.onstove.com/ko/dailyshop/STOVEINDIE/202612#stoveDaily=shop",
        time: Date.UTC(2026, 11, 12, 9),
      },
    );
    const key = "stove_daily_v2:shop";
    f.store.set(key, {
      owner: "owner",
      date: f.h.today(),
      task: "indie",
      scan,
    });
    const beat = () =>
      f.store.set("stove_daily_v2:lock", { id: "owner", time: f.w.Date.now() });
    beat();
    const timer = f.w.setTimeout;
    f.w.setTimeout = (fn, ms) =>
      timer(() => {
        beat();
        fn();
      }, ms);
    const clicks = [];
    f.doc.addEventListener("click", (e) => {
      clicks.push(e.target.textContent);
      e.target.textContent = "완료";
    });
    let reloads = 0;
    const run = () => f.h.runShop(f.w.GM_getValue(key), () => reloads++);
    return {
      ...f,
      clicks,
      run,
      key,
      get reloads() {
        return reloads;
      },
    };
  }
  const storeCard = (label, attr = "") =>
    `<div class="module-card-item" ${attr}><span>12.12</span><button ${label === "완료" ? "disabled" : ""}>${label}</button></div>`;
  for (const [label, scan, expected, clicks] of [
    ["완료", false, "완료됨", 0],
    ["오늘의 아이템 받기", false, "완료됨", 1],
    ["오늘의 아이템 받기", true, "수령 가능", 0],
  ])
    await test(`스토어 카드 최초 누락 후 복구 / ${label} 스캔=${scan}`, async () => {
      const f = storeFixture("", scan);
      const start = f.w.Date.now();
      assert.equal(await f.run(), null);
      assert.equal(f.w.Date.now() - start, 5000);
      assert.equal(f.store.get(f.key).shopCardReloaded, true);
      assert.equal(f.store.get(f.key).shopRecheck, undefined);
      f.doc.body.insertAdjacentHTML(
        "beforeend",
        storeCard("오늘의 아이템 받기", "hidden") + storeCard(label),
      );
      assert.equal((await f.run()).state, expected);
      assert.deepEqual(f.clicks, clicks ? ["오늘의 아이템 받기"] : []);
      assert.equal(f.reloads, 1);
      f.close();
    });
  await test("스토어 PC·모바일 카드 모두 완료인 경우 재클릭과 갱신 없음", async () => {
    const f = storeFixture(storeCard("완료") + storeCard("완료"));
    assert.equal((await f.run()).state, "완료됨");
    assert.equal(f.reloads, 0);
    assert.deepEqual(f.clicks, []);
    f.close();
  });
  for (const [name, html] of [
    ["오늘 카드 없음", ""],
    ["상태 충돌", storeCard("완료") + storeCard("오늘의 아이템 받기")],
    ["수령 버튼 중복", storeCard("오늘의 아이템 받기").repeat(2)],
  ])
    await test(`스토어 ${name} / 1회만 갱신하고 수령 보류`, async () => {
      const f = storeFixture(html);
      assert.equal(await f.run(), null);
      assert.equal((await f.run()).state, "확인 필요");
      assert.equal(f.reloads, 1);
      assert.deepEqual(f.clicks, []);
      f.close();
    });
  await test("스토어 클릭 후 재확인에서 카드 누락 시 추가 갱신·클릭 금지", async () => {
    const f = storeFixture();
    f.store.set(f.key, { ...f.store.get(f.key), shopRecheck: true });
    assert.equal((await f.run()).state, "확인 필요");
    assert.equal(f.reloads, 0);
    assert.deepEqual(f.clicks, []);
    f.close();
  });
  await test("오늘 출석 카드만 완료 판정", async () => {
    const f = fixture(
      '<div class="module-card-item"><span>9.4</span><button>오늘의 아이템 받기</button></div><div class="module-card-item"><span>9.5</span><button disabled>완료</button></div><li id="cumulative-1"><button disabled>완료</button></li>',
    );
    assert.equal((await f.h.runShop({})).state, "완료됨");
    f.close();
  });
  await test("오늘 출석 완료여도 누적 보상 수령 / 조건 미달과 응모 제외", async () => {
    const f = fixture(
      '<div class="module-card-item"><span>9.5</span><button disabled>완료</button></div><li id="cumulative-1">5일 누적 쿠폰<button>보상받기</button></li><li id="cumulative-2"><button disabled>보상받기</button></li><button id="raffle">응모하기</button>',
    );
    let clicks = 0;
    f.doc.querySelector("#cumulative-1 button").onclick = (e) => {
      clicks++;
      e.target.textContent = "완료";
      e.target.disabled = true;
    };
    f.doc.querySelector("#raffle").onclick = () => {
      throw Error("응모 클릭 금지");
    };
    const value = await f.h.runShop({});
    assert.equal(value.state, "완료됨");
    assert(value.detail.includes("누적 보상 1개 수령"));
    await f.h.runShop({});
    assert.equal(clicks, 1);
    f.close();
  });
  await test("누적 보상 스캔은 클릭 없이 수령 가능 표시", async () => {
    const f = fixture('<li id="cumulative-1"><button>보상받기</button></li>');
    f.doc.querySelector("button").onclick = () => {
      throw Error("스캔 클릭 금지");
    };
    assert.equal((await f.h.runMilestones("shop", true)).state, "수령 가능");
    f.close();
  });
  await test("누적 보상 오류는 재클릭 없이 확인 필요", async () => {
    const f = fixture('<li id="cumulative-1"><button>보상받기</button></li>');
    let clicks = 0;
    f.doc.querySelector("button").onclick = () => {
      clicks++;
      f.doc.body.insertAdjacentHTML(
        "beforeend",
        '<div class="stds-dialog-panel">일시적인 오류</div>',
      );
    };
    assert.equal((await f.h.runMilestones("shop")).state, "확인 필요");
    assert.equal(clicks, 1);
    f.close();
  });
  await test("캡슐 30회 완료 후 누적 보상 수령 / 결과 창 닫기 / 재수령 방지", async () => {
    const f = fixture(
      '<div class="stds-box">오늘 뽑기 30/30회</div><div><div><button id="bonus">5,000 플레이크 받기</button></div><p>30번<span class="l1l2-flakehub-common-draw_condition">x10</span> 이상 뽑기 시</p></div><div class="stds-dialog-panel"><span class="l1l2-flakehub-popup-common-received_reward">100 플레이크</span><button id="close">닫기</button></div>',
    );
    f.h.init();
    let clicks = 0;
    f.doc.querySelector("#close").onclick = () =>
      f.doc.querySelector(".stds-dialog-panel").remove();
    f.doc.querySelector("#bonus").onclick = (e) => {
      clicks++;
      e.target.textContent = "플레이크 받기 완료";
      e.target.disabled = true;
      const modal = f.doc.createElement("div");
      modal.className = "stds-dialog-panel";
      modal.innerHTML = "5,000 플레이크가 지급되었습니다!<button>확인</button>";
      modal.querySelector("button").onclick = () => modal.remove();
      f.doc.body.append(modal);
    };
    await f.h.executeTask(
      { id: "draw", name: "캡슐 뽑기", draw: true },
      false,
      "100",
    );
    assert.equal(clicks, 1);
    assert(!f.doc.querySelector(".stds-dialog-panel"));
    assert.equal((await f.h.runMilestones("draw")).state, "완료됨");
    assert.equal(clicks, 1);
    f.close();
  });
  await test("누적 영역 누락은 완료로 처리하지 않음", async () => {
    const f = fixture("<button>보상받기</button>");
    assert.equal((await f.h.runMilestones("shop")).state, "확인 필요");
    assert.equal((await f.h.runMilestones("draw")).state, "확인 필요");
    f.close();
  });
  await test("미션 스캔은 수령하지 않음", async () => {
    const f = fixture("<div><p>MY홈 방문하기</p><button>받기</button></div>");
    let n = 0;
    f.doc.querySelector("button").onclick = () => n++;
    assert.equal(
      (await f.h.runMission({ name: "MY홈 방문하기" }, { scan: true })).state,
      "수령 가능",
    );
    assert.equal(n, 0);
    f.close();
  });
  await test("myChips 전용 팝업 닫기", async () => {
    const f = fixture(
      '<div class="mission-offerwall-modal"><button aria-label="close">닫기</button></div>',
    );
    f.doc.querySelector("button").onclick = () =>
      f.doc.querySelector(".mission-offerwall-modal").remove();
    assert(await f.h.closeOfferwall());
    assert(!f.doc.querySelector(".mission-offerwall-modal"));
    f.close();
  });
  await test("공지사항 페이지에서 Ctrl+Alt+Shift+D 단축키로 뽑기 탭 자동 실행", () => {
    const f = fixture("", {
      url: "https://lostark.game.onstove.com/News/Notice/List",
    });
    const opened = [];
    f.w.GM_openInTab = (url, opts) => {
      opened.push({ url, opts });
      return { closed: false, close() {} };
    };
    f.h.init();
    f.w.dispatchEvent(
      new f.w.KeyboardEvent("keydown", {
        code: "KeyD",
        key: "ㅇ",
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
        cancelable: true,
      }),
    );
    assert.equal(opened.length, 1);
    assert.match(
      opened[0].url,
      /^https:\/\/reward\.onstove\.com\/ko\/event#stoveLaunch=/,
    );
    assert.equal(opened[0].opts.active, true);
    f.close();
  });
  await test("이벤트 페이지에서 유효한 #stoveAutoRun 해시로 자동 실행하고 중복 재실행을 막음", () => {
    const now = Date.UTC(2026, 8, 5, 10);
    const store = new Map();
    const opened = [];
    const f = fixture("", {
      url: `https://reward.onstove.com/ko/event#stoveAutoRun=${now - 2000}`,
      time: now,
      store,
    });
    f.w.GM_openInTab = (url, opts) => {
      opened.push({ url, opts });
      return { closed: false, close() {} };
    };
    f.h.init();
    assert.equal(f.w.location.hash, "");
    assert.equal(store.get("stove_daily_v2:autoRunUsed"), now - 2000);
    assert(store.get("stove_daily_v2:lock"));
    f.close();

    // 같은 타임스탬프 재사용은 무시해야 함
    store.delete("stove_daily_v2:lock");
    const f2 = fixture("", {
      url: `https://reward.onstove.com/ko/event#stoveAutoRun=${now - 2000}`,
      time: now,
      store,
    });
    f2.h.init();
    assert.equal(store.get("stove_daily_v2:lock"), undefined);
    f2.close();
  });
  await test("withFastAnimations: 애니메이션 타이머만 10ms로 단축하고 폴링/타임아웃은 보존 후 복원", async () => {
    const f = fixture();
    const recorded = [];
    const orig = (cb, ms) => {
      recorded.push(ms);
      return 1;
    };
    f.w.unsafeWindow = { setTimeout: orig };
    await f.h.withFastAnimations(async () => {
      f.w.unsafeWindow.setTimeout(() => {}, 3000);
      f.w.unsafeWindow.setTimeout(() => {}, 1000);
      f.w.unsafeWindow.setTimeout(() => {}, 1300);
      f.w.unsafeWindow.setTimeout(() => {}, 5000);
      f.w.unsafeWindow.setTimeout(() => {}, 15000);
      f.w.unsafeWindow.setTimeout(function abortRequest() {}, 1000);
      assert(f.doc.getElementById("stove-daily-fast-css"));
    });
    assert.deepEqual(recorded, [10, 10, 10, 5000, 15000, 1000]);
    assert.equal(f.w.unsafeWindow.setTimeout, orig);
    assert.equal(f.doc.getElementById("stove-daily-fast-css"), null);
    f.close();
  });
  await test("runShopApi: 출석 + 누적 보상을 탭 없이 API로 즉시 수령하고 플레이 기록 미반영(90513)도 처리", async () => {
    const f = fixture();
    f.doc.cookie = "SUAT=test-token-123";
    const calls = [];
    f.w.fetch = async (url, opts) => {
      calls.push({ url, method: opts.method, auth: opts.headers.Authorization });
      if (opts.method === "GET") {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              code: 0,
              value: {
                daily_attendances: {
                  rewards: [
                    {
                      item_no: 101,
                      item_type: "FLAKE",
                      item_name: "500 플레이크",
                      eligible: true,
                      is_received: false,
                    },
                  ],
                },
                accumulated_attendances: {
                  total_attendance_days: 4,
                  rewards: [
                    {
                      item_no: 201,
                      item_type: "FLAKE",
                      item_name: "1,000 플레이크",
                      rewardable_days: 5,
                      is_received: false,
                    },
                  ],
                },
              },
            };
          },
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return { code: 0, value: { total_attendance_days: 5 } };
        },
      };
    };
    const r = await f.h.runShopApi({ id: "riichi", game: "RIICHICITY_IND" }, false);
    assert.equal(r.state, "완료됨");
    assert.match(r.detail, /즉시 출석.*500 플레이크/);
    assert.match(r.detail, /누적 보상 1개 수령.*1,000 플레이크/);
    assert.equal(calls.length, 3);
    assert.equal(calls[0].auth, "Bearer test-token-123");
    assert.match(calls[1].url, /\/attendances\/daily\/flake\?item_no=101/);
    assert.match(calls[2].url, /\/attendances\/accumulate\/flake\?item_no=201/);

    // 90513(플레이 기록 없음) 응답 시 확인 필요 반환
    f.w.fetch = async (url, opts) => ({
      ok: true,
      status: 200,
      async json() {
        if (opts.method === "GET") {
          return {
            code: 0,
            value: {
              daily_attendances: {
                rewards: [
                  { item_no: 101, item_type: "FLAKE", eligible: true, is_received: false },
                ],
              },
              accumulated_attendances: { total_attendance_days: 0, rewards: [] },
            },
          };
        }
        return { code: 90513, message: "NO_PLAY_HISTORY" };
      },
    });
    const r2 = await f.h.runShopApi({ id: "riichi", game: "RIICHICITY_IND" }, false);
    assert.equal(r2.state, "확인 필요");
    assert.match(r2.detail, /플레이 기록/);
    f.close();
  });
  await test("runShopApi: 누적 플레이 출석(ACCUMULATED_PLAY_SYSTEM)과 쿠폰 rewardType(coupon) 매핑 처리", async () => {
    const f = fixture();
    f.doc.cookie = "SUAT=test-token-789";
    const calls = [];
    f.w.fetch = async (url, opts) => {
      calls.push({ url, method: opts.method });
      if (opts.method === "GET") {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              code: 0,
              value: {
                attendance_type: "ACCUMULATED_PLAY_SYSTEM",
                event_ended: false,
                daily_attendances: { rewards: [] },
                accumulated_attendances: { rewards: [] },
                accumulated_plays: {
                  total_play_days: 3,
                  rewards: [
                    {
                      item_no: 80,
                      item_type: "FLAKE",
                      item_name: "1,000 플레이크 &amp; 아우루 5,000",
                      rewardable_days: 1,
                      play_days: 3,
                      eligible: true,
                      is_received: false,
                    },
                    {
                      item_no: 82,
                      item_type: "IN_GAME_COUPON",
                      item_name: "마작일번가<br>3,000원 할인 쿠폰",
                      rewardable_days: 3,
                      play_days: 3,
                      eligible: true,
                      is_received: false,
                    },
                    {
                      item_no: 83,
                      item_type: "FLAKE",
                      item_name: "4일차 보상",
                      rewardable_days: 4,
                      play_days: 3,
                      eligible: false,
                      is_received: false,
                    },
                  ],
                },
              },
            };
          },
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return { code: 0, value: {} };
        },
      };
    };
    const scanRes = await f.h.runShopApi({ id: "riichi", game: "RIICHICITY_IND" }, true);
    assert.equal(scanRes.state, "수령 가능");
    assert.match(scanRes.detail, /2개 수령 가능.*1,000 플레이크 & 아우루 5,000/);

    calls.length = 0;
    const claimRes = await f.h.runShopApi({ id: "riichi", game: "RIICHICITY_IND" }, false);
    assert.equal(claimRes.state, "완료됨");
    assert.match(claimRes.detail, /누적 플레이 보상 2개 수령.*마작일번가 3,000원 할인 쿠폰/);
    assert.equal(calls.length, 3);
    assert.match(calls[1].url, /\/attendances\/accumulate-play\/flake\?item_no=80$/);
    assert.match(calls[2].url, /\/attendances\/accumulate-play\/coupon\?item_no=82$/);

    // 플레이 0일 미충족 시 확인 필요 반환
    f.w.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          code: 0,
          value: {
            attendance_type: "ACCUMULATED_PLAY_SYSTEM",
            daily_attendances: { rewards: [] },
            accumulated_plays: {
              total_play_days: 0,
              rewards: [
                {
                  item_no: 80,
                  item_type: "FLAKE",
                  item_name: "1,000 플레이크",
                  rewardable_days: 1,
                  play_days: 0,
                  eligible: false,
                  is_received: false,
                },
              ],
            },
          },
        };
      },
    });
    const zeroRes = await f.h.runShopApi({ id: "riichi", game: "RIICHICITY_IND" }, false);
    assert.equal(zeroRes.state, "확인 필요");
    assert.match(zeroRes.detail, /누적 플레이 0일/);

    // INDIE_SALE_COUPON 일일 출석도 /daily/coupon 으로 호출
    calls.length = 0;
    f.w.fetch = async (url, opts) => {
      calls.push({ url, method: opts.method });
      if (opts.method === "GET") {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              code: 0,
              value: {
                daily_attendances: {
                  rewards: [
                    {
                      item_no: 2487,
                      item_type: "INDIE_SALE_COUPON",
                      item_name: "매일 100원",
                      eligible: true,
                      is_received: false,
                    },
                  ],
                },
                accumulated_attendances: { total_attendance_days: 1, rewards: [] },
              },
            };
          },
        };
      }
      return { ok: true, status: 200, async json() { return { code: 0, value: {} }; } };
    };
    const couponRes = await f.h.runShopApi({ id: "indie", game: "STOVEINDIE" }, false);
    assert.equal(couponRes.state, "완료됨");
    assert.match(calls[1].url, /\/attendances\/daily\/coupon\?item_no=2487&reward_type=coupon$/);
    f.close();
  });
  await test("runMissionsApi: 방문·TAPS 미션을 탭 없이 API로 병렬 완료/수령하고 미충족 미션은 구분", async () => {
    const f = fixture();
    f.h.init();
    f.doc.cookie = "SUAT=test-token-456";
    const participateCalls = [];
    f.w.fetch = async (url, opts) => {
      if (url.includes("/page?page_type=MISSION")) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              code: 0,
              value: { component_list: [{ component_no: 441, type: "SINGLE" }] },
            };
          },
        };
      }
      if (url.includes("/mission/component?component_no=441")) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              code: 0,
              value: {
                component_info: { component_no: 441 },
                missions: [
                  {
                    mission_no: 765,
                    title: "슉슉용병단 방문하기",
                    status: "INCOMPLETE",
                    is_visit_mission: true,
                    reward_amount: 100,
                  },
                  {
                    mission_no: 690,
                    title: "스토브 메인 방문하기",
                    status: "INCOMPLETE",
                    is_visit_mission: true,
                    reward_amount: 100,
                  },
                  {
                    mission_no: 695,
                    title: "스토브 앱 로그인하기",
                    status: "INCOMPLETE",
                    is_visit_mission: false,
                    reward_amount: 200,
                  },
                ],
              },
            };
          },
        };
      }
      if (url.includes("/mission/participate")) {
        const body = JSON.parse(opts.body);
        participateCalls.push(body);
        // 765: 1회차에 바로 COMPLETE, 690: 1회차 RECEIVABLE -> 2회차 COMPLETE
        const count = participateCalls.filter(
          (c) => c.mission_no === body.mission_no,
        ).length;
        const st =
          body.mission_no === 765
            ? "COMPLETE"
            : count === 1
              ? "RECEIVABLE"
              : "COMPLETE";
        return {
          ok: true,
          status: 200,
          async json() {
            return { code: 0, value: { status: st } };
          },
        };
      }
      throw new Error("unexpected url: " + url);
    };
    const res = await f.h.runMissionsApi({ id: "missions", name: "미션 묶음" }, false);
    assert.equal(res.handled, true);
    assert.equal(res.fallbackTasks.length, 0);
    assert.equal(participateCalls.length, 3);
    assert.equal(f.h.failedTasks().length, 0);
    f.close();
  });
  await test("플레이크 파싱: 쿠폰 금액은 합산하지 않음", () => {
    const f = fixture();
    assert.equal(f.h.parseFlakes("50,000 플레이크"), 50000);
    assert.equal(f.h.parseFlakes("스토어 1천원 할인쿠폰"), null);
    assert.equal(f.h.parseFlakes("100 플레이크 획득 가능"), null);
    f.close();
  });
  console.log(`${passed} tests passed`);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
