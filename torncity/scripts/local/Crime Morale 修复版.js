// ==UserScript==
// @name        Crime Morale (本地修复版)
// @description A comprehensive tool for Crime 2.0
// @author      tobytorn [1617955] (local fix by web_script)
// @match       https://www.torn.com/loader.php?sid=crimes*
// @match       https://www.torn.com/page.php?sid=crimes*
// @version     1.4.15-fix.2
// @grant       GM_getValue
// @grant       GM_setValue
// @grant       unsafeWindow
// @run-at      document-start
// @license     MIT
// @require     https://unpkg.com/jquery@3.7.0/dist/jquery.min.js
// ==/UserScript==

// 本地修复版（2026-12-21，基于上游 v1.4.15；原件只读保留在 scripts/online/Crime Morale.js）
// 修复内容（起因：2026-12-21 PC 端探针实测 Torn 前端重编译后 CSS Modules 哈希全部变化，旧选择器全部命中 0）：
//   1. 所有写死哈希的类选择器改为前缀通配 [class*="xxx___"]：scamming 的 email / cell / spam option / virtualList /
//      emailAddresses / commitButtonSection，burglary 的 lastOfGroup / title / title 区段，CSS 里的 levelLabel / separator。
//   2. ScammingObserver 的 live collection 改为每次实时查询，避免下拉列表等后插入节点漏处理；.scamming-root 兜底防抛错。
//   3. 垃圾邮件计时器适配新版下拉结构：从 li#option-<Name>-<crimeID> 提取 crimeID 定位，不再依赖选项内直连文本节点。
//   4. 响应字段适配：farming ongoing 改读 DB.crimesByType.farming.currentOngoing（保留旧 additionalInfo 兜底）；
//      demMod 若不在 DB 顶层则在响应里做有限深度查找。
//   5. 推荐动作 ✓/✕ 标记从 :nth-child 改为 JS 给对应 .response-type-button 打 data-cm-act 属性，降低 DOM 结构耦合。
//   6. 移除 @downloadURL/@updateURL，避免被上游 v1.4.15 自动覆盖回旧版；jQuery 仍沿用上游 @require（本机实测可加载）。
// --- v1.4.15-fix.2（抗前端改动加固）---
//   7. 邮箱关联去类名化：优先按数据匹配——在卡片内找文本严格等于已存 target.email 的叶子元素，类名前缀只做优先候选。
//   8. 自检与可见告警：onNewData 3 秒后核对「目标卡能匹配邮箱 / 每卡 50 格 / 设置条 / Spam 选项」，
//      异常时 console.warn 一次并在页头加 ⚠ 角标（title 写原因），不再静默失效。
//   9. 数据入口加二级来源：监听 Torn 自身派发的 window tt-fetch / tt-xhr 事件（detail.json），
//      fetch 钩子漏接（改用 XHR/Request 等）时仍能拿到 crimesData；同响应用签名去重。
//  10. Spam 选项锚点改为 li#option-<Name>-<crimeID>（按 SPAM_ID_MAP 匹配 crimeID），类名通配降为兜底。

