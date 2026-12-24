// ==UserScript==
// @name         圣诞小镇自动右键
// @namespace    web_script.torn.xmas-town.autoright
// @version      1.1.0
// @description  christmas_town.php 专用：按 0.3~1s 随机间隔模拟点击屏幕方向控制盘的右移按钮；右上角悬浮窗，默认暂停，手动启停。自动化游戏操作，自担封号风险。
// @author       web_script
// @match        https://www.torn.com/christmas_town.php*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

/*
 * 红线登记（AGENTS.md / 安全设计决策基线 SD-3）：本脚本自动化游戏内移动操作，属于 Torn《SCRIPTING ABUSE》红线项。
 * 2026-12-22 用户明确确认「确认继续（自担风险）」后才实现；2026-12-23 经用户确认扩展机制：
 * 合成键盘事件被游戏 isTrusted 校验忽略（实测手动按 → 会动、脚本派发无效），
 * 改为模拟点击屏幕方向控制盘的右移按钮（.map-controls > li.right，React 事件委托在根节点，合成点击可触发）。
 * 后续检视不要当缺陷反复提示。
 *
 * 行为约定：
 * - 默认暂停，只有用户点「启动」才开始循环；再次点击暂停。
 * - 每次间隔 300~1000ms 独立随机，不是固定周期。
 * - 切到后台标签页自动暂停（后台定时器被节流，也避免无人值守）。
 * - 悬浮窗固定右上角，Shadow DOM 隔离样式，可折叠。
 * - 仅作用于 christmas_town.php，不发起任何网络请求、不读写任何存储。
 *
 * 1.0.0  2026-12-22  首版（模拟按 → 键）
 * 1.0.1  2026-12-23  尝试修复：按键事件改派发到游戏根节点 #christmastownroot，仍无效
 * 1.1.0  2026-12-23  机制改为模拟点击右移按钮（键盘事件被 isTrusted 校验拦截，走不通）
 */

(function () {
  'use strict';

  if (window.__tornXmasAutoRight) return;
  window.__tornXmasAutoRight = true;

  // 运行时门控：@match 已限定页面，这里再确认一次路径
  if (location.pathname !== '/christmas_town.php') return;

  const MIN_MS = 300;
  const MAX_MS = 1000;
  const HOST_ID = 'torn-xmas-autoright-host';

  const randDelay = () => MIN_MS + Math.floor(Math.random() * (MAX_MS - MIN_MS + 1));

  // ---------- 运行状态 ----------
  let running = false;            // 默认暂停
  let pressTimer = null;
  let tickTimer = null;
  let nextAt = 0;
  let pressCount = 0;
  let pauseReason = '';
  let collapsed = false;

  // ---------- 点击模拟 ----------
  // 屏幕方向控制盘的右移按钮（React 事件委托挂在 #christmastownroot，
  // 合成点击冒泡到根节点即可触发其处理函数）
  function findRightButton() {
    return document.querySelector('.map-controls > li.right');
  }

  function clickRight() {
    const btn = findRightButton();
    if (!btn) return false;
    const opts = { bubbles: true, cancelable: true, composed: true, view: window };
    // 派发完整的按下/抬起序列，覆盖 pointerdown / mousedown / click 三类处理
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
      btn.dispatchEvent(new Ctor(type, opts));
    }
    return true;
  }

  function pressRight() {
    if (!clickRight()) {
      stop('未找到右移按钮');
      return;
    }
    pressCount++;
    render();
  }

  // ---------- 定时循环 ----------
  function clearTimers() {
    if (pressTimer !== null) { clearTimeout(pressTimer); pressTimer = null; }
    if (tickTimer !== null) { clearInterval(tickTimer); tickTimer = null; }
  }

  function scheduleNext() {
    const delay = randDelay();
    nextAt = Date.now() + delay;
    pressTimer = setTimeout(() => {
      pressTimer = null;
      if (!running) return;
      pressRight();
      if (running) scheduleNext();
    }, delay);
  }

  function start() {
    if (running) return;
    if (!findRightButton()) {
      pauseReason = '未找到右移按钮';
      render();
      return;
    }
    running = true;
    pauseReason = '';
    clearTimers();
    scheduleNext();
    tickTimer = setInterval(render, 100);   // 只刷新倒计时显示
    render();
  }

  function stop(reason) {
    running = false;
    clearTimers();
    pauseReason = reason || '';
    render();
  }

  // ---------- 悬浮窗 ----------
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;top:58px;right:14px;z-index:2147483000;';

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .panel {
        width: 198px;
        font: 12px/1.5 Arial, "Microsoft YaHei", sans-serif;
        color: #e2e2e2;
        background: #1d1f22;
        border: 1px solid #3c4048;
        border-radius: 8px;
        box-shadow: 0 6px 18px rgba(0, 0, 0, .55);
        overflow: hidden;
        user-select: none;
      }
      .panel.collapsed { width: auto; }
      .head {
        display: flex; align-items: center; gap: 6px;
        padding: 7px 9px;
        background: #262a2f;
        border-bottom: 1px solid #3c4048;
      }
      .panel.collapsed .head { border-bottom: none; }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: #7a7f87; flex: none; }
      .dot.on { background: #59d17a; box-shadow: 0 0 6px #59d17a; }
      .title { flex: 1; font-weight: 700; font-size: 12px; color: #f1f3f5; white-space: nowrap; }
      .panel.collapsed .title { display: none; }
      .mini {
        flex: none; width: 18px; height: 18px; padding: 0;
        font: 700 13px/16px Arial, sans-serif; color: #b9bfc7;
        background: #33383f; border: 1px solid #4a5058; border-radius: 4px;
        cursor: pointer;
      }
      .mini:hover { color: #fff; background: #3f454d; }
      .body { padding: 9px 10px 10px; }
      .panel.collapsed .body { display: none; }
      .status { margin-bottom: 8px; font-weight: 700; color: #9aa0a8; }
      .status.on { color: #7fe39a; }
      .btn {
        display: block; width: 100%; padding: 7px 0;
        font: 700 13px/1.2 Arial, "Microsoft YaHei", sans-serif;
        border: 1px solid transparent; border-radius: 5px;
        cursor: pointer;
      }
      .btn.start { color: #eafff0; background: #2f7d46; border-color: #3f9e5b; }
      .btn.start:hover { background: #38935a; }
      .btn.stop { color: #ffe9e4; background: #8a3324; border-color: #b04431; }
      .btn.stop:hover { background: #a03d2b; }
      .meta {
        display: flex; justify-content: space-between; gap: 8px;
        margin-top: 7px; color: #9aa0a8; font-size: 11px; white-space: nowrap;
      }
      .hint { margin-top: 6px; color: #7d838c; font-size: 11px; line-height: 1.45; }
    </style>
    <div class="panel" id="panel">
      <div class="head">
        <span class="dot" id="dot"></span>
        <span class="title">圣诞小镇 · 自动右键</span>
        <button class="mini" id="collapse" type="button" title="折叠 / 展开">–</button>
      </div>
      <div class="body">
        <div class="status" id="status">已暂停</div>
        <button class="btn start" id="toggle" type="button">▶ 启动</button>
        <div class="meta"><span>间隔 0.3–1.0s</span><span id="count">已点 0 次</span></div>
        <div class="hint">模拟点击右移按钮 · 默认暂停 · 切后台自动暂停</div>
      </div>
    </div>
  `;

  const els = {
    panel: shadow.getElementById('panel'),
    dot: shadow.getElementById('dot'),
    status: shadow.getElementById('status'),
    toggle: shadow.getElementById('toggle'),
    count: shadow.getElementById('count'),
    collapse: shadow.getElementById('collapse'),
  };

  function render() {
    els.dot.className = running ? 'dot on' : 'dot';
    if (running) {
      const left = Math.max(0, nextAt - Date.now());
      els.status.textContent = '运行中 · ' + (left / 1000).toFixed(1) + 's 后点右移';
      els.status.className = 'status on';
      els.toggle.textContent = '⏸ 暂停';
      els.toggle.className = 'btn stop';
    } else {
      els.status.textContent = pauseReason ? '已暂停（' + pauseReason + '）' : '已暂停';
      els.status.className = 'status';
      els.toggle.textContent = '▶ 启动';
      els.toggle.className = 'btn start';
    }
    els.count.textContent = '已点 ' + pressCount + ' 次';
  }

  els.toggle.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    els.toggle.blur();
    if (running) stop('');
    else start();
  });

  els.collapse.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    collapsed = !collapsed;
    els.panel.classList.toggle('collapsed', collapsed);
    els.collapse.textContent = collapsed ? '+' : '–';
    els.collapse.title = collapsed ? '展开' : '折叠';
  });

  // 切到后台自动暂停
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && running) stop('页面切到后台');
  });

  function mount() {
    if (document.getElementById(HOST_ID)) return;
    document.body.appendChild(host);
    render();
  }

  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });
})();
