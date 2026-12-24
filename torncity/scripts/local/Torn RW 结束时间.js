// ==UserScript==
// @name         Torn RW 结束时间
// @namespace    web_script.torn.rw.endtime
// @version      2.1.0
// @description  factions.php：右上角可拖动悬浮窗。目标分 = 落后方分数 + 净目标（领先方需达到的总分），按原始净目标与每小时衰减推算；非 RW 期间显示当前状态 / 下次匹配时间（只读 DOM，零网络请求）
// @author       web_script
// @match        https://www.torn.com/factions.php*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

/*
 * 红线（AGENTS.md）：只读页面 DOM + 本地计算 + 展示，不发任何网络请求、不点任何元素、不代替玩家执行动作。
 *
 * 规则（wiki Ranked War）：
 * - 战争是拔河：净分 = 双方 score 差（面板 LEAD TARGET 的 a = 当前领先差 = 领先方分数 − 落后方分数），
 *   面板 b = 当前净目标（已衰减后的值）；领先差 ≥ 净目标 → 领先方获胜
 * - 换算成绝对口径：目标分 = 落后方分数 + 净目标 = 领先方获胜需要达到的总分（必然 ≥ 当前领先方分数）
 * - 面板计时器 DD:HH:MM:SS 是开战后「已过时间」（向上走），不是剩余时间
 * - 开战后 24h 起每小时净目标减 原值 1%（共 100 次，第 100 次归零 → 最长 123h）
 *   衰减次数 drops = floor(E - 24h) + 1（E >= 24h）
 *   原始净目标 T0 = 当前净目标 / (1 - 0.01 * drops)，每小时衰减 d = round(T0 * 1%)
 *   若双方分数不动：净目标第 (drops + ceil((净目标 - 领先差) / d)) 次衰减后 ≤ 领先差 → 自动结束，
 *   此时目标分 = 落后方分数 + 衰减后净目标
 * - 模板（Day War / 目标减半 / Frying Pans）目前无法从面板 DOM 识别，未处理
 *
 * 真机复核（2026-12-22 同一场战争）：84.85h 时净目标 5,811，85.23h 时 5,662（差 149 = 14900 的 1%）
 * → 原始净目标 14,900、d = 149、drops = floor(E-24h)+1 口径确认；分数 12,219 / 6,995 之差 = 5,224 = 面板 a。
 *
 * 双方分数从面板 rankBox 内数字叶子节点里按「两数之差 === 面板 a」配对识别；识别不到时回退为只显示净目标。
 *
 * 1.3.0 起悬浮窗可拖动（位置存 localStorage `rwet_pos`），折叠态存 `rwet_collapsed`。
 * 1.0.0  2026-12-22  首版
 * 1.1.0  2026-12-22  改为右上角 Shadow DOM 悬浮窗，可折叠
 * 1.2.0  2026-12-22  支持拖动；目标/领先改主数字 + 副说明
 * 1.2.1  2026-12-22  修悬浮窗不可见（applyPos 清空 top）
 * 1.3.0  2026-12-22  目标行显示「原始 − 衰减次数×每小时衰减量 = 当前目标」推导
 * 2.1.0  2026-12-22  新增「待开战」态：面板显示 "0 / 原始净目标" 且计时器为开战倒计时（领先差 0 且倒计时 > 1h 或面板含 waiting/pending 类）；
 *                    显示开战本地时间 + 倒计时、原始净目标与开战后每小时衰减量、最晚结束（开战 +123h）
 * 2.0.0  2026-12-22  口径改为「目标分 = 落后方分数 + 净目标」（领先方需达到的总分），停手预测给出结束时目标分；
 *                    新增非 RW 期间展示：无战争显示下次匹配时间、已匹配未开战显示开战倒计时
 */

(function () {
  'use strict';

  if (window.__tornRwEndTime) return;
  window.__tornRwEndTime = true;

  const HOST_ID = 'torn-rw-endtime-host';
  const COLLAPSE_KEY = 'rwet_collapsed';
  const POS_KEY = 'rwet_pos';
  const HOUR = 3600;
  const DAY = 86400;
  const MAX_WAR_HOURS = 123;   // 理论最长：24h + 99h（第 100 次衰减净目标归零）
  const MAX_DROPS = 100;
  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  const TICK_MS = 1000;

  // ---------- 工具 ----------
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtInt(n) { return Number(n).toLocaleString('en-US'); }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec));
    const d = Math.floor(sec / DAY);
    const h = Math.floor((sec % DAY) / HOUR);
    const m = Math.floor((sec % HOUR) / 60);
    const s = sec % 60;
    if (d > 0) return d + '天' + pad2(h) + ':' + pad2(m) + ':' + pad2(s);
    if (h > 0) return h + '小时' + pad2(m) + '分';
    return m + '分' + pad2(s) + '秒';
  }

  function fmtClock(ms) {
    const d = new Date(ms);
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' 周' + WEEK[d.getDay()] +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  // 下一次匹配：每周二 12:00 TCT（UTC-5）= 周二 17:00 UTC
  function nextMatchMs(nowMs) {
    const d = new Date(nowMs);
    const delta = (2 - d.getUTCDay() + 7) % 7;
    const cand = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + delta, 17, 0, 0);
    return cand > nowMs ? cand : cand + 7 * DAY * 1000;
  }

  // ---------- DOM 解析 ----------
  function parseElapsedSec(timerBox) {
    const spans = timerBox.querySelectorAll('span');
    const raw = (spans.length ? Array.from(spans).map(s => s.textContent).join('') : timerBox.textContent)
      .replace(/\s+/g, '');
    const m = raw.match(/(\d+):(\d+):(\d+):(\d+)/);
    if (!m) return null;
    const d = Number(m[1]), h = Number(m[2]), mi = Number(m[3]), s = Number(m[4]);
    if (!(d >= 0 && h < 24 && mi < 60 && s < 60)) return null;
    return d * DAY + h * HOUR + mi * 60 + s;
  }

  function parseTarget(targetBox) {
    const text = (targetBox.innerText || targetBox.textContent || '').replace(/\s+/g, ' ');
    const m = text.match(/(\d[\d,]*)\s*\/\s*(\d[\d,]*)/);
    if (!m) return null;
    const lead = parseInt(m[1].replace(/,/g, ''), 10);
    const target = parseInt(m[2].replace(/,/g, ''), 10);
    if (!Number.isFinite(lead) || !Number.isFinite(target) || target <= 0) return null;
    return { lead: lead, target: target };
  }

  // 双方分数：rankBox 内的数字叶子节点里找一对「差 === 面板 a」的数（排除 timer / target 区域）
  function parseScores(box, targetBox, timerBox, lead) {
    if (!(lead > 0)) return null;
    const cands = [];
    const nodes = box.querySelectorAll('*');
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.children.length) continue;
      if (targetBox.contains(el) || timerBox.contains(el)) continue;
      const txt = (el.textContent || '').trim();
      if (!/^\d{1,3}(,\d{3})+$/.test(txt) && !/^\d{2,}$/.test(txt)) continue;
      const val = parseInt(txt.replace(/,/g, ''), 10);
      if (Number.isFinite(val) && val >= 100) cands.push({ el: el, val: val });
    }
    let best = null;
    for (let i = 0; i < cands.length; i++) {
      for (let j = i + 1; j < cands.length; j++) {
        if (Math.abs(cands[i].val - cands[j].val) !== lead) continue;
        const hi = Math.max(cands[i].val, cands[j].val);
        const lo = Math.min(cands[i].val, cands[j].val);
        if (!best || lo > best.trailer) best = { leader: hi, trailer: lo };
      }
    }
    return best;
  }

  // 面板内是否带「未开战」状态类（waiting / pending / upcoming / scheduled…）
  function hasPendingMarker(box) {
    const nodes = box.querySelectorAll('[class]');
    for (let i = 0; i < nodes.length; i++) {
      const cls = nodes[i].className;
      if (typeof cls !== 'string') continue;
      if (/(^|[^a-z])(wait|waiting|pending|upcoming|scheduled|prewar|inactive|notstarted)([^a-z]|$)/i.test(cls)) return true;
    }
    return false;
  }

  // 扫描战争面板：
  //   active   进行中（计时器 = 已过时间；目标 a / b 中 a = 领先差 > 0）
  //   pending  已匹配、待开战（计时器 = 开战倒计时；面板显示 "0 / 原始净目标"）
  //   waiting  有计时器但无目标区（另一形态的待开战）
  //   unknown  有面板但解析失败
  //   none     无战争
  function scanPanel() {
    const boxes = document.querySelectorAll('[class*="rankBox"]');
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      const timerBox = box.querySelector('[class*="timer_"]');
      if (!timerBox) continue;
      const sec = parseElapsedSec(timerBox);
      if (sec === null) continue;
      const targetBox = box.querySelector('[class*="target_"]');
      if (!targetBox) return { state: 'waiting', box: box, sec: sec };
      const t = parseTarget(targetBox);
      if (!t) return { state: 'unknown', box: box };
      // 待开战：领先差为 0（0 / 原始目标），计时器是开战倒计时。用「倒计时 > 1h」或面板状态类兜底区分
      // （进行中且 0:0 只会出现在刚开战几分钟内，此时 sec 很小，不会被误判）
      if (t.lead === 0 && (sec > HOUR || hasPendingMarker(box))) {
        return { state: 'pending', box: box, timerBox: timerBox, targetBox: targetBox, sec: sec, target: t.target };
      }
      return {
        state: 'active', box: box, timerBox: timerBox, targetBox: targetBox,
        elapsedSec: sec, lead: t.lead, target: t.target,
        scores: parseScores(box, targetBox, timerBox, t.lead),
      };
    }
    return { state: 'none' };
  }

  // ---------- 核心计算 ----------
  // 跨整点校准：记录上一次观察，若衰减次数正好 +1 且目标下降，用实际差值当每小时衰减量
  const calib = { warKey: '', drops: -1, target: -1, dropPerHour: 0 };

  function compute(elapsedSec, lead, target, nowMs) {
    let drops = 0;
    if (elapsedSec >= 24 * HOUR) drops = Math.floor((elapsedSec - 24 * HOUR) / HOUR) + 1;
    if (drops > MAX_DROPS) drops = MAX_DROPS;

    const warKey = String(Math.round((nowMs - elapsedSec * 1000) / 60000));
    if (calib.warKey !== warKey) {
      calib.warKey = warKey;
      calib.drops = -1;
      calib.target = -1;
      calib.dropPerHour = 0;
    }

    const frac = 1 - drops * 0.01;
    const origTarget = drops === 0 ? target : Math.round(target / frac);
    let dropPerHour = Math.max(1, Math.round(origTarget * 0.01));

    if (calib.drops >= 0 && drops === calib.drops + 1 && target < calib.target) {
      const observed = calib.target - target;
      if (observed > 0) { dropPerHour = observed; calib.dropPerHour = observed; }
    }
    if (calib.dropPerHour > 0) dropPerHour = calib.dropPerHour; // 已校准值优先，公式值只做兜底
    calib.drops = drops;
    calib.target = target;

    const gap = target - lead;
    let endDrop = drops;
    let capped = false;
    if (gap > 0) {
      const k = Math.ceil(gap / dropPerHour);
      endDrop = drops + k;
      if (endDrop > MAX_DROPS) { endDrop = MAX_DROPS; capped = true; }
    }
    const endElapsedSec = gap > 0 ? 24 * HOUR + (endDrop - 1) * HOUR : elapsedSec;
    const remainSec = Math.max(0, endElapsedSec - elapsedSec);
    const netTargetEnd = Math.max(0, origTarget - endDrop * dropPerHour);

    const warStartMs = nowMs - elapsedSec * 1000;
    const maxElapsedSec = MAX_WAR_HOURS * HOUR;
    const maxRemainSec = Math.max(0, maxElapsedSec - elapsedSec);
    const maxEndMs = warStartMs + maxElapsedSec * 1000;

    return {
      elapsedSec: elapsedSec,
      drops: drops,
      origTarget: origTarget,
      dropPerHour: dropPerHour,
      gap: gap,
      endDrop: endDrop,
      capped: capped,
      remainSec: remainSec,
      predEndMs: nowMs + remainSec * 1000,
      netTargetEnd: netTargetEnd,
      warStartMs: warStartMs,
      maxRemainSec: maxRemainSec,
      maxEndMs: maxEndMs
    };
  }

  function urgencyClass(sec) {
    if (sec <= 2 * HOUR) return 'danger';
    if (sec <= 6 * HOUR) return 'warn';
    return 'ok';
  }

  // ---------- 悬浮窗（Shadow DOM，隔离站点样式） ----------
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;z-index:2147483000;';

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = [
    '<style>',
    ':host { all: initial; }',
    '* { box-sizing: border-box; }',
    '.panel { width: 300px; font: 12px/1.5 Arial, "Microsoft YaHei", sans-serif; color: #e2e2e2; background: #1b1e22; border: 1px solid #3c4048; border-radius: 8px; box-shadow: 0 6px 18px rgba(0,0,0,.55); overflow: hidden; }',
    '.panel.collapsed { width: auto; }',
    '.head { display: flex; align-items: center; gap: 6px; padding: 7px 9px; background: #262a2f; border-bottom: 1px solid #3c4048; cursor: grab; user-select: none; touch-action: none; }',
    '.head.dragging { cursor: grabbing; }',
    '.panel.collapsed .head { border-bottom: none; }',
    '.dot { width: 8px; height: 8px; border-radius: 50%; background: #59d17a; flex: none; }',
    '.dot.idle { background: #7a7f87; }',
    '.dot.pending { background: #e0a800; }',
    '.title { flex: 1; font-weight: 700; font-size: 12px; color: #f1f3f5; white-space: nowrap; }',
    '.mini { flex: none; width: 18px; height: 18px; padding: 0; font: 700 13px/16px Arial, sans-serif; color: #b9bfc7; background: #33383f; border: 1px solid #4a5058; border-radius: 4px; cursor: pointer; }',
    '.mini:hover { color: #fff; background: #3f454d; }',
    '.body { padding: 8px 10px 9px; user-select: text; }',
    '.panel.collapsed .body { display: none; }',
    '.row { display: flex; gap: 8px; padding: 2px 0; }',
    '.k { flex: none; width: 52px; color: #8d949d; }',
    '.v { flex: 1; min-width: 0; }',
    '.v .num { font-size: 13px; font-weight: 700; color: #f1f3f5; }',
    '.sub { display: block; color: #8d949d; font-size: 11px; line-height: 1.45; white-space: pre-line; }',
    '.pred { margin-top: 5px; padding: 6px 8px; background: #22272d; border-left: 3px solid #59d17a; border-radius: 4px; }',
    '.pred.warn { border-left-color: #e0a800; }',
    '.pred.danger { border-left-color: #e05c5c; }',
    '.pred .big { font-size: 13px; font-weight: 700; }',
    '.pred.ok .big { color: #7fe39a; }',
    '.pred.warn .big { color: #f0c060; }',
    '.pred.danger .big { color: #f08a8a; }',
    '.foot { margin-top: 6px; color: #7d838c; font-size: 11px; line-height: 1.45; white-space: pre-line; }',
    '.idle-title { font-weight: 700; font-size: 12px; color: #f1f3f5; margin-bottom: 2px; }',
    '</style>',
    '<div class="panel" id="panel">',
    '  <div class="head" id="head" title="拖动移动 · 点击折叠 / 展开">',
    '    <span class="dot" id="dot"></span>',
    '    <span class="title">RW 结束时间</span>',
    '    <button class="mini" id="collapse" type="button">–</button>',
    '  </div>',
    '  <div class="body" id="body-war">',
    '    <div class="row"><span class="k">开战</span><span class="v" id="v-start"></span></div>',
    '    <div class="row"><span class="k">目标分</span><span class="v" title="目标分 = 落后方分数 + 净目标 = 领先方获胜需要达到的总分（双方分数不动时，目标分每小时随净目标一起降）"><span class="num" id="v-target"></span><span class="sub" id="v-target-sub"></span></span></div>',
    '    <div class="row"><span class="k">领先</span><span class="v" title="面板两个分数（领先方 / 落后方）与 LEAD TARGET 第一个数（领先差）"><span class="num" id="v-lead"></span><span class="sub" id="v-lead-sub"></span></span></div>',
    '    <div class="pred ok" id="pred">',
    '      <span class="k">停手预测</span>',
    '      <div class="big" id="v-pred-main"></div>',
    '      <span class="sub" id="v-pred-sub"></span>',
    '    </div>',
    '    <div class="row" style="margin-top:5px"><span class="k">最晚结束</span><span class="v" id="v-max"></span></div>',
    '    <div class="foot" id="foot"></div>',
    '  </div>',
    '  <div class="body" id="body-idle" style="display:none">',
    '    <div class="idle-title" id="idle-title"></div>',
    '    <span class="sub" id="idle-sub"></span>',
    '  </div>',
    '</div>'
  ].join('');

  const els = {
    panel: shadow.getElementById('panel'),
    head: shadow.getElementById('head'),
    collapse: shadow.getElementById('collapse'),
    dot: shadow.getElementById('dot'),
    bodyWar: shadow.getElementById('body-war'),
    bodyIdle: shadow.getElementById('body-idle'),
    idleTitle: shadow.getElementById('idle-title'),
    idleSub: shadow.getElementById('idle-sub'),
    foot: shadow.getElementById('foot'),
    start: shadow.getElementById('v-start'),
    target: shadow.getElementById('v-target'),
    targetSub: shadow.getElementById('v-target-sub'),
    lead: shadow.getElementById('v-lead'),
    leadSub: shadow.getElementById('v-lead-sub'),
    pred: shadow.getElementById('pred'),
    predMain: shadow.getElementById('v-pred-main'),
    predSub: shadow.getElementById('v-pred-sub'),
    max: shadow.getElementById('v-max'),
  };

  function setHTML(el, html) { if (el.innerHTML !== html) el.innerHTML = html; }
  function setText(el, text) { if (el.textContent !== text) el.textContent = text; }

  // ---------- 折叠状态 ----------
  let collapsed = false;
  try { collapsed = localStorage.getItem(COLLAPSE_KEY) === '1'; } catch (e) { /* ignore */ }
  function applyCollapsed() {
    els.panel.className = collapsed ? 'panel collapsed' : 'panel';
    els.collapse.textContent = collapsed ? '+' : '–';
  }
  function toggleCollapsed() {
    collapsed = !collapsed;
    try { localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0'); } catch (e) { /* ignore */ }
    applyCollapsed();
  }
  applyCollapsed();

  // ---------- 拖动 + 位置持久化 ----------
  let pos = null;
  try {
    const raw = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
    if (raw && Number.isFinite(raw.left) && Number.isFinite(raw.top)) pos = { left: raw.left, top: raw.top };
  } catch (e) { /* ignore */ }

  function applyPos() {
    if (!pos) {
      host.style.left = 'auto';
      host.style.top = '58px';
      host.style.right = '14px';
      return;
    }
    const w = Math.min(host.offsetWidth || 300, 100);
    const left = clamp(pos.left, 0, Math.max(0, window.innerWidth - w));
    const top = clamp(pos.top, 0, Math.max(0, window.innerHeight - 24));
    host.style.left = left + 'px';
    host.style.top = top + 'px';
    host.style.right = 'auto';
  }

  let drag = null;
  let suppressClick = false;

  els.head.addEventListener('pointerdown', function (ev) {
    if (ev.button !== 0) return;
    if (ev.target === els.collapse) return;
    const rect = host.getBoundingClientRect();
    drag = {
      id: ev.pointerId,
      offX: ev.clientX - rect.left,
      offY: ev.clientY - rect.top,
      startX: ev.clientX,
      startY: ev.clientY,
      moved: false,
    };
    try { els.head.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    ev.preventDefault();
  });

  els.head.addEventListener('pointermove', function (ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    if (!drag.moved && Math.abs(ev.clientX - drag.startX) + Math.abs(ev.clientY - drag.startY) < 4) return;
    drag.moved = true;
    els.head.classList.add('dragging');
    pos = { left: ev.clientX - drag.offX, top: ev.clientY - drag.offY };
    applyPos();
  });

  function endDrag(ev) {
    if (!drag || (ev && ev.pointerId !== drag.id)) return;
    const moved = drag.moved;
    drag = null;
    els.head.classList.remove('dragging');
    if (moved) {
      try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch (e) { /* ignore */ }
      suppressClick = true;
      setTimeout(function () { suppressClick = false; }, 50);
    }
  }
  els.head.addEventListener('pointerup', endDrag);
  els.head.addEventListener('pointercancel', endDrag);

  els.collapse.addEventListener('click', function (ev) {
    ev.stopPropagation();
    if (!suppressClick) toggleCollapsed();
  });
  els.head.addEventListener('click', function () {
    if (!suppressClick) toggleCollapsed();
  });
  window.addEventListener('resize', applyPos);

  (document.body || document.documentElement).appendChild(host);
  applyPos();

  // ---------- 诊断（只打一次） ----------
  let diagDone = false;
  function diagWarn(warBox) {
    if (diagDone) return;
    diagDone = true;
    try {
      console.warn('[RW结束时间] 找到 rankBox 但解析失败，请把下面 HTML 片段贴回反馈：\n' + warBox.outerHTML.slice(0, 1800));
    } catch (e) { /* ignore */ }
  }

  // ---------- 展示 ----------
  function showIdle(title, sub) {
    els.bodyWar.style.display = 'none';
    els.bodyIdle.style.display = '';
    els.dot.className = 'dot idle';
    setText(els.idleTitle, title);
    setText(els.idleSub, sub);
  }

  function showWar() {
    els.bodyIdle.style.display = 'none';
    els.bodyWar.style.display = '';
    els.dot.className = 'dot';
  }

  const FOOT_WITH_SCORES = '目标分 = 落后方分数 + 净目标（领先方需达到的总分）\n净目标：24h 后每小时减原值 1%（共 100 次）\n停手预测 = 双方分数不动时，目标分降到 ≤ 领先分数的时刻';
  const FOOT_NO_SCORES = '面板 LEAD TARGET a / b：a = 领先差，b = 当前净目标\n净目标：24h 后每小时减原值 1%（共 100 次）\n停手预测 = 双方分数不动时，净目标降到 ≤ 领先差的时刻';

  function renderWar(st, now) {
    showWar();
    const r = compute(st.elapsedSec, st.lead, st.target, now);
    const sc = st.scores;

    setHTML(els.start, esc(fmtClock(r.warStartMs)) + '<span class="sub">已过 ' + esc(fmtDur(r.elapsedSec)) + '</span>');

    if (sc) {
      const absNow = sc.trailer + st.target;
      const absEnd = sc.trailer + r.netTargetEnd;
      setHTML(els.target, esc(fmtInt(absNow)) +
        '<span class="sub">= 落后方 ' + esc(fmtInt(sc.trailer)) + ' + 净目标 ' + esc(fmtInt(st.target)) + '\n' +
        '净目标：原始 ' + esc(fmtInt(r.origTarget)) + ' − ' + r.drops + '×' + esc(fmtInt(r.dropPerHour)) + ' = ' + esc(fmtInt(st.target)) +
        '（每小时 -' + esc(fmtInt(r.dropPerHour)) + '）</span>');

      if (r.gap <= 0) {
        setHTML(els.lead, esc(fmtInt(sc.leader)) + ' vs ' + esc(fmtInt(sc.trailer)) +
          '<span class="sub">领先差 ' + esc(fmtInt(st.lead)) + ' ≥ 净目标 ' + esc(fmtInt(st.target)) + '，已达目标等待结算</span>');
        els.pred.className = 'pred danger';
        setHTML(els.predMain, '已达目标，等待结算');
        setHTML(els.predSub, '');
      } else {
        setHTML(els.lead, esc(fmtInt(sc.leader)) + ' vs ' + esc(fmtInt(sc.trailer)) +
          '<span class="sub">领先差 ' + esc(fmtInt(st.lead)) + ' · 还差 ' + esc(fmtInt(r.gap)) + ' 分（再得 ' + esc(fmtInt(r.gap)) + ' 分即结束）</span>');
        els.pred.className = 'pred ' + urgencyClass(r.remainSec);
        setHTML(els.predMain, '约 ' + esc(fmtDur(r.remainSec)) + ' 后 → ' + esc(fmtClock(r.predEndMs)));
        setHTML(els.predSub, '分数不动时：目标分降到 ' + esc(fmtInt(absEnd)) + '（净目标 ' + esc(fmtInt(r.netTargetEnd)) + '）≤ 领先 ' + esc(fmtInt(sc.leader)) +
          '\n第 ' + r.endDrop + ' 次衰减' + (r.capped ? '（上限）' : ''));
      }
      setText(els.foot, FOOT_WITH_SCORES);
    } else {
      // 读不到双方分数：退回净目标口径
      setHTML(els.target, esc(fmtInt(st.target)) +
        '<span class="sub">当前净目标 · 原始 ' + esc(fmtInt(r.origTarget)) + ' − ' + r.drops + '×' + esc(fmtInt(r.dropPerHour)) + ' = ' + esc(fmtInt(st.target)) +
        '\n未读到双方分数，目标分（落后方 + 净目标）暂无法显示</span>');
      if (r.gap <= 0) {
        setHTML(els.lead, esc(fmtInt(st.lead)) +
          '<span class="sub">领先差已达净目标 ' + esc(fmtInt(st.target)) + '，等待结算</span>');
        els.pred.className = 'pred danger';
        setHTML(els.predMain, '已达目标，等待结算');
        setHTML(els.predSub, '');
      } else {
        setHTML(els.lead, esc(fmtInt(st.lead)) +
          '<span class="sub">领先差 / 净目标 ' + esc(fmtInt(st.target)) + ' · 还差 ' + esc(fmtInt(r.gap)) + ' 分</span>');
        els.pred.className = 'pred ' + urgencyClass(r.remainSec);
        setHTML(els.predMain, '约 ' + esc(fmtDur(r.remainSec)) + ' 后 → ' + esc(fmtClock(r.predEndMs)));
        setHTML(els.predSub, '分数不动时：净目标第 ' + r.endDrop + ' 次衰减到 ' + esc(fmtInt(r.netTargetEnd)) + ' ≤ 领先差 ' + esc(fmtInt(st.lead)) + (r.capped ? '（上限）' : ''));
      }
      setText(els.foot, FOOT_NO_SCORES);
    }

    const maxCls = r.maxRemainSec <= 2 * HOUR ? 'danger' : (r.maxRemainSec <= 6 * HOUR ? 'warn' : '');
    setHTML(els.max, esc(fmtClock(r.maxEndMs)) + '<span class="sub" style="color:' +
      (maxCls === 'danger' ? '#f08a8a' : maxCls === 'warn' ? '#f0c060' : '#8d949d') + '">还剩 ' + esc(fmtDur(r.maxRemainSec)) + '（开战 +123h）</span>');
  }

  const FOOT_PENDING = '待开战：面板计时器为开战倒计时，目标区为「0 / 原始净目标」\n开战后：24h 内净目标不变，24h 起每小时减原值 1%（共 100 次，最长 123h）\n停手预测在开战后自动计算';

  // 已匹配、待开战：计时器是开战倒计时，目标区 "0 / 原始净目标"（尚未衰减）
  function renderPending(st, now) {
    showWar();
    els.dot.className = 'dot pending';
    const startMs = now + st.sec * 1000;
    const net = st.target;
    const drop = Math.max(1, Math.round(net * 0.01));
    const maxEndMs = startMs + MAX_WAR_HOURS * HOUR * 1000;

    setHTML(els.start, esc(fmtClock(startMs)) + '<span class="sub">倒计时 ' + esc(fmtDur(st.sec)) + '</span>');
    setHTML(els.target, esc(fmtInt(net)) +
      '<span class="sub">= 落后方 0 + 净目标 ' + esc(fmtInt(net)) + '（原始值，未衰减）\n开战后 24h 起每小时 -' + esc(fmtInt(drop)) + '</span>');
    setHTML(els.lead, '0 vs 0<span class="sub">尚未开战 · 开战后显示双方分数与领先差</span>');
    els.pred.className = 'pred warn';
    setHTML(els.predMain, '开战后自动计算');
    setHTML(els.predSub, '24h 内净目标不变；24h 后每小时 -' + esc(fmtInt(drop)) + '（原值 1%，共 100 次）');
    setHTML(els.max, esc(fmtClock(maxEndMs)) +
      '<span class="sub">开战 +123h（' + esc(fmtDur(st.sec + MAX_WAR_HOURS * HOUR)) + ' 后）</span>');
    setText(els.foot, FOOT_PENDING);
  }

  // ---------- 主循环 ----------
  function tick() {
    if (document.hidden) return;
    const now = Date.now();
    const st = scanPanel();

    if (st.state === 'active') {
      renderWar(st, now);
      return;
    }
    if (st.state === 'pending') {
      renderPending(st, now);
      return;
    }
    if (st.state === 'waiting') {
      const startMs = now + st.sec * 1000;
      showIdle('已匹配 · 等待开战', '开战：' + fmtClock(startMs) + '（还剩 ' + fmtDur(st.sec) + '）\n开战后自动显示目标分与结束预测');
      return;
    }
    if (st.state === 'unknown') {
      diagWarn(st.box);
      showIdle('战争面板解析失败', '已把面板 HTML 输出到控制台（[RW结束时间]），贴回反馈即可');
      return;
    }
    showIdle('当前无进行中的 RW', '下次匹配：' + fmtClock(nextMatchMs(now)) + '（每周二 12:00 TCT）\n开战后自动显示目标分与结束预测');
  }

  tick();
  setInterval(tick, TICK_MS);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) tick();
  });
})();