(function () {
  'use strict';

  // Avoid duplicate injection in TornPDA
  if (window.CRIME_MORALE_INJECTED) {
    return;
  }
  window.CRIME_MORALE_INJECTED = true;
  console.log('Userscript Crime Morale starts');

  const LOCAL_STORAGE_PREFIX = 'CRIME_MORALE_';
  const STORAGE_MORALE = 'morale';
  const STYLE_ELEMENT_ID = 'CRIME-MORALE-STYLE';

  function getLocalStorage(key, defaultValue) {
    const value = window.localStorage.getItem(LOCAL_STORAGE_PREFIX + key);
    try {
      return JSON.parse(value) ?? defaultValue;
    } catch (err) {
      return defaultValue;
    }
  }

  function setLocalStorage(key, value) {
    window.localStorage.setItem(LOCAL_STORAGE_PREFIX + key, JSON.stringify(value));
  }

  const warnedMessages = new Set();
  function warnOnce(key, message) {
    if (warnedMessages.has(key)) {
      return;
    }
    warnedMessages.add(key);
    console.warn('[Crime Morale] ' + message);
  }

  const isPda = window.GM_info?.scriptHandler?.toLowerCase().includes('tornpda');
  const [getValue, setValue] =
    isPda || typeof window.GM_getValue !== 'function' || typeof window.GM_setValue !== 'function'
      ? [getLocalStorage, setLocalStorage]
      : [window.GM_getValue, window.GM_setValue];

  function addStyle(css) {
    const style =
      document.getElementById(STYLE_ELEMENT_ID) ??
      (function () {
        const style = document.createElement('style');
        style.id = STYLE_ELEMENT_ID;
        document.head.appendChild(style);
        return style;
      })();
    style.appendChild(document.createTextNode(css));
  }

  function formatLifetime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const text =
      hours >= 72
        ? `${Math.floor(hours / 24)}d`
        : hours > 0
        ? `${hours}h`
        : seconds >= 0
        ? `${Math.floor(seconds / 60)}m`
        : '';
    const color = hours >= 24 ? 't-gray-c' : hours >= 12 ? 't-yellow' : hours >= 0 ? 't-red' : '';
    return { seconds, hours, text, color };
  }

  // 响应里 demMod 若不在 DB 顶层（2026-12 实测 DB 顶层已无 demMod），在有限深度内找一遍
  function findDemMod(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 4) {
      return undefined;
    }
    if (typeof obj.demMod === 'number') {
      return obj.demMod;
    }
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      if (value && typeof value === 'object') {
        const found = findDemMod(value, depth + 1);
        if (typeof found === 'number') {
          return found;
        }
      }
    }
    return undefined;
  }

  async function checkDemoralization(data) {
    const demMod = (data.DB || {}).demMod ?? findDemMod(data);
    if (typeof demMod !== 'number') {
      return;
    }
    const morale = 100 - demMod;
    updateMorale(morale);
    await setValue(STORAGE_MORALE, morale);
  }

  class BurglaryObserver {
    constructor() {
      this.data = getValue('burglary', {});
      this.data.favorite = this.data.favorite ?? [];
      this.properties = null;
      this.crimeOptions = null;
      this.observer = new MutationObserver((mutations) => {
        const isAdd = mutations.some((mutation) => {
          for (const added of mutation.addedNodes) {
            if (added instanceof HTMLElement) {
              return true;
            }
          }
          return false;
        });
        if (!isAdd) {
          return;
        }
        for (const element of this.crimeOptions) {
          if (!element.classList.contains('cm-bg-seen')) {
            element.classList.add('cm-bg-seen');
            this._refreshCrimeOption(element);
          }
        }
      });
    }

    start() {
      if (this.crimeOptions) {
        return;
      }
      this.crimeOptions = document.body.getElementsByClassName('crime-option');
      this.observer.observe($('.burglary-root')[0], { subtree: true, childList: true });
    }

    stop() {
      this.crimeOptions = null;
      this.observer.disconnect();
    }

    onNewData(data) {
      this.start();
      this.properties = data.DB?.crimesByType?.properties;
      this._refreshCrimeOptions();
    }

    _refreshCrimeOptions() {
      for (const element of this.crimeOptions) {
        this._refreshCrimeOption(element);
      }
    }

    _refreshCrimeOption(element) {
      if (!this.properties) {
        return;
      }
      const $element = $(element);
      const $title = $element.find('[class*=crimeOptionSection___]').first();
      $title.find('.cm-bg-lifetime').remove();
      const guessedProperty = this._guessCrimeOptionData($element);
      const property = this._checkCrimeOptionData($element, guessedProperty);
      if (!property) {
        $element.removeAttr('data-cm-id');
        return;
      }
      $element.attr('data-cm-id', property.subID);
      const now = Math.floor(Date.now() / 1000);
      const lifetime = formatLifetime(property.expire - now);
      if (lifetime.hours >= 0) {
        $title.css('position', 'relative');
        $title.append(`<div class="cm-bg-lifetime ${lifetime.color}">${lifetime.text}</div>`);
      }
      $element.find('.cm-bg-favor').remove();
      const $favor = $('<div class="cm-bg-favor"></div>');
      $favor.toggleClass('cm-bg-active', this.data.favorite.includes(property.title));
      $element.find('.crime-image, [class*="CrimeImage___"]').first().append($favor);
      $favor.on('click', () => {
        this._toggleFavorite(property.title);
        this._refreshCrimeOptions();
      });
    }

    _guessCrimeOptionData($crimeOption) {
      const savedId = $crimeOption.attr('data-cm-id');
      if (savedId) {
        return this.properties.find((x) => x.subID === savedId);
      }
      const $item = $crimeOption.closest('.virtual-item');
      if ($item.prev().is('[class*="lastOfGroup___"]')) {
        return this.properties[0];
      }
      let prevId = undefined;
      $item.prevAll().each(function () {
        prevId = $(this).find('.crime-option[data-cm-id]').attr('data-cm-id');
        if (prevId) {
          return false; // break the loop
        }
      });
      const prevIndex = this.properties.findIndex((x) => prevId && x.subID === prevId);
      if (prevIndex >= 0) {
        // Since we always scan crime options in document order,
        // $prevItemWithId and $item should correspond to adjacent data entries.
        return this.properties[prevIndex + 1];
      }
      if ($item.index() === 0) {
        const $nextOptionWithId = $item.nextAll().find('.crime-option[data-cm-id]').first();
        const nextId = $nextOptionWithId.attr('data-cm-id');
        const nextIndex = this.properties.findIndex((x) => x.subID && x.subID === nextId);
        const nextPos = $nextOptionWithId.closest('.virtual-item').index();
        if (nextIndex >= 0 && nextPos >= 0) {
          return this.properties[nextIndex - nextPos];
        }
      }
      return undefined;
    }

    _checkCrimeOptionData($crimeOption, property) {
      if (property === undefined) {
        return undefined;
      }
      const titles = this._getCrimeOptionTitles($crimeOption);
      return titles.some(({ title, titleType }) => titleType && property[titleType] === title) ? property : undefined;
    }

    _getCrimeOptionTitles($crimeOption) {
      const titles = [];
      // 桌面端：标题是第一段 crimeOptionSection 的直连文本节点
      $crimeOption.find('[class*="crimeOptionSection___"]').each(function () {
        const first = this.firstChild;
        if (first?.nodeType === Node.TEXT_NODE) {
          const text = first.textContent;
          if (text && text.trim() !== '') {
            titles.push({ title: text, titleType: 'title' });
          }
        }
      });
      // 移动端：独立的 title 元素（新版一个卡片可能有多个 *title___ 元素，全部收集后由属性字段匹配）
      $crimeOption.find('[class*="title___"]').each(function () {
        const text = $(this).text();
        if (text && text !== '') {
          titles.push({ title: text, titleType: 'mobileTitle' });
        }
      });
      return titles;
    }

    _toggleFavorite(title) {
      const index = this.data.favorite.indexOf(title);
      if (index >= 0) {
        this.data.favorite.splice(index, 1);
      } else {
        this.data.favorite.push(title);
      }
      setValue('burglary', this.data);
    }
  }
  const burglaryObserver = new BurglaryObserver();

  async function checkBurglary(crimeType, data) {
    if (crimeType !== '7') {
      burglaryObserver.stop();
      return;
    }
    burglaryObserver.onNewData(data);
  }

  const PP_CYCLING = 0;
  const PP_DISTRACTED = 34; // eslint-disable-line no-unused-vars
  const PP_MUSIC = 102;
  const PP_LOITERING = 136;
  const PP_PHONE = 170;
  const PP_RUNNING = 204;
  const PP_SOLICITING = 238; // eslint-disable-line no-unused-vars
  const PP_STUMBLING = 272;
  const PP_WALKING = 306;
  const PP_BEGGING = 340;

  const PP_SKINNY = 'Skinny';
  const PP_AVERAGE = 'Average';
  const PP_ATHLETIC = 'Athletic';
  const PP_MUSCULAR = 'Muscular';
  const PP_HEAVYSET = 'Heavyset';
  const PP_ANY_BUILD = [PP_SKINNY, PP_AVERAGE, PP_ATHLETIC, PP_MUSCULAR, PP_HEAVYSET];

  const PP_MARKS = {
    'Drunk Man': { level: 1, status: [PP_STUMBLING], build: PP_ANY_BUILD },
    'Drunk Woman': { level: 1, status: [PP_STUMBLING], build: PP_ANY_BUILD },
    'Homeless Person': { level: 1, status: [PP_BEGGING], build: [PP_AVERAGE] },
    Junkie: { level: 1, status: [PP_STUMBLING], build: PP_ANY_BUILD },
    'Elderly Man': { level: 1, status: [PP_WALKING], build: [PP_SKINNY, PP_AVERAGE, PP_ATHLETIC, PP_HEAVYSET] },
    'Elderly Woman': { level: 1, status: [PP_WALKING], build: [PP_SKINNY, PP_AVERAGE, PP_ATHLETIC, PP_HEAVYSET] },

    'Young Man': { level: 2, status: [PP_MUSIC], build: [PP_SKINNY, PP_AVERAGE, PP_ATHLETIC] },
    'Young Woman': { level: 2, status: [PP_PHONE], build: [PP_SKINNY, PP_AVERAGE, PP_HEAVYSET] },
    Student: { level: 2, status: [PP_PHONE], build: [PP_SKINNY, PP_AVERAGE] },
    'Classy Lady': {
      level: 2,
      status: [PP_PHONE, PP_WALKING],
      build: [PP_SKINNY, PP_HEAVYSET],
      bestBuild: [PP_HEAVYSET],
    },
    Laborer: { level: 2, status: [PP_PHONE], build: PP_ANY_BUILD },
    'Postal Worker': { level: 2, status: [PP_WALKING], build: [PP_AVERAGE] },

    'Rich Kid': {
      level: 3,
      status: [PP_WALKING, PP_PHONE],
      build: [PP_SKINNY, PP_ATHLETIC, PP_HEAVYSET],
      bestBuild: [PP_ATHLETIC],
    },
    'Sex Worker': { level: 3, status: [PP_PHONE], build: [PP_SKINNY, PP_AVERAGE], bestBuild: [PP_AVERAGE] },
    Thug: { level: 3, status: [PP_RUNNING], build: [PP_SKINNY, PP_AVERAGE, PP_ATHLETIC], bestBuild: [PP_SKINNY] },

    Businessman: {
      level: 4,
      status: [PP_PHONE],
      build: [PP_AVERAGE, PP_MUSCULAR, PP_HEAVYSET],
      bestBuild: [PP_MUSCULAR, PP_HEAVYSET],
    },
    Businesswoman: {
      level: 4,
      status: [PP_PHONE],
      build: [PP_SKINNY, PP_AVERAGE, PP_ATHLETIC],
      bestBuild: [PP_ATHLETIC],
    },
    'Gang Member': {
      level: 4,
      status: [PP_LOITERING],
      build: [PP_AVERAGE, PP_ATHLETIC, PP_MUSCULAR],
      bestBuild: [PP_AVERAGE],
    },
    Jogger: { level: 4, status: [PP_WALKING], build: [PP_ATHLETIC, PP_MUSCULAR], bestBuild: [PP_MUSCULAR] },
    Mobster: { level: 4, status: [PP_WALKING], build: [PP_SKINNY] },

    Cyclist: { level: 5, status: [PP_CYCLING], build: ['1.52 m', `5'0"`, '1.62 m', `5'4"`] },
    'Police Officer': {
      level: 6,
      status: [PP_RUNNING],
      build: PP_ANY_BUILD,
      bestBuild: [PP_SKINNY, '1.52 m', `5'0"`, '1.62 m', `5'4"`],
    },
  };
  let pickpocketingOb = null;
  let pickpocketingExitOb = null;
  let pickpocketingInterval = 0;

  async function checkPickpocketing(crimeType) {
    if (crimeType !== '5') {
      stopPickpocketing();
      return;
    }
    const $wrapper = $('.pickpocketing-root');
    if ($wrapper.length === 0) {
      if (pickpocketingInterval === 0) {
        // This is the first fetch.
        pickpocketingInterval = setInterval(() => {
          const $wrapperInInterval = $('.pickpocketing-root');
          if ($wrapperInInterval.length === 0) {
            return;
          }
          clearInterval(pickpocketingInterval);
          pickpocketingInterval = 0;
          startPickpocketing($wrapperInInterval);
        }, 1000);
      }
    } else {
      startPickpocketing($wrapper);
    }
  }

  function refreshPickpocketing() {
    const $wrapper = $('.pickpocketing-root');
    const now = Date.now();
    // Releasing reference to removed elements to avoid memory leak
    pickpocketingExitOb.disconnect();
    let isBelowExiting = false;
    $wrapper.find('.crime-option').each(function () {
      const $this = $(this);
      const top = Math.floor($this.position().top);
      const oldTop = parseInt($this.attr('data-cm-top'));
      if (top !== oldTop) {
        $this.attr('data-cm-top', top.toString());
        $this.attr('data-cm-timestamp', now.toString());
      }
      const timestamp = parseInt($this.attr('data-cm-timestamp')) || now;
      const isLocked = $this.is('[class*=locked___]');
      const isExiting = $this.is('[class*=exitActive___]');
      const isRecentlyMoved = now - timestamp <= 1000;
      $this
        .find('[class*=commitButtonSection___]')
        .toggleClass('cm-overlay', !isLocked && (isBelowExiting || isRecentlyMoved))
        .toggleClass('cm-overlay-fade', !isLocked && !isBelowExiting && isRecentlyMoved);
      isBelowExiting = isBelowExiting || isExiting;

      if (!$this.is('[class*=cm-pp-level-]')) {
        const markAndTime = $this.find('[class*=titleAndProps___] > *:first-child').text().trim().toLowerCase();
        const iconPosStr = $this.find('[class*=timerCircle___] [class*=icon___]').css('background-position-y');
        const iconPosMatch = iconPosStr?.match(/(-?\d+)px/);
        const iconPos = -parseInt(iconPosMatch?.[1] ?? '');
        const build = $this.find('[class*=physicalProps___]').text().trim().toLowerCase();
        for (const [mark, markInfo] of Object.entries(PP_MARKS)) {
          if (markAndTime.startsWith(mark.toLowerCase())) {
            if (markInfo.status.includes(iconPos) && markInfo.build.some((b) => build.includes(b.toLowerCase()))) {
              $this.addClass(`cm-pp-level-${markInfo.level}`);
              if (markInfo.bestBuild?.some((b) => build.includes(b.toLowerCase()))) {
                $this.addClass(`cm-pp-best-build`);
              }
            }
            break;
          }
        }
      }

      pickpocketingExitOb.observe(this, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    });
  }

  function startPickpocketing($wrapper) {
    if (!pickpocketingOb) {
      pickpocketingOb = new MutationObserver(refreshPickpocketing);
      pickpocketingExitOb = new MutationObserver(function (mutations) {
        for (const mutation of mutations) {
          if (
            mutation.oldValue.indexOf('exitActive___') < 0 &&
            mutation.target.className.indexOf('exitActive___') >= 0
          ) {
            refreshPickpocketing();
            return;
          }
        }
      });
    }
    pickpocketingOb.observe($wrapper[0], {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  function stopPickpocketing() {
    if (!pickpocketingOb) {
      return;
    }
    pickpocketingOb.disconnect();
    pickpocketingOb = null;
    pickpocketingExitOb.disconnect();
    pickpocketingExitOb = null;
  }

  // Maximize extra exp (capitalization exp - total cost)
  class ScammingSolver {
    get BASE_ACTION_COST() {
      return this.algo === 'meritGrift' ? 0.001 : 0.02;
    }
    get FAILURE_COST_MAP() {
      return this.algo === 'merit' || this.algo === 'meritGrift'
        ? {
            1: 0,
            20: 0,
            40: 0,
            60: 0,
            80: 0,
          }
        : {
            1: 1,
            20: 1,
            40: 1,
            60: 0.5,
            80: 0.33,
          };
    }
    get CONCERN_SUCCESS_RATE_MAP() {
      return {
        'young adult': 0.55,
        'middle-aged': 0.5,
        senior: 0.45,
        professional: 0.4,
        affluent: 0.35,
        '': 0.5,
      };
    }
    get CELL_VALUE_MAP() {
      return this.algo === 'merit'
        ? {
            low: 2,
            medium: 2,
            high: 2,
            fail: -20,
          }
        : this.algo === 'meritGrift'
        ? {
            low: 0,
            medium: 1,
            high: 1,
            fail: 0,
          }
        : {
            low: 0.5,
            medium: 1.5,
            high: 2.5,
            fail: -20, // The penalty should be -10. I add a bit to it for demoralization and chain bonus lost.
          };
    }
    get SAFE_CELL_SET() {
      return new Set(['neutral', 'low', 'medium', 'high', 'temptation']);
    }
    get DISPLACEMENT() {
      // prettier-ignore
      return {
        1: {
          strong: [[10, 19], [15, 29], [18, 35], [21, 39], [22, 42], [23, 44]],
          soft: [[3, 7], [5, 11], [6, 13], [6, 14], [7, 15], [7, 16]],
          back: [[-4, -2], [-6, -3], [-7, -4], [-8, -4], [-9, -4], [-9, -5]],
        },
        20: {
          strong: [[8, 15], [12, 23], [15, 28], [16, 31], [18, 33], [18, 35]],
          soft: [[3, 7], [5, 11], [6, 13], [6, 14], [7, 15], [7, 16]],
          back: [[-4, -2], [-6, -3], [-7, -4], [-8, -4], [-9, -4], [-9, -5]],
        },
        40: {
          strong: [[7, 13], [11, 20], [13, 24], [14, 27], [15, 29], [16, 30]],
          soft: [[3, 6], [5, 9], [6, 11], [6, 12], [7, 13], [7, 14]],
          back: [[-4, -2], [-6, -3], [-7, -4], [-8, -4], [-9, -4], [-9, -5]],
        },
        60: {
          strong: [[6, 11], [9, 17], [11, 20], [12, 23], [13, 24], [14, 25]],
          soft: [[2, 4], [3, 6], [4, 7], [4, 8], [4, 9], [5, 9]],
          back: [[-4, -2], [-6, -3], [-7, -4], [-8, -4], [-9, -4], [-9, -5]],
        },
        80: {
          strong: [[5, 9], [8, 14], [9, 17], [10, 19], [11, 20], [12, 21]],
          soft: [[2, 3], [3, 5], [4, 6], [4, 6], [4, 7], [5, 7]],
          back: [[-3, -2], [-5, -3], [-6, -4], [-6, -4], [-7, -4], [-7, -5]],
        },
      };
    }
    get MERIT_MASK_MAP() {
      return {
        temptation: 1n << 50n,
        sensitivity: 1n << 51n,
        hesitation: 1n << 52n,
        concern: 1n << 53n,
      };
    }
    get MERIT_REQUIREMENT_MASK() {
      return 0xfn << 50n;
    }

    /**
     * @param {'exp' | 'merit' | 'meritGrift'} algo
     * @param {('neutral' | 'low' | 'medium' | 'high' | 'temptation' | 'sensitivity' | 'hesitation' | 'concern' | 'fail')[]} bar
     * @param {1 | 20 | 40 | 60 | 80} targetLevel
     * @param {number} round
     * @param {number} suspicion
     * @param {'young adult' | 'middle-aged' | 'senior' | 'professional' | 'affluent' | ''} mark
     */
    constructor(algo, bar, targetLevel, round, suspicion, mark) {
      this.algo = algo;
      this.bar = bar;
      this.targetLevel = targetLevel;
      this.failureCost = this.FAILURE_COST_MAP[this.targetLevel];
      this.initialRound = round;
      this.initialSuspicion = suspicion;
      this.mark = mark;

      this.driftArrayMap = new Map(); // (resolvingBitmap) => number[50]
      this.dp = new Map(); // (resolvingBitmap | round) => {value: number, action: string, multi: number}[50]

      this.resolvingMasks = new Array(50);
      for (let pip = 0; pip < 50; pip++) {
        if (this.resolvingMasks[pip]) {
          continue;
        }
        if (this.bar[pip] !== 'hesitation' && this.bar[pip] !== 'concern') {
          this.resolvingMasks[pip] = 0n;
          continue;
        }
        let mask = this.algo === 'merit' ? this.MERIT_MASK_MAP[this.bar[pip]] : 0n;
        for (let endPip = pip; endPip < 50 && this.bar[endPip] === this.bar[pip]; endPip++) {
          mask += 1n << BigInt(endPip);
        }
        for (let endPip = pip; endPip < 50 && this.bar[endPip] === this.bar[pip]; endPip++) {
          this.resolvingMasks[endPip] = mask;
        }
      }
    }

    /**
     * @param {number} driftBitmap 1 for temptation triggered, 2 for sensitivity triggered
     */
    solve(round, pip, resolvingBitmap, multiplierUsed, driftBitmap) {
      if (this.algo === 'merit') {
        for (let pip = 0; pip < 50; pip++) {
          if (this._isResolved(pip, resolvingBitmap)) {
            resolvingBitmap |= this.MERIT_MASK_MAP[this.bar[pip]] ?? 0n;
          }
        }
        resolvingBitmap |= BigInt(driftBitmap) << 50n;
      }
      const result = this._visit(round - multiplierUsed, resolvingBitmap, multiplierUsed, pip);
      return result[pip];
    }

    /**
     * @param {number} round
     * @param {bigint} resolvingBitmap
     * @param {number} minMulti
     * @param {number | undefined} singlePip
     */
    _visit(round, resolvingBitmap, minMulti, singlePip = undefined) {
      const dpKey = BigInt(round) | (resolvingBitmap << 6n);
      // Cached solutions do not respect `minMulti`.
      if (minMulti === 0) {
        const visited = this.dp.get(dpKey);
        if (visited) {
          return visited;
        }
      }
      const result = new Array(50);
      this.dp.set(dpKey, result);
      if (this._estimateSuspicion(round) >= 50) {
        for (let pip = 0; pip < 50; pip++) {
          result[pip] = this._getCellResult(pip, resolvingBitmap);
        }
        return result;
      }
      const driftArray = this._getDriftArray(resolvingBitmap);
      const [pipBegin, pipEnd] = singlePip !== undefined ? [singlePip, singlePip + 1] : [0, 50];
      for (let pip = pipBegin; pip < pipEnd; pip++) {
        const best = this._getCellResult(pip, resolvingBitmap);
        if (this.bar[pip] === 'fail') {
          result[pip] = best;
          continue;
        }
        if (!this._isResolved(pip, resolvingBitmap)) {
          if (this.bar[pip] === 'hesitation') {
            const resolvedResult = this._visit(round, resolvingBitmap | this.resolvingMasks[pip], 0);
            result[pip] = resolvedResult[pip];
            continue;
          }
          if (this.bar[pip] === 'concern') {
            const resolvedResult = this._visit(round + 1, resolvingBitmap | this.resolvingMasks[pip], 0);
            const unresolvedResult = this._visit(round + 1, resolvingBitmap, 0);
            const concernSuccessRate = this.CONCERN_SUCCESS_RATE_MAP[this.mark] ?? this.CONCERN_SUCCESS_RATE_MAP[''];
            const value =
              resolvedResult[pip].value * concernSuccessRate +
              (unresolvedResult[pip].value - this.failureCost) * (1 - concernSuccessRate) -
              this.BASE_ACTION_COST;
            result[pip] = {
              value: Math.max(0, value),
              action: value > 0 ? 'resolve' : 'abandon',
              multi: 0,
            };
            continue;
          }
        }
        for (let multi = minMulti; multi <= 5; multi++) {
          const suspicionAfterMulti = this._estimateSuspicion(round + multi);
          const nextRoundResult = this._visit(round + multi + 1, resolvingBitmap, 0);
          const feasibleActions = pip > 0 ? ['strong', 'soft', 'back'] : ['strong', 'soft'];
          for (const action of feasibleActions) {
            const displacementArray = this.DISPLACEMENT[this.targetLevel.toString()]?.[action]?.[multi];
            if (!displacementArray) {
              continue;
            }
            const [minDisplacement, maxDisplacement] = displacementArray;
            let totalValue = 0;
            for (let disp = minDisplacement; disp <= maxDisplacement; disp++) {
              const landingPip = Math.max(Math.min(pip + disp, 49), 0);
              const newPip = driftArray[landingPip];
              if (landingPip < suspicionAfterMulti || newPip < suspicionAfterMulti) {
                totalValue += this.CELL_VALUE_MAP.fail;
              } else {
                if (!this.SAFE_CELL_SET.has(this.bar[landingPip]) && !this._isResolved(landingPip, resolvingBitmap)) {
                  totalValue -= this.failureCost;
                }
                totalValue -= this.BASE_ACTION_COST;
                const landingResult =
                  this.algo === 'merit' && newPip !== landingPip
                    ? this._visit(round + multi + 1, resolvingBitmap | this.MERIT_MASK_MAP[this.bar[landingPip]], 0)
                    : nextRoundResult;
                totalValue += landingResult[newPip].value;
              }
            }
            const avgValue = totalValue / (maxDisplacement - minDisplacement + 1) - this.BASE_ACTION_COST * multi;
            if (avgValue > best.value) {
              best.value = avgValue;
              best.action = action;
              best.multi = multi;
            }
          }
        }
        result[pip] = best;
      }
      return result;
    }

    _getDriftArray(resolvingBitmap) {
      const cached = this.driftArrayMap.get(resolvingBitmap);
      if (cached) {
        return cached;
      }
      const driftArray = new Array(50);
      this.driftArrayMap.set(resolvingBitmap, driftArray);
      for (let pip = 0; pip < 50; pip++) {
        let newPip = pip;
        switch (this.bar[pip]) {
          case 'temptation':
            while (
              newPip + 1 < 50 &&
              (!this.SAFE_CELL_SET.has(this.bar[newPip]) || this.bar[newPip] === 'temptation') &&
              !this._isResolved(newPip, resolvingBitmap)
            ) {
              newPip++;
            }
            break;
          case 'sensitivity':
            while (newPip > 0 && this.bar[newPip] !== 'neutral' && !this._isResolved(newPip, resolvingBitmap)) {
              newPip--;
            }
            break;
        }
        driftArray[pip] = newPip;
      }
      return driftArray;
    }

    _getCellResult(pip, resolvingBitmap) {
      let value = this.CELL_VALUE_MAP[this.bar[pip]] ?? 0;
      if (this.algo === 'merit' && (resolvingBitmap & this.MERIT_REQUIREMENT_MASK) !== this.MERIT_REQUIREMENT_MASK) {
        value = Math.min(value, 0);
      }
      const action = this.bar[pip] === 'fail' ? 'fail' : value > 0 ? 'capitalize' : 'abandon';
      return { value, action, multi: 0 };
    }

    _estimateSuspicion(round) {
      if (round <= this.initialRound) {
        return this.initialSuspicion;
      }
      const predefined = [0, 0, 0, 0, 2, 5, 8, 11, 16, 23, 34, 50][round] ?? 50;
      const current = Math.floor(this.initialSuspicion * 1.5 ** (round - this.initialRound));
      return Math.max(predefined, current);
    }

    _isResolved(pip, resolvingBitmap) {
      return ((1n << BigInt(pip)) & resolvingBitmap) !== 0n;
    }
  }

  class ScammingStore {
    get TARGET_LEVEL_MAP() {
      return {
        'delivery scam': 1,
        'family scam': 1,
        'prize scam': 1,
        'charity scam': 20,
        'tech support scam': 20,
        'vacation scam': 40,
        'tax scam': 40,
        'advance-fee scam': 60,
        'job scam': 60,
        'romance scam': 80,
        'investment scam': 80,
      };
    }
    get SPAM_ID_MAP() {
      return {
        295: 'delivery',
        293: 'family',
        291: 'prize',
        297: 'charity',
        299: 'tech support',
        301: 'vacation',
        303: 'tax',
        305: 'advance-fee',
        307: 'job',
        309: 'romance',
        311: 'investment',
      };
    }
    constructor() {
      this.data = getValue('scamming', {});
      this.data.targets = this.data.targets ?? {};
      this.data.farms = this.data.farms ?? {};
      this.data.spams = this.data.spams ?? {};
      this.data.defaultAlgo = this.data.defaultAlgo ?? 'exp';
      this.data.algoNotice = this.data.algoNotice ?? {};
      this.unsyncedSet = new Set(Object.keys(this.data.targets));
      this.solvers = {};
      this.lastSolutions = {};
      this.cash = undefined;
    }

    update(data) {
      this._updateTargets(data.DB?.crimesByType?.targets);
      this._updateFarms(
        data.DB?.crimesByType?.farming?.currentOngoing ?? data.DB?.additionalInfo?.currentOngoing,
      );
      this._updateSpams(data.DB?.currentUserStats?.crimesByIDAttempts, data.DB?.crimesByType?.methods);
      this.cash = data.DB?.user?.money;
      this._save();
    }

    setDefaultAlgo(algo) {
      this.data.defaultAlgo = algo;
      this._save();
    }

    changeAlgo(target) {
      target.algos.push(target.algos.shift());
      target.solution = null;
      this._solve(target);
      this._save();
    }

    setAlgoNoticeRead(algo) {
      this.data.algoNotice[algo] = true;
      this._save();
    }

    _save() {
      setValue('scamming', this.data);
    }

    _updateTargets(targets) {
      if (!targets) {
        return;
      }
      for (const target of targets) {
        const stored = this.data.targets[target.subID];
        if (stored && !target.new && target.bar) {
          stored.driftBitmap = stored.driftBitmap ?? 0; // data migration for v1.4.6
          stored.turns = stored.turns ?? target.turns ?? 0; // data migration for v1.4.10
          stored.mark = (target.target ?? '').toLowerCase();
          let updated = false;
          if (
            stored.multiplierUsed !== target.multiplierUsed ||
            stored.pip !== target.pip ||
            stored.turns !== (target.turns ?? 0)
          ) {
            stored.multiplierUsed = target.multiplierUsed;
            stored.pip = target.pip;
            stored.turns = target.turns ?? 0;
            stored.expire = target.expire;
            updated = true;
          }
          if (updated && this.unsyncedSet.has(stored.id)) {
            stored.unsynced = true; // replied on another device
          }
          this.unsyncedSet.delete(stored.id);
          if (stored.bar) {
            for (let pip = 0; pip < 50; pip++) {
              if (target.bar[pip] === stored.bar[pip]) {
                continue;
              }
              if (target.bar[pip] === 'fail' && stored.suspicion <= pip) {
                stored.suspicion = pip + 1;
                updated = true;
              }
              if (target.bar[pip] === 'neutral' && (BigInt(stored.resolvingBitmap) & (1n << BigInt(pip))) === 0n) {
                stored.resolvingBitmap = (BigInt(stored.resolvingBitmap) | (1n << BigInt(pip))).toString();
                updated = true;
              }
            }
            if (target.firstPip) {
              if (stored.bar[target.firstPip] === 'temptation') {
                stored.driftBitmap |= 1;
              }
              if (stored.bar[target.firstPip] === 'sensitivity') {
                stored.driftBitmap |= 2;
              }
            }
          }
          if (updated) {
            // Round is not accurate for concern and hesitation.
            stored.round = stored.unsynced ? this._estimateRound(target) : stored.round + 1;
          }
          if (!stored.bar) {
            stored.bar = target.bar;
            updated = true;
          }
          if (updated || !stored.solution) {
            this._solve(stored);
          }
        } else {
          const multiplierUsed = target.multiplierUsed ?? 0;
          const pip = target.pip ?? 0;
          const round = multiplierUsed === 0 && pip === 0 ? 0 : Math.max(1, multiplierUsed);
          const stored = {
            id: target.subID,
            email: target.email,
            level: (() => {
              const key = String(target.scamMethod ?? '').toLowerCase();
              return this.TARGET_LEVEL_MAP[key] ?? this.TARGET_LEVEL_MAP[`${key} scam`] ?? 999;
            })(),
            mark: '',
            round,
            turns: target.turns ?? 0,
            multiplierUsed,
            pip,
            expire: target.expire,
            bar: target.bar ?? null,
            suspicion: 0,
            resolvingBitmap: '0',
            driftBitmap: 0,
            algos: null,
            solution: null,
            unsynced: round > 0,
          };
          this.data.targets[target.subID] = stored;
          this._solve(stored);
        }
      }
      const now = Math.floor(Date.now() / 1000);
      for (const target of Object.values(this.data.targets)) {
        if (target.expire < now) {
          delete this.data.targets[target.id];
        }
      }
    }

    _updateFarms(currentOngoing) {
      if (typeof currentOngoing !== 'object' || !(currentOngoing.length > 0)) {
        return;
      }
      for (const item of currentOngoing) {
        if (!item.type) {
          continue;
        }
        this.data.farms[item.type] = { expire: item.timeEnded };
      }
    }

    _updateSpams(crimesByIDAttempts, methods) {
      if (!crimesByIDAttempts || !methods) {
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      for (const [id, count] of Object.entries(crimesByIDAttempts)) {
        const type = this.SPAM_ID_MAP[id];
        const method = methods.find((x) => String(x.crimeID) === id);
        if (!type || !method) {
          continue;
        }
        const stored = this.data.spams[id];
        if (stored) {
          if (count !== stored.count) {
            stored.count = count;
            stored.accurate = now - stored.ts < 3600;
            stored.since = now;
          }
          stored.ts = now;
          stored.depreciation = method.depreciation;
        } else {
          this.data.spams[id] = {
            count,
            accurate: false,
            since: null,
            ts: now,
            depreciation: method.depreciation,
          };
        }
      }
    }

    _solve(target) {
      if (!target.bar) {
        return;
      }
      this.lastSolutions[target.id] = target.solution;
      let solver = this.solvers[target.id];
      if (!solver || solver.algo !== target.algos?.[0] || target.suspicion > 0) {
        if (!target.algos) {
          target.algos = ['exp'];
          if (this._isDecepticonFeasible(target)) {
            target.algos.push('merit');
          }
          if (this._isGriftHorseFeasible(target)) {
            target.algos.push('meritGrift');
          }
          const defaultIndex = target.algos.indexOf(this.data.defaultAlgo);
          if (defaultIndex > 0) {
            target.algos = [...target.algos.slice(defaultIndex), ...target.algos.slice(0, defaultIndex)];
          }
        }
        solver = new ScammingSolver(
          target.algos[0],
          target.bar,
          target.level,
          target.round,
          target.suspicion,
          target.mark,
        );
        this.solvers[target.id] = solver;
      }
      target.solution = solver.solve(
        target.round,
        target.pip,
        BigInt(target.resolvingBitmap),
        target.multiplierUsed,
        target.driftBitmap,
      );
    }

    _estimateRound(target) {
      // This "turns" from the server gets +2 from temptation and sensitivity (round +1 in these cases) and
      // gets +1 from hesitation (round +2 in this case).
      // The "*Attempt" fields from the server are at most 1 even with multiple attempts.
      return Math.max(
        0,
        (target.turns ?? 0) -
          (target.temptationAttempt ?? 0) -
          (target.sensitivityAttempt ?? 0) +
          (target.hesitationAttempt ?? 0),
      );
    }

    _isDecepticonFeasible(target) {
      const cells = new Set(target.bar);
      return cells.has('temptation') && cells.has('sensitivity') && cells.has('hesitation') && cells.has('concern');
    }

    _isGriftHorseFeasible(target) {
      return target.mark === 'affluent';
    }
  }

  class ScammingObserver {
    constructor() {
      this.store = new ScammingStore();
      this.started = false;
      this.healthTimer = 0;
      this.observer = new MutationObserver((mutations) => {
        const isAdd = mutations.some((mutation) => {
          for (const added of mutation.addedNodes) {
            if (added instanceof HTMLElement) {
              return true;
            }
          }
          return false;
        });
        if (!isAdd) {
          return;
        }
        for (const element of this.crimeOptions) {
          if (!element.classList.contains('cm-sc-seen')) {
            element.classList.add('cm-sc-seen');
            this._refreshCrimeOption(element);
          }
        }
        for (const element of this.farmIcons) {
          if (!element.classList.contains('cm-sc-seen')) {
            element.classList.add('cm-sc-seen');
            this._refreshFarm(element);
          }
        }
        for (const element of this.spamOptions) {
          if (!element.classList.contains('cm-sc-seen')) {
            element.classList.add('cm-sc-seen');
            this._refreshSpam(element);
          }
        }
        for (const element of this.virtualLists) {
          if (!element.classList.contains('cm-sc-seen')) {
            element.classList.add('cm-sc-seen');
            this._refreshSettings(element);
          }
        }
      });
    }

    // 每次实时查询，类名用前缀通配以抵抗 Torn CSS Modules 哈希变化；后插入的节点（如下拉菜单项）也能覆盖到
    get crimeOptions() {
      return document.querySelectorAll('.crime-option');
    }

    get farmIcons() {
      return document.querySelectorAll('[class*="scraperPhisher___"]');
    }

    // Spam 选项：优先按 Torn 下拉项 id（li#option-<Name>-<crimeID>）锚定，类名通配只做兜底
    get spamOptions() {
      const idMap = this.store.SPAM_ID_MAP || {};
      const items = [];
      document.querySelectorAll('li[id^="option-"]').forEach((li) => {
        const match = (li.id || '').match(/-(\d+)$/);
        if (match && idMap[match[1]]) {
          items.push(li);
        }
      });
      if (items.length > 0) {
        return items;
      }
      return Array.from(document.querySelectorAll('[class*="optionWithLevelRequirement___"]')).filter(
        (el) => el.closest('.dropdownList'),
      );
    }

    get virtualLists() {
      return document.querySelectorAll('[class*="virtualList___"]');
    }

    start() {
      if (this.started) {
        return;
      }
      const root = document.querySelector('.scamming-root');
      if (!root) {
        return;
      }
      this.started = true;
      this.observer.observe(root, { subtree: true, childList: true });
    }

    stop() {
      this.started = false;
      this.observer.disconnect();
    }

    onNewData() {
      this.start();
      for (const element of this.crimeOptions) {
        this._refreshCrimeOption(element);
      }
      for (const element of this.farmIcons) {
        this._refreshFarm(element);
      }
      for (const element of this.spamOptions) {
        this._refreshSpam(element);
      }
      for (const element of this.virtualLists) {
        if (!element.classList.contains('cm-sc-seen')) {
          element.classList.add('cm-sc-seen');
          this._refreshSettings(element);
        }
      }
      this._scheduleHealthCheck();
    }

    // 卡片内定位「邮箱元素 + 对应 target」：优先类名前缀；类名失效时按数据匹配（叶子元素文本 === target.email）
    _findTarget($crimeOption) {
      const targets = Object.values(this.store.data.targets);
      if (targets.length === 0) {
        return null;
      }
      const byEmail = new Map();
      for (const target of targets) {
        if (target.email) {
          byEmail.set(target.email, target);
        }
      }
      const $candidate = $crimeOption.find('[class*="email___"]').first();
      if ($candidate.length > 0) {
        const target = byEmail.get($candidate.text().trim());
        if (target) {
          return { $email: $candidate, target };
        }
      }
      let found = null;
      $crimeOption.find('*').each(function () {
        if (found || this.children.length > 0) {
          return;
        }
        const text = (this.textContent || '').trim();
        const target = byEmail.get(text);
        if (target) {
          found = { $email: $(this), target };
        }
      });
      return found;
    }

    _scheduleHealthCheck() {
      if (this.healthTimer) {
        return;
      }
      this.healthTimer = setTimeout(() => {
        this.healthTimer = 0;
        this._checkHealth();
      }, 3000);
    }

    // 结构自检：Torn 改版导致静默失效时，在控制台告警并在页头加 ⚠ 角标
    _checkHealth() {
      try {
        const cards = document.querySelectorAll('.crime-option');
        if (cards.length === 0) {
          return;
        }
        let targetCards = 0;
        let matchedCards = 0;
        let cellCards = 0;
        cards.forEach((card) => {
          if (!card.querySelector('.response-type-button')) {
            return;
          }
          targetCards++;
          const $card = $(card);
          if (this._findTarget($card)) {
            matchedCards++;
            if ($card.find('[class*="cell___"]').length >= 50) {
              cellCards++;
            }
          }
        });
        const problems = [];
        if (targetCards > 0 && matchedCards === 0) {
          problems.push(`发现 ${targetCards} 张目标卡但 0 张能按邮箱匹配到数据（email 关联失效，卡片结构可能已变）`);
        }
        if (matchedCards > 0 && cellCards < matchedCards) {
          problems.push(`有 ${matchedCards - cellCards} 张目标卡找不到 50 个格子（cell 选择器可能失效，刻度会缺失）`);
        }
        if (
          document.querySelectorAll('.cm-sc-settings').length === 0 &&
          document.querySelectorAll('[class*="virtualList___"]').length === 0
        ) {
          problems.push('页面上找不到 virtualList 容器，默认策略设置条无法插入（类名前缀可能已变）');
        }
        if (
          document.querySelectorAll('[class*="optionWithLevelRequirement___"]').length === 0 &&
          document.querySelectorAll('li[id^="option-"]').length === 0
        ) {
          problems.push('找不到垃圾邮件选项，Spam 计时器可能失效（下拉结构可能已变）');
        }
        if (problems.length > 0) {
          problems.forEach((msg) => warnOnce('health:' + msg, '自检: ' + msg));
          this._showHealthBadge(problems);
        }
      } catch {
        // ignore
      }
    }

    _showHealthBadge(problems) {
      try {
        let badge = document.getElementById('crime-morale-health');
        if (!badge) {
          badge = document.createElement('span');
          badge.id = 'crime-morale-health';
          badge.textContent = ' ⚠';
          badge.style.cssText = 'color:#e67e22;cursor:help;font-size:12px;margin-left:6px;';
          const header = document.querySelector('.crimes-app-header');
          (header || document.body).appendChild(badge);
        }
        badge.title = '[Crime Morale] 自检发现问题，部分功能可能失效（详见控制台）：\n' + problems.join('\n');
      } catch {
        // ignore
      }
    }

    _buildHintHtml(target, solution, lastSolution, showGriftNotice) {
      const actionText =
        {
          strong: 'Fast Fwd',
          soft: 'Soft Fwd',
          back: 'Back',
          capitalize: '$$$',
          abandon: 'Abandon',
          resolve: 'Resolve',
        }[solution.action] ?? 'N/A';
      const algo = target.algos?.[0];
      const algoText =
        {
          exp: 'Exp',
          merit: 'Decep',
          meritGrift: 'Grift',
        }[algo] ?? 'Score';
      const score = Math.floor(solution.value * 100);
      const scoreText = `${score}${algo === 'meritGrift' ? '%' : ''}`;
      let scoreColor = '';
      if (algo === 'meritGrift') {
        scoreColor = score < 30 ? 't-red' : score < 60 ? 't-yellow' : 't-green';
      } else {
        scoreColor = score < 30 ? 't-red' : score < 100 ? 't-yellow' : 't-green';
      }
      const scoreDiff = lastSolution ? score - Math.floor(lastSolution.value * 100) : 0;
      const scoreDiffColor = scoreDiff > 0 ? 't-green' : 't-red';
      const scoreDiffText = scoreDiff !== 0 ? `(${scoreDiff > 0 ? '+' : ''}${scoreDiff})` : '';
      let rspText = solution.multi > target.multiplierUsed ? 'Accel' : actionText;
      let rspColor = '';
      let fullRspText = solution.multi > 0 ? `(${target.multiplierUsed}/${solution.multi} + ${actionText})` : '';
      if (target.unsynced) {
        rspText = 'Unsynced';
        rspColor = 't-gray-c';
        fullRspText = fullRspText !== '' ? fullRspText : `(${actionText})`;
      }
      const $wrapper = $('<span class="cm-sc-info cm-sc-hint cm-sc-hint-content"></span>');
      if (showGriftNotice) {
        $wrapper.append(`<span><span class="cm-sc-algo">${algoText}</span></span>`);
        $wrapper.append('<span class="cm-sc-notice t-blue">Click to read about this strategy</span>');
        $wrapper.children('.cm-sc-notice').on('click', () => {
          const msg =
            'Warning: The "Grift Horse" strategy is highly aggressive and does NOT avoid critical failures. ' +
            'You may lose a significant amount of crime experience.\n\n' +
            'Click OK to proceed with this risky strategy, or Cancel to choose a safer alternative.';
          if (confirm(msg)) {
            this.store.setAlgoNoticeRead(algo);
            location.reload();
          }
        });
      } else {
        $wrapper.append(
          `<span><span class="cm-sc-algo">${algoText}</span>: <span class="${scoreColor}">${scoreText}</span><span class="${scoreDiffColor}">${scoreDiffText}</span></span>`,
        );
        $wrapper.append(
          `<span class="cm-sc-hint-action"><span class="${rspColor}">${rspText}</span> <span class="t-gray-c">${fullRspText}</span></span>`,
        );
      }
      $wrapper.append(`<span class="cm-sc-hint-button t-blue">Lv${target.level}</span>`);
      return $wrapper;
    }

    _refreshCrimeOption(element) {
      this._refreshTarget(element);
      this._refreshFarmButton(element);
    }

    _refreshTarget(element) {
      const $crimeOption = $(element);
      const matched = this._findTarget($crimeOption);
      if (!matched) {
        return;
      }
      const { $email, target } = matched;
      // clear old info elements
      const hasHint = $crimeOption.find('.cm-sc-hint-content').length > 0;
      $crimeOption.find('.cm-sc-info').remove();
      $email.parent().addClass('cm-sc-info-wrapper');
      $email.parent().children().addClass('cm-sc-orig-info');
      // hint
      const solution = target.solution;
      if (solution) {
        if (!hasHint) {
          $email.parent().removeClass('cm-sc-hint-hidden');
        }
        const algo = target.algos?.[0];
        const showGriftNotice = algo === 'meritGrift' && !this.store.data.algoNotice[algo];
        const actionAttr = showGriftNotice
          ? ''
          : solution.multi > target.multiplierUsed
          ? 'accelerate'
          : solution.action;
        $crimeOption.attr('data-cm-action', actionAttr);
        this._markActionButtons($crimeOption, actionAttr);
        $crimeOption.toggleClass('cm-sc-unsynced', !showGriftNotice && (target.unsynced ?? false));
        const lastSolution = this.store.lastSolutions[target.id];
        $email.parent().append(this._buildHintHtml(target, solution, lastSolution, showGriftNotice));
        $email.parent().append(`<span class="cm-sc-info cm-sc-orig-info cm-sc-hint-button t-blue">Hint</div>`);
        $crimeOption.find('.cm-sc-hint-button').on('click', () => {
          $email.parent().toggleClass('cm-sc-hint-hidden');
        });
        if (target.algos?.length > 1) {
          const $algo = $crimeOption.find('.cm-sc-algo');
          $algo.addClass('t-blue');
          $algo.addClass('cm-sc-active');
          $algo.on('click', () => {
            this.store.changeAlgo(target);
            this._refreshTarget(element);
          });
        }
      } else {
        $crimeOption.removeAttr('data-cm-action');
        this._markActionButtons($crimeOption, '');
        $email.parent().addClass('cm-sc-hint-hidden');
      }
      // lifetime
      const now = Math.floor(Date.now() / 1000);
      const lifetime = formatLifetime(target.expire - now);
      $email.before(`<span class="cm-sc-info ${lifetime.color}">${lifetime.text}</div>`);
      // scale
      const $cells = $crimeOption.find('[class*="cell___"]');
      if ($cells.length >= 50) {
        $cells.find('.cm-sc-scale').remove();
        // Ignore cells after the first 50, which are faded out soon
        for (let i = 0; i < 50; i++) {
          const dist = i - target.pip;
          const label = dist % 5 !== 0 || dist === 0 || dist < -5 ? '' : dist % 10 === 0 ? (dist / 10).toString() : "'";
          let $scale = $cells.eq(i).children('.cm-sc-scale');
          if ($scale.length === 0) {
            $scale = $('<div class="cm-sc-scale"></div>');
            $cells.eq(i).append($scale);
          }
          $scale.text(label);
        }
      }
      // multiplier
      const $accButton = $crimeOption.find('.response-type-button').eq(3);
      $accButton.find('.cm-sc-multiplier').remove();
      if (target.multiplierUsed > 0) {
        $accButton.append(`<div class="cm-sc-multiplier">${target.multiplierUsed}</div>`);
      }
    }

    // 给 5 个响应按钮打 data-cm-act 标记（替代原 CSS 的 :nth-child 结构假设）
    _markActionButtons($crimeOption, action) {
      const $buttons = $crimeOption.find('.response-type-button');
      $buttons.removeAttr('data-cm-act');
      if (!action) {
        return;
      }
      if (action === 'abandon') {
        $buttons.attr('data-cm-act', 'abandon');
        return;
      }
      const index = { strong: 0, soft: 1, back: 2, accelerate: 3, capitalize: 4 }[action];
      if (index !== undefined) {
        $buttons.eq(index).attr('data-cm-act', action);
      }
    }

    _refreshFarmButton(element) {
      const $element = $(element);
      if ($element.find('[class*="emailAddresses___"]').length === 0) {
        return;
      }
      $element.find('[class*="commitButtonSection___"] button').toggleClass('cm-sc-low-cash', this.store.cash < 10000);
    }

    _refreshFarm(element) {
      const $element = $(element);
      const label = $element.attr('aria-label') ?? '';
      const farm = Object.entries(this.store.data.farms).find(([type]) => label.toLowerCase().includes(type))?.[1];
      if (!farm) {
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      const lifetime = formatLifetime(farm.expire - now);
      $element.find('.cm-sc-farm-lifetime').remove();
      $element.append(`<div class="cm-sc-farm-lifetime ${lifetime.color}">${lifetime.text}</div>`);
    }

    _refreshSpam(element) {
      const $element = $(element);
      const $item = $element.is('li') ? $element : $element.closest('li[id^="option-"]');
      // 新版下拉结构：li#option-<Name>-<crimeID>，优先用 crimeID 精确定位；旧结构（选项直连文本节点）作为兜底
      const $subject = $item.length > 0 ? $item : $element;
      let spam;
      const idMatch = ($subject.attr('id') || '').match(/-(\d+)$/);
      if (idMatch) {
        spam = this.store.data.spams[idMatch[1]];
      }
      if (!spam) {
        const nameText = $subject.find('[class*="name___"]').first().text();
        const label = (
          nameText ||
          $subject.contents().filter((_, x) => x.nodeType === Node.TEXT_NODE).text() ||
          $subject.text()
        ).trim();
        spam = Object.entries(this.store.data.spams).find(([id]) =>
          label.toLowerCase().includes(this.store.SPAM_ID_MAP[id]),
        )?.[1];
      }
      $subject.addClass('cm-sc-spam-option');
      $subject.find('.cm-sc-spam-elapsed').remove();
      if (!spam || !spam.since || spam.depreciation) {
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      const elapsed = formatLifetime(now - spam.since);
      if (!spam.accurate) {
        elapsed.text = '> ' + elapsed.text;
      }
      if (elapsed.hours >= 24 * 8) {
        elapsed.text = '> 7d';
      }
      if (elapsed.hours >= 24 && elapsed.hours < 72) {
        elapsed.color = 't-green';
      }
      const $container = $subject.find('[class*="optionWithLevelRequirement___"]').first();
      ($container.length > 0 ? $container : $subject).append(
        `<div class="cm-sc-spam-elapsed ${elapsed.color}">${elapsed.text}</div>`,
      );
    }

    _refreshSettings(element) {
      const store = this.store;
      const defaultAlgo = store.data.defaultAlgo;
      const $settings = $(`<div class="cm-sc-settings">
        <span>Default Strategy:</span>
        <span class="cm-sc-algo-option t-blue" data-cm-value="exp">Exp</span>
        <span class="cm-sc-algo-option t-blue" data-cm-value="merit">Decepticon</span>
        <span class="cm-sc-algo-option t-blue" data-cm-value="meritGrift">Grift Horse</span>
      </div>`);
      $settings.children(`[data-cm-value="${defaultAlgo}"]`).addClass('cm-sc-active');
      $settings.children('.cm-sc-algo-option').on('click', function () {
        const $this = $(this);
        store.setDefaultAlgo($this.attr('data-cm-value'));
        $this.siblings().removeClass('cm-sc-active');
        $this.addClass('cm-sc-active');
      });
      // 组件重渲染后避免重复插入设置条
      const parent = element.parentElement;
      if (parent) {
        Array.from(parent.children).forEach((child) => {
          if (child !== element && child.classList.contains('cm-sc-settings')) {
            child.remove();
          }
        });
      }
      $settings.insertBefore(element);
    }
  }
  const scammingObserver = new ScammingObserver();

  async function checkScamming(crimeType, data) {
    if (crimeType !== '12') {
      scammingObserver.stop();
      return;
    }
    if (!data?.DB?.crimesByType) {
      warnOnce('schema', 'crimesData 响应缺少 DB.crimesByType，接口结构可能已变化');
    } else if (findDemMod(data) === undefined) {
      warnOnce('demMod', 'crimesData 响应里找不到 demMod，Morale 只能显示上次存储值');
    }
    scammingObserver.store.update(data);
    scammingObserver.onNewData();
  }

  let lastCrimeSig = '';
  let lastCrimeSigAt = 0;

  // 同一条 crimesData 响应的特征签名，用于 fetch 钩子与 tt-fetch/tt-xhr 二级入口之间去重
  function crimeDataSig(data) {
    try {
      const DB = data?.DB || {};
      const targets = DB.crimesByType?.targets;
      const first = Array.isArray(targets) && targets.length > 0 ? targets[0] : null;
      return [
        DB.time ?? '',
        Array.isArray(targets) ? targets.length : '',
        first?.subID ?? '',
        first?.pip ?? '',
        first?.turns ?? '',
        Object.keys(DB.crimesByType || {}).join('|'),
      ].join('~');
    } catch {
      return '';
    }
  }

  function inferCrimeType(urlStr, json) {
    try {
      const url = new URL(urlStr, location.origin);
      const typeID = url.searchParams.get('typeID');
      if (typeID) {
        return typeID;
      }
    } catch {
      // ignore
    }
    const crimesByType = json?.DB?.crimesByType;
    if (crimesByType && typeof crimesByType === 'object') {
      if (Array.isArray(crimesByType.targets) || crimesByType.farming || crimesByType.methods) {
        return '12';
      }
      if (crimesByType.properties) {
        return '7';
      }
    }
    return null;
  }

  async function onCrimeData(crimeType, data) {
    const sig = crimeDataSig(data);
    if (sig) {
      lastCrimeSig = sig;
      lastCrimeSigAt = Date.now();
    }
    await checkDemoralization(data);
    await checkBurglary(crimeType, data);
    await checkPickpocketing(crimeType);
    await checkScamming(crimeType, data);
  }

  // 二级数据入口：Torn 自身会在页面 window 上派发 tt-fetch / tt-xhr（detail 为 JSON 字符串，json 字段是解析后的响应）
  // fetch 钩子漏接（改用 XHR / Request 对象 / 参数结构变化）时仍能拿到 crimesData；同一响应靠签名去重
  function interceptTornEvents() {
    try {
      const targetWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
      const onTornEvent = (ev) => {
        try {
          let detail = ev && ev.detail;
          if (typeof detail === 'string') {
            detail = JSON.parse(detail);
          }
          if (!detail || typeof detail !== 'object') {
            return;
          }
          let json = detail.json;
          if ((!json || typeof json !== 'object') && typeof detail.text === 'string') {
            try {
              json = JSON.parse(detail.text);
            } catch {
              json = null;
            }
          }
          if ((!json || typeof json !== 'object') && detail.xhr && typeof detail.xhr.response === 'string') {
            try {
              json = JSON.parse(detail.xhr.response);
            } catch {
              json = null;
            }
          }
          if (!json || typeof json !== 'object' || !json.DB) {
            return;
          }
          const urlStr = (detail.fetch && detail.fetch.url) || (detail.xhr && detail.xhr.responseURL) || '';
          const looksCrimes =
            /sid=crimesData/i.test(urlStr) ||
            json.DB.crimesByType ||
            typeof json.DB.demMod === 'number';
          if (!looksCrimes) {
            return;
          }
          const crimeType = inferCrimeType(urlStr, json);
          if (!crimeType) {
            return;
          }
          const sig = crimeDataSig(json);
          if (sig && sig === lastCrimeSig && Date.now() - lastCrimeSigAt < 5000) {
            return;
          }
          onCrimeData(crimeType, json);
        } catch {
          // ignore
        }
      };
      targetWindow.addEventListener('tt-fetch', onTornEvent);
      targetWindow.addEventListener('tt-xhr', onTornEvent);
    } catch {
      // ignore
    }
  }

  function interceptFetch() {
    const targetWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const origFetch = targetWindow.fetch;
    targetWindow.fetch = async (...args) => {
      const rsp = await origFetch(...args);

      try {
        const url = new URL(args[0], location.origin);
        const params = new URLSearchParams(url.search);
        const reqBody = args[1]?.body;
        const crimeType = params.get('typeID') ?? reqBody?.get('typeID');
        if (url.pathname === '/page.php' && params.get('sid') === 'crimesData' && crimeType) {
          const clonedRsp = rsp.clone();
          await onCrimeData(crimeType, await clonedRsp.json());
        }
      } catch {
        // ignore
      }

      return rsp;
    };
  }

  function renderMorale() {
    const interval = setInterval(async function () {
      if (!$) {
        return; // JQuery is not loaded in TornPDA yet
      }
      const $container = $('.crimes-app-header');
      if ($container.length === 0) {
        return;
      }
      clearInterval(interval);
      $container.append(`<span>Morale: <span id="crime-morale-value">-</span>%</span>`);
      const morale = parseInt(await getValue(STORAGE_MORALE));
      if (!isNaN(morale)) {
        updateMorale(morale);
      }
      // Show hidden debug button on double-click
      let lastClick = 0; // dblclick event doesn't work well on mobile
      $('#crime-morale-value')
        .parent()
        .on('click', function () {
          if (Date.now() - lastClick > 1000) {
            lastClick = Date.now();
            return;
          }
          const data = {
            morale: getValue(STORAGE_MORALE),
            burglary: getValue('burglary'),
            scamming: getValue('scamming'),
          };
          const export_uri = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(data))}`;
          $(this).replaceWith(`<a download="crime-morale-debug.json" href="${export_uri}"
            class="torn-btn" style="display:inline-block;">Export Debug Data</a>`);
        });
    }, 500);
  }

  function updateMorale(morale) {
    $('#crime-morale-value').text(morale.toString());
  }

  function renderStyle() {
    addStyle(`
      .cm-bg-lifetime {
        position: absolute;
        top: 0;
        right: 0;
        padding: 2px;
        background: var(--default-bg-panel-color);
        border: 1px solid darkgray;
      }
      .cm-bg-favor {
        position: absolute;
        right: 0;
        bottom: 0;
        background: #fffc;
        height: 20px;
        width: 20px;
        font-size: 20px;
        line-height: 1;
        cursor: pointer;
        pointer-events: auto !important;
      }
      .cm-bg-favor:after {
        content: '\u2606';
        display: block;
        width: 100%;
        height: 100%;
        text-align: center;
      }
      .cm-bg-favor.cm-bg-active:after {
        content: '\u2605';
        color: orange;
      }

      :root {
        --cm-pp-level-1: #37b24d;
        --cm-pp-level-2: #95af14;
        --cm-pp-level-3: #f4cc00;
        --cm-pp-level-4: #fa9201;
        --cm-pp-level-5: #e01111;
        --cm-pp-level-6: #a016eb;
        --cm-pp-filter-level-1: brightness(0) saturate(100%) invert(61%) sepia(11%) saturate(2432%) hue-rotate(79deg) brightness(91%) contrast(96%);
        --cm-pp-filter-level-2: brightness(0) saturate(100%) invert(62%) sepia(80%) saturate(2102%) hue-rotate(32deg) brightness(99%) contrast(84%);
        --cm-pp-filter-level-3: brightness(0) saturate(100%) invert(71%) sepia(53%) saturate(1820%) hue-rotate(9deg) brightness(107%) contrast(102%);
        --cm-pp-filter-level-4: brightness(0) saturate(100%) invert(61%) sepia(62%) saturate(1582%) hue-rotate(356deg) brightness(94%) contrast(108%);
        --cm-pp-filter-level-5: brightness(0) saturate(100%) invert(12%) sepia(72%) saturate(5597%) hue-rotate(354deg) brightness(105%) contrast(101%);
        --cm-pp-filter-level-6: brightness(0) saturate(100%) invert(26%) sepia(84%) saturate(4389%) hue-rotate(271deg) brightness(86%) contrast(119%);
      }
      @keyframes cm-fade-out {
        from {
          opacity: 1;
        }
        to {
          opacity: 0;
          visibility: hidden;
        }
      }
      .cm-overlay {
        position: relative;
      }
      .cm-overlay:after {
        content: '';
        position: absolute;
        background: repeating-linear-gradient(135deg, #2223, #2223 70px, #0003 70px, #0003 80px);
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        z-index: 900000;
      }
      .cm-overlay-fade:after {
        animation-name: cm-fade-out;
        animation-duration: 0.2s;
        animation-timing-function: ease-in;
        animation-fill-mode: forwards;
        animation-delay: 0.4s
      }
      .cm-pp-level-1 {
        color: var(--cm-pp-level-1);
      }
      .cm-pp-level-2 {
        color: var(--cm-pp-level-2);
      }
      .cm-pp-level-3 {
        color: var(--cm-pp-level-3);
      }
      .cm-pp-level-4 {
        color: var(--cm-pp-level-4);
      }
      .cm-pp-level-5 {
        color: var(--cm-pp-level-5);
      }
      .cm-pp-level-6 {
        color: var(--cm-pp-level-6);
      }
      .cm-pp-level-1 [class*=timerCircle___] [class*=icon___] {
        filter: var(--cm-pp-filter-level-1);
      }
      .cm-pp-level-2 [class*=timerCircle___] [class*=icon___] {
        filter: var(--cm-pp-filter-level-2);
      }
      .cm-pp-level-3 [class*=timerCircle___] [class*=icon___] {
        filter: var(--cm-pp-filter-level-3);
      }
      .cm-pp-level-4 [class*=timerCircle___] [class*=icon___] {
        filter: var(--cm-pp-filter-level-4);
      }
      .cm-pp-level-5 [class*=timerCircle___] [class*=icon___] {
        filter: var(--cm-pp-filter-level-5);
      }
      .cm-pp-level-6 [class*=timerCircle___] [class*=icon___] {
        filter: var(--cm-pp-filter-level-6);
      }
      .cm-pp-level-1 [class*=timerCircle___] .CircularProgressbar-path {
        stroke: var(--cm-pp-level-1) !important;
      }
      .cm-pp-level-2 [class*=timerCircle___] .CircularProgressbar-path {
        stroke: var(--cm-pp-level-2) !important;
      }
      .cm-pp-level-3 [class*=timerCircle___] .CircularProgressbar-path {
        stroke: var(--cm-pp-level-3) !important;
      }
      .cm-pp-level-4 [class*=timerCircle___] .CircularProgressbar-path {
        stroke: var(--cm-pp-level-4) !important;
      }
      .cm-pp-level-5 [class*=timerCircle___] .CircularProgressbar-path {
        stroke: var(--cm-pp-level-5) !important;
      }
      .cm-pp-level-6 [class*=timerCircle___] .CircularProgressbar-path {
        stroke: var(--cm-pp-level-6) !important;
      }
      .cm-pp-level-1 [class*=commitButton___] {
        border: 2px solid var(--cm-pp-level-1);
      }
      .cm-pp-level-2 [class*=commitButton___] {
        border: 2px solid var(--cm-pp-level-2);
      }
      .cm-pp-level-3 [class*=commitButton___] {
        border: 2px solid var(--cm-pp-level-3);
      }
      .cm-pp-level-4 [class*=commitButton___] {
        border: 2px solid var(--cm-pp-level-4);
      }
      .cm-pp-level-5 [class*=commitButton___] {
        border: 2px solid var(--cm-pp-level-5);
      }
      .cm-pp-best-build:not(.crime-option-locked) [class*=physicalProps___]:before {
        content: '\u2713 ';
        font-weight: bold;
        color: var(--cm-pp-level-2);
      }

      .cm-sc-info {
        transform: translateY(1px);
      }
      .cm-sc-notice,
      .cm-sc-hint-button {
        cursor: pointer;
      }
      .cm-sc-info-wrapper.cm-sc-hint-hidden > .cm-sc-hint,
      .cm-sc-info-wrapper:not(.cm-sc-hint-hidden) > .cm-sc-orig-info {
        display: none;
      }
      .cm-sc-hint-content {
        display: flex;
        justify-content: space-between;
        flex-grow: 1;
        gap: 5px;
        white-space: nowrap;
        overflow: hidden;
      }
      .cm-sc-notice,
      .cm-sc-hint-action {
        flex-shrink: 1;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cm-sc-seen .response-type-button[data-cm-act=strong]:after,
      .cm-sc-seen .response-type-button[data-cm-act=soft]:after,
      .cm-sc-seen .response-type-button[data-cm-act=back]:after,
      .cm-sc-seen .response-type-button[data-cm-act=accelerate]:after,
      .cm-sc-seen .response-type-button[data-cm-act=capitalize]:after {
        content: '\u2713';
        color: var(--crimes-green-color);
        position: absolute;
        top: 0;
        right: 0;
        font-size: 12px;
        font-weight: bolder;
        line-height: 1;
        z-index: 999;
      }
      .cm-sc-seen.cm-sc-unsynced .response-type-button[data-cm-act=strong]:after,
      .cm-sc-seen.cm-sc-unsynced .response-type-button[data-cm-act=soft]:after,
      .cm-sc-seen.cm-sc-unsynced .response-type-button[data-cm-act=back]:after,
      .cm-sc-seen.cm-sc-unsynced .response-type-button[data-cm-act=accelerate]:after,
      .cm-sc-seen.cm-sc-unsynced .response-type-button[data-cm-act=capitalize]:after {
        content: '?';
      }
      .cm-sc-seen .response-type-button[data-cm-act=abandon]:after {
        content: '\u2715';
        color: var(--crimes-stats-criticalFails-color);
        position: absolute;
        top: 0;
        right: 0;
        font-size: 12px;
        font-weight: bolder;
        line-height: 1;
        z-index: 999;
      }
      .cm-sc-scale {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: calc(100% + 10px);
        line-height: 1;
        font-size: 8px;
        display: flex;
        align-items: flex-end;
        justify-content: center;
      }
      .cm-sc-multiplier {
        position: absolute;
        bottom: 0;
        right: 0;
        color: var(--crimes-baseText-color);
        text-align: right;
        font-size: 10px;
        line-height: 1;
      }
      .cm-sc-farm-lifetime {
        padding-top: 2px;
        text-align: center;
      }
      .cm-sc-spam-option [class*="levelLabel___"],
      .cm-sc-spam-option [class*="separator___"] {
        display: none;
      }
      .cm-sc-spam-elapsed {
        position: absolute;
        right: -5px;
      }
      .cm-sc-settings {
        height: 40px;
        width: 100%;
        background: var(--default-bg-panel-color););
        border-bottom: 1px solid var(--crimes-crimeOption-borderBottomColor);
        padding-left: 10px;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 20px;
      }
      .cm-sc-algo-option {
        cursor: pointer;
        line-height: 1.5;
        border-top: 2px solid #0000;
        border-bottom: 2px solid #0000;
      }
      .cm-sc-algo-option.cm-sc-active {
        border-bottom-color: var(--default-blue-color);
      }
      .cm-sc-algo.cm-sc-active {
        cursor: pointer;
      }
      .cm-sc-algo.cm-sc-active:before {
        content: '\u21bb ';
      }
      .cm-sc-low-cash:after {
        content: 'Low Cash';
        color: var(--default-red-color);
        position: absolute;
        width: 100%;
        left: 0;
        top: calc(100% - 4px);
        line-height: 1;
        font-size: 12px;
      }
    `);
  }

  interceptFetch();
  interceptTornEvents();
  renderMorale();

  if (document.readyState === 'loading') {
    document.addEventListener('readystatechange', () => {
      if (document.readyState === 'interactive') {
        renderStyle();
      }
    });
  } else {
    renderStyle();
  }
})();