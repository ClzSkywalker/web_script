// ==UserScript==
// @name         Baphomet's Company Manager
// @namespace    baphomet.torn.companymanager
// @version      1.3.0
// @description  Torn City company helper: employee job-stat fit ratings, best-role advice, optimal reshuffle plan, training tracker, balanced stock-order autofill.
// @author       Baphomet
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @connect      api.torn.com
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @run-at       document-end
// @downloadURL https://update.greasyfork.org/scripts/601297/Baphomet%27s%20Company%20Manager.user.js
// @updateURL https://update.greasyfork.org/scripts/601297/Baphomet%27s%20Company%20Manager.meta.js
// ==/UserScript==

/*
 * RULES NOTE: this script is read-only + quality-of-life. It only reads the official Torn API
 * and fills form fields. It NEVER clicks Buy / Train / Hire / Fire for you. You press every button yourself.
 * API key: a "Limited Access" key of the company DIRECTOR is required. The key is stored only in your
 * userscript manager storage and is sent only to api.torn.com.
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Config                                                              */
  /* ------------------------------------------------------------------ */
  const NS = 'bcm_';
  const AUTO_REFRESH_MS = 10 * 60 * 1000;       // auto refresh on page load if data older than this
  const POS_CACHE_MS = 24 * 3600 * 1000;        // position requirements cache
  const RATIO = { SUFFICIENT: 1.0, GOOD: 1.25, EXCELLENT: 2.0, OVERQUALIFIED: 3.5 };
  const STAT_KEY = { MAN: 'manual_labor', INT: 'intelligence', END: 'endurance' };

  /* ------------------------------------------------------------------ */
  /* Storage helpers                                                     */
  /* ------------------------------------------------------------------ */
  const store = {
    get(k, d) {
      try {
        const v = GM_getValue(NS + k);
        return v === undefined ? d : v;
      } catch (e) {
        try { const v = localStorage.getItem(NS + k); return v ? JSON.parse(v) : d; } catch (_) { return d; }
      }
    },
    set(k, v) {
      try { GM_setValue(NS + k, v); }
      catch (e) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch (_) { /* ignore */ } }
    },
  };

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */
  const S = {
    data: store.get('data', null),       // last fetched company data
    positions: store.get('positions', null), // {ts, typeId, map}
    trains: store.get('trains', {}),     // {empId: {ts, n, src}}
    snap: store.get('snap', {}),         // {empId: {ts, MAN, INT, END}}
    tab: 'employees',
    open: null,
    sort: 'attention',
    stockPlan: {},
    stockOpts: store.get('stockOpts', { budget: 0, maxUnits: 0, mode: 'demand' }),
    busy: false,
    msg: '',
  };

  /* ------------------------------------------------------------------ */
  /* Utilities                                                           */
  /* ------------------------------------------------------------------ */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n || 0).toLocaleString('en-US');
  const money = (n) => '$' + num(Math.round(n));
  const kfmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'm' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'k' : String(n));
  function ago(ts) {
    if (!ts) return 'never';
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 3600) return Math.max(1, Math.floor(s / 60)) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  }

  /* ------------------------------------------------------------------ */
  /* Torn API                                                            */
  /* ------------------------------------------------------------------ */
  function httpGetJson(url) {
    return new Promise((resolve, reject) => {
      const viaFetch = () => fetch(url).then((r) => r.json()).then(resolve, reject);
      if (typeof GM_xmlhttpRequest === 'function') {
        try {
          GM_xmlhttpRequest({
            method: 'GET', url, timeout: 20000,
            onload: (r) => { try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(new Error('Bad JSON from API')); } },
            onerror: () => viaFetch(), ontimeout: () => reject(new Error('API timeout')),
          });
          return;
        } catch (e) { /* fall through */ }
      }
      viaFetch();
    });
  }

  async function api(path, selections, extra = '') {
    const key = store.get('key', '');
    if (!key) throw new Error('No API key set (Settings tab).');
    const url = `https://api.torn.com/${path}/?selections=${selections}${extra}&key=${encodeURIComponent(key)}&comment=BaphometCM`;
    const j = await httpGetJson(url);
    if (j && j.error) throw new Error(`API error ${j.error.code}: ${j.error.error}`);
    return j;
  }

  function normPositions(typeObj) {
    const out = {};
    const P = (typeObj && typeObj.positions) || {};
    for (const [name, p] of Object.entries(P)) {
      const req = { MAN: +p.man_required || 0, INT: +p.int_required || 0, END: +p.end_required || 0 };
      const gain = { MAN: +p.man_gain || 0, INT: +p.int_gain || 0, END: +p.end_gain || 0 };
      const keys = Object.keys(req).filter((k) => req[k] > 0).sort((a, b) => req[b] - req[a]);
      if (!keys.length) continue; // Director etc.
      out[name] = { name, req, gain, keys, weight: keys.reduce((s, k) => s + req[k], 0) };
    }
    return out;
  }

  async function loadPositions(typeId, force) {
    const c = S.positions;
    if (!force && c && c.typeId === typeId && Date.now() - c.ts < POS_CACHE_MS && Object.keys(c.map || {}).length) return c.map;
    const j = await api('torn', 'companies');
    const t = j.companies && (j.companies[typeId] || j.companies[String(typeId)]);
    const map = normPositions(t);
    S.positions = { ts: Date.now(), typeId, map };
    store.set('positions', S.positions);
    return map;
  }

  async function refresh(force) {
    if (S.busy) return;
    S.busy = true; S.msg = 'Refreshing…'; render();
    try {
      const settle = async (sel) => { try { return await api('company', sel); } catch (e) { return { __err: e.message }; } };
      const [prof, emps, stock, det, news] = await Promise.all(['profile', 'employees', 'stock', 'detailed', 'news'].map(settle));
      if (prof.__err && emps.__err) throw new Error(prof.__err);

      const company = (prof.company) || {};
      const typeId = company.company_type;
      let positions = {};
      try { positions = await loadPositions(typeId, force); } catch (e) { S.msg = 'Positions: ' + e.message; }

      const now = Math.floor(Date.now() / 1000);
      const E = {};
      const rawE = emps.company_employees || {};
      for (const [id, e] of Object.entries(rawE)) {
        E[id] = {
          id, name: e.name, position: e.position, days: e.days_in_company, wage: e.wage,
          st: { MAN: +e.manual_labor || 0, INT: +e.intelligence || 0, END: +e.endurance || 0 },
          lastAction: e.last_action && (e.last_action.relative || e.last_action.status) || '',
        };
      }

      detectTraining(E, positions, now, news);

      const st = {};
      for (const [name, s] of Object.entries(stock.company_stock || {})) {
        st[name] = { name, cost: +s.cost || 0, rrp: +s.rrp || 0, price: +s.price || 0, inStock: +s.in_stock || 0, onOrder: +s.on_order || 0, sold: +s.sold_amount || 0, soldWorth: +s.sold_worth || 0 };
      }
      const d = det.company_detailed || {};
      S.data = {
        ts: Date.now(), typeId,
        company: { name: company.name, rating: company.rating, type: company.company_type },
        emps: E, stock: st,
        trainsAvail: d.trains_available,
        errors: [prof.__err, emps.__err, stock.__err, det.__err, news.__err].filter(Boolean),
      };
      store.set('data', S.data);
      S.msg = S.data.errors.length ? 'Partial data: ' + S.data.errors.join(' | ') : 'Updated ' + new Date().toLocaleTimeString();
      if (!Object.keys(S.stockPlan).length) S.stockPlan = {};
    } catch (e) {
      S.msg = 'Error: ' + e.message;
    }
    S.busy = false; render(); decoratePage();
  }

  /* ------------------------------------------------------------------ */
  /* Working-stat maths                                                  */
  /* ------------------------------------------------------------------ */
  // Official wiki formula, per required stat
  const effStat = (stat, req) =>
    !req ? 0 : Math.floor(Math.min(45, (45 / req) * stat) + Math.max(0, 5 * Math.log2((stat || 1e-9) / req)));

  function evalFit(e, pos) {
    let eff = 0, ratio = Infinity, capped = 0, bonus = 0;
    const parts = [];
    for (const k of pos.keys) {
      const s = e.st[k], r = pos.req[k];
      const ef = effStat(s, r);
      eff += ef; ratio = Math.min(ratio, s / r);
      capped += Math.min(45, (45 / r) * s);
      bonus += Math.min(10, Math.max(0, 5 * Math.log2((s || 1e-9) / r)));
      parts.push({ k, s, r, ratio: s / r, ef });
    }
    return { eff, ratio, score: capped + 0.5 * bonus, parts };
  }

  function rate(ratio) {
    if (ratio >= RATIO.EXCELLENT) return { c: 'exc', t: 'Excellent' };
    if (ratio >= RATIO.GOOD) return { c: 'good', t: 'Good' };
    if (ratio >= RATIO.SUFFICIENT) return { c: 'suf', t: 'Sufficient' };
    return { c: 'bad', t: 'Insufficient' };
  }

  // Best single role for an employee: highest-requirement position he fully meets; otherwise closest fit.
  function bestRole(e, P) {
    const list = Object.values(P).map((p) => ({ p, f: evalFit(e, p) }));
    if (!list.length) return null;
    const meeting = list.filter((x) => x.f.ratio >= RATIO.SUFFICIENT);
    if (meeting.length) return meeting.sort((a, b) => b.p.weight - a.p.weight)[0];
    return list.sort((a, b) => b.f.score - a.f.score)[0];
  }

  function analyze(e, P) {
    const cur = P[e.position] ? { p: P[e.position], f: evalFit(e, P[e.position]) } : null;
    const best = bestRole(e, P);
    let keep = true, note = '';
    if (!cur) { keep = false; note = 'Unknown/unassigned position'; }
    else if (best && best.p.name !== cur.p.name) {
      const better = cur.f.ratio < RATIO.SUFFICIENT
        ? best.f.score > cur.f.score + 2
        : best.p.weight > cur.p.weight * 1.1;
      if (better) { keep = false; note = cur.f.ratio < RATIO.SUFFICIENT ? 'Under the requirements here' : cur.f.ratio >= RATIO.OVERQUALIFIED ? 'Overqualified — wasted potential' : 'Can handle a more demanding role'; }
    }
    return { cur, best, keep, note, rating: cur ? rate(cur.f.ratio) : { c: 'bad', t: 'N/A' } };
  }

  // Optimal reshuffle keeping the current set of slots (Hungarian algorithm)
  function hungarian(cost) {
    const n = cost.length, u = Array(n + 1).fill(0), v = Array(n + 1).fill(0), p = Array(n + 1).fill(0), way = Array(n + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      p[0] = i; let j0 = 0;
      const minv = Array(n + 1).fill(Infinity), used = Array(n + 1).fill(false);
      do {
        used[j0] = true; const i0 = p[j0]; let delta = Infinity, j1 = 0;
        for (let j = 1; j <= n; j++) if (!used[j]) {
          const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
          if (minv[j] < delta) { delta = minv[j]; j1 = j; }
        }
        for (let j = 0; j <= n; j++) { if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta; }
        j0 = j1;
      } while (p[j0] !== 0);
      do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    const ans = Array(n);
    for (let j = 1; j <= n; j++) ans[p[j] - 1] = j - 1;
    return ans;
  }

  function reshufflePlan(P) {
    const E = Object.values(S.data.emps).filter((e) => P[e.position]);
    if (E.length < 2) return null;
    const slots = E.map((e) => e.position);
    const cost = E.map((e) => slots.map((s) => -(evalFit(e, P[s]).score + (e.position === s ? 1 : 0))));
    const ans = hungarian(cost);
    let effBefore = 0, effAfter = 0; const moves = [];
    E.forEach((e, i) => {
      const np = slots[ans[i]];
      effBefore += evalFit(e, P[e.position]).eff;
      effAfter += evalFit(e, P[np]).eff;
      if (np !== e.position) moves.push({ e, from: e.position, to: np, rating: rate(evalFit(e, P[np]).ratio) });
    });
    return { moves, effBefore, effAfter, n: E.length };
  }

  /* ------------------------------------------------------------------ */
  /* Training tracker                                                    */
  /* ------------------------------------------------------------------ */
  function utcMidnightsBetween(t0, t1) {
    return Math.max(0, Math.floor(t1 / 86400) - Math.floor(t0 / 86400));
  }

  function detectTraining(E, P, now, newsRes) {
    // 1) Company news (authoritative when the log mentions training and links the employee)
    try {
      const news = (newsRes && newsRes.news) || {};
      for (const n of Object.values(news)) {
        const txt = String(n.news || '');
        if (!/train/i.test(txt)) continue;
        const ids = [...txt.matchAll(/XID=(\d+)/g)].map((m) => m[1]).filter((id) => E[id]);
        const ts = n.timestamp || 0;
        ids.forEach((id) => {
          const t = S.trains[id];
          if (!t || ts > t.ts) S.trains[id] = { ts, n: 1, src: 'news' };
        });
      }
    } catch (_) { /* ignore */ }

    // 2) Snapshot diff estimate (fallback)
    for (const [id, e] of Object.entries(E)) {
      const prev = S.snap[id];
      const pos = P[e.position];
      if (prev && pos) {
        const kp = pos.keys[0], ks = pos.keys[1];
        const dP = e.st[kp] - prev[kp];
        const dS = ks ? e.st[ks] - prev[ks] : 0;
        const rollovers = utcMidnightsBetween(prev.ts, now);
        const base = dP - (pos.gain[kp] || 0) * rollovers;
        const n = Math.floor(base / 50 + 0.15);
        if (n >= 1 && (ks ? dS >= 20 : true)) {
          const t = S.trains[id];
          if (!t || now > t.ts + 30) S.trains[id] = { ts: now, n, src: 'est' };
        }
      }
      S.snap[id] = { ts: now, MAN: e.st.MAN, INT: e.st.INT, END: e.st.END };
    }
    // drop ex-employees
    for (const id of Object.keys(S.trains)) if (!E[id]) delete S.trains[id];
    for (const id of Object.keys(S.snap)) if (!E[id]) delete S.snap[id];
    store.set('trains', S.trains); store.set('snap', S.snap);
  }

  function trainGain(e, pos) {
    const before = evalFit(e, pos).eff;
    const st = { ...e.st };
    st[pos.keys[0]] += 50; if (pos.keys[1]) st[pos.keys[1]] += 25;
    return evalFit({ st }, pos).eff - before;
  }

  /* ------------------------------------------------------------------ */
  /* Balanced stock planner                                              */
  /* ------------------------------------------------------------------ */
  function planStock(items, budget, maxUnits, mode) {
    const list = Object.values(items).filter((i) => i.cost > 0);
    if (!list.length) return {};
    const w = (i) => (mode === 'demand' ? Math.max(i.sold, 1) : 1);
    const qtyAt = (T) => Object.fromEntries(list.map((i) => [i.name, Math.max(0, Math.floor(T * w(i) - (i.inStock + i.onOrder)))]));
    const totals = (q) => list.reduce((a, i) => { a.cost += q[i.name] * i.cost; a.units += q[i.name]; return a; }, { cost: 0, units: 0 });
    const ok = (q) => { const t = totals(q); return (!budget || t.cost <= budget) && (!maxUnits || t.units <= maxUnits); };
    let lo = 0, hi = 1;
    while (ok(qtyAt(hi)) && hi < 1e9) hi *= 2;
    for (let it = 0; it < 60; it++) { const mid = (lo + hi) / 2; ok(qtyAt(mid)) ? (lo = mid) : (hi = mid); }
    const q = qtyAt(lo);
    // spend leftovers one unit at a time on the lowest relative level
    for (let guard = 0; guard < 5000; guard++) {
      const t = totals(q);
      const cand = list
        .filter((i) => (!budget || t.cost + i.cost <= budget) && (!maxUnits || t.units + 1 <= maxUnits))
        .sort((a, b) => (a.inStock + a.onOrder + q[a.name]) / w(a) - (b.inStock + b.onOrder + q[b.name]) / w(b));
      if (!cand.length) break;
      q[cand[0].name]++;
    }
    return q;
  }

  function setNative(el, val) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, String(val));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  function findInputForItem(name) {
    const low = name.toLowerCase();
    const cands = [...document.querySelectorAll('li, tr, div')]
      .filter((e) => !e.closest('#bcm-root') && e.textContent.toLowerCase().includes(low) && e.textContent.length < 600)
      .sort((a, b) => a.textContent.length - b.textContent.length);
    for (const c of cands) {
      const inputs = c.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])');
      if (inputs.length === 1) return inputs[0];
    }
    return null;
  }

  function applyStockToPage() {
    const missed = []; let filled = 0;
    for (const [name, q] of Object.entries(S.stockPlan)) {
      if (!q) continue;
      const el = findInputForItem(name);
      if (el) { setNative(el, q); filled++; } else missed.push(name);
    }
    S.msg = `Filled ${filled} field(s).` + (missed.length ? ` Not found on this page: ${missed.join(', ')}. Open the Stock/Order tab of the company first.` : ' Review and press Torn\'s own order button.');
    render();
  }

  /* ------------------------------------------------------------------ */
  /* UI                                                                  */
  /* ------------------------------------------------------------------ */
  const CSS = `
  #bcm-root,#bcm-root *{box-sizing:border-box}
  #bcm-root{position:fixed;left:6px;top:35%;z-index:2147483000;font:12px/1.4 Arial,sans-serif;color:#f1f1f1}
  #bcm-root div,#bcm-root span,#bcm-root td,#bcm-root th,#bcm-root b,#bcm-root li,#bcm-root ul,#bcm-root small,#bcm-root label,#bcm-root table{color:#f1f1f1}
  #bcm-launch{cursor:grab;touch-action:none;user-select:none;box-shadow:0 0 8px #8b1a2b;background:#2b0f14;color:#fff !important;border:1px solid #c0344a;border-radius:6px;padding:6px 10px;font-weight:bold;max-width:300px;text-align:left}
  #bcm-launch small{display:block;font-weight:normal;color:#e8c8cc !important;font-size:10px}
  #bcm-panel{position:fixed;left:60px;top:60px;width:660px;height:520px;min-width:320px;min-height:220px;max-width:98vw;max-height:98vh;overflow:auto;resize:both;background:#171717;border:1px solid #c0344a;border-radius:8px;box-shadow:0 8px 30px #000c}
  #bcm-panel[hidden]{display:none}
  .bcm-head{cursor:move;touch-action:none;user-select:none;display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:#3a121a;position:sticky;top:0;z-index:2}
  #bcm-root .bcm-head b{font-size:13px;color:#ffd0d6}
  .bcm-strip{padding:6px 10px;background:#241a1c;border-bottom:1px solid #4a2229;position:sticky;top:36px;z-index:2}
  .bcm-tabs{display:flex;gap:4px;padding:6px 10px;background:#101010}
  #bcm-root button.bcm-btn,#bcm-root .bcm-tabs button{background:#2e2e2e;color:#fff !important;border:1px solid #666;border-radius:4px;padding:3px 8px;cursor:pointer;font-size:12px}
  #bcm-root .bcm-tabs button.on,#bcm-root button.bcm-btn.pri{background:#a3213a;border-color:#e0566a}
  #bcm-body{padding:8px 10px}
  .bcm-tbl{width:100%;border-collapse:collapse}
  #bcm-root .bcm-tbl th{text-align:left;color:#c4c4c4;font-weight:bold;border-bottom:1px solid #444;padding:4px}
  #bcm-root .bcm-tbl td{padding:4px;border-bottom:1px solid #2c2c2c;vertical-align:top}
  .bcm-tbl tr.row{cursor:pointer}.bcm-tbl tr.row:hover{background:#262626}
  .chip{display:inline-block;border-radius:10px;padding:1px 8px;font-size:11px;font-weight:bold;color:#fff !important;text-shadow:0 1px 1px #000a;white-space:nowrap}
  .chip.bad{background:#c8334b}.chip.suf{background:#a87400}.chip.good{background:#1f8a43}.chip.exc{background:#2467c4}
  .bcm-badge{margin-left:5px;cursor:pointer;font-size:10px;vertical-align:middle}
  #bcm-root .bcm-box{background:#212121;border:1px solid #444;border-radius:6px;padding:6px 8px;margin:6px 0}
  #bcm-root .bcm-dim{color:#b8b8b8}#bcm-root .bcm-ok{color:#86e39a}#bcm-root .bcm-warn{color:#ffcc6b}
  #bcm-root .bcm-best{text-align:right;white-space:nowrap}
  #bcm-root input.bcm-in,#bcm-root select.bcm-in{background:#0c0c0c;color:#fff !important;border:1px solid #777;border-radius:3px;padding:2px 4px;width:90px}
  #bcm-root select.bcm-in option{background:#1b1b1b;color:#fff}
  `;



  /* ------------------------------------------------------------------ */
  /* Layout: draggable launcher + draggable / resizable panel            */
  /* ------------------------------------------------------------------ */
  const clamp = (v, min, max) => Math.min(Math.max(v, min), Math.max(min, max));
  const loadLayout = () => store.get('layout', {}) || {};
  const saveLayout = (patch) => store.set('layout', Object.assign(loadLayout(), patch));

  function placeRoot(x, y) {
    const r = document.getElementById('bcm-root'), L = document.getElementById('bcm-launch');
    const w = L.offsetWidth || 90, h = L.offsetHeight || 30;
    x = clamp(x, 0, innerWidth - w); y = clamp(y, 0, innerHeight - h);
    r.style.left = x + 'px'; r.style.top = y + 'px';
    return { x, y };
  }

  function placePanel(x, y) {
    const p = document.getElementById('bcm-panel');
    const w = p.offsetWidth || 660;
    x = clamp(x, 0, innerWidth - Math.min(w, innerWidth));
    y = clamp(y, 0, innerHeight - 40);
    p.style.left = x + 'px'; p.style.top = y + 'px';
    return { x, y };
  }

  function applyLayout() {
    const l = loadLayout(), p = document.getElementById('bcm-panel'), r = document.getElementById('bcm-root');
    if (!p) return;
    p.style.width = clamp((l.size && l.size.w) || 660, 320, innerWidth - 8) + 'px';
    p.style.height = clamp((l.size && l.size.h) || 520, 220, innerHeight - 8) + 'px';
    const pp = l.panel || { x: r.offsetLeft, y: r.offsetTop + 44 };
    placePanel(pp.x, pp.y);
  }

  function makeDrag(handle, onStart, onMove, onEnd, ignoreSel) {
    handle.addEventListener('pointerdown', (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      if (ignoreSel && ev.target.closest(ignoreSel)) return;
      const sx = ev.clientX, sy = ev.clientY, origin = onStart();
      let moved = false;
      try { handle.setPointerCapture(ev.pointerId); } catch (_) { /* ignore */ }
      const mv = (e) => {
        const dx = e.clientX - sx, dy = e.clientY - sy;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        moved = true; onMove(origin.x + dx, origin.y + dy);
      };
      const up = (e) => {
        handle.removeEventListener('pointermove', mv);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        try { handle.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        onEnd(moved);
      };
      handle.addEventListener('pointermove', mv);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }

  function initLayout(root) {
    const p = root.querySelector('#bcm-panel'), L = root.querySelector('#bcm-launch'), head = root.querySelector('.bcm-head');
    const l = loadLayout();
    if (l.root) placeRoot(l.root.x, l.root.y);

    makeDrag(L, () => ({ x: root.offsetLeft, y: root.offsetTop }), placeRoot,
      (moved) => { if (moved) { saveLayout({ root: { x: root.offsetLeft, y: root.offsetTop } }); S.justDragged = true; setTimeout(() => { S.justDragged = false; }, 80); } });

    makeDrag(head, () => { const b = p.getBoundingClientRect(); return { x: b.left, y: b.top }; }, placePanel,
      (moved) => { if (moved) { const b = p.getBoundingClientRect(); saveLayout({ panel: { x: b.left, y: b.top } }); } }, 'button');

    let t = null;
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        if (p.hidden) return;
        clearTimeout(t);
        t = setTimeout(() => { saveLayout({ size: { w: p.offsetWidth, h: p.offsetHeight } }); const b = p.getBoundingClientRect(); placePanel(b.left, b.top); }, 250);
      }).observe(p);
    }
    window.addEventListener('resize', () => {
      placeRoot(root.offsetLeft, root.offsetTop);
      if (!p.hidden) { const b = p.getBoundingClientRect(); placePanel(b.left, b.top); }
    });
    applyLayout();
  }

  function resetLayout() {
    store.set('layout', {});
    const r = document.getElementById('bcm-root');
    r.style.left = '6px'; r.style.top = '35%';
    applyLayout(); S.msg = 'Layout reset.'; render();
  }

  function mount() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    const root = document.createElement('div'); root.id = 'bcm-root';
    root.innerHTML = `<button id="bcm-launch" data-act="toggle">BCM</button>
      <div id="bcm-panel" hidden>
        <div class="bcm-head"><b>Baphomet's Company Manager</b>
          <span><button class="bcm-btn pri" data-act="refresh">Refresh</button> <button class="bcm-btn" data-act="resetlayout" title="Reset position and size">⟲</button> <button class="bcm-btn" data-act="toggle">✕</button></span></div>
        <div class="bcm-strip" id="bcm-strip"></div>
        <div class="bcm-tabs" id="bcm-tabs"></div>
        <div id="bcm-body"></div>
      </div>`;
    document.body.appendChild(root);
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    initLayout(root);
  }

  function lastTrainedList() {
    return Object.entries(S.trains)
      .filter(([id]) => S.data && S.data.emps[id])
      .sort((a, b) => b[1].ts - a[1].ts);
  }

  function renderStrip() {
    const el = document.getElementById('bcm-strip');
    const launch = document.getElementById('bcm-launch');
    if (!S.data) { el.textContent = S.msg || 'No data yet — add your API key in Settings, then Refresh.'; launch.innerHTML = 'BCM'; return; }
    const P = (S.positions && S.positions.map) || {};
    const last = lastTrainedList().slice(0, 3);
    const lt = last.length
      ? last.map(([id, t]) => `${esc(S.data.emps[id].name)} <span class="bcm-dim">${ago(t.ts)}${t.src === 'est' ? '*' : ''}${t.n > 1 ? ' ×' + t.n : ''}</span>`).join(' · ')
      : '<span class="bcm-dim">none tracked yet</span>';
    const A = Object.values(S.data.emps).map((e) => analyze(e, P));
    const bad = A.filter((a) => a.rating.c === 'bad').length;
    const moves = A.filter((a) => !a.keep).length;
    el.innerHTML = `<div><b>Trains left:</b> ${S.data.trainsAvail ?? '?'} &nbsp;|&nbsp; <b>Last trained:</b> ${lt}</div>
      <div class="bcm-dim">${esc(S.data.company.name || '')} · ${Object.keys(S.data.emps).length} employees ·
      <span class="${bad ? 'bcm-warn' : 'bcm-ok'}">${bad} insufficient</span> · ${moves} role change(s) advised · ${esc(S.msg)}</div>`;
    const l0 = last[0];
    launch.innerHTML = `BCM${bad ? ` · ⚠ ${bad}` : ''}<small>${l0 ? 'Last train: ' + esc(S.data.emps[l0[0]].name) + ' ' + ago(l0[1].ts) : 'no training tracked'}</small>`;
  }

  function renderTabs() {
    const tabs = [['employees', 'Employees'], ['training', 'Training'], ['stock', 'Stock'], ['settings', 'Settings']];
    document.getElementById('bcm-tabs').innerHTML = tabs.map(([k, l]) => `<button data-act="tab" data-v="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('');
  }

  function viewEmployees() {
    if (!S.data) return '<div class="bcm-dim">No data.</div>';
    const P = (S.positions && S.positions.map) || {};
    if (!Object.keys(P).length) return '<div class="bcm-warn">Position requirements unavailable (torn/companies). Press Refresh; check API key access.</div>';
    const rows = Object.values(S.data.emps).map((e) => ({ e, a: analyze(e, P) }));
    const sorters = {
      attention: (x, y) => (x.a.cur ? x.a.cur.f.ratio : -1) - (y.a.cur ? y.a.cur.f.ratio : -1),
      name: (x, y) => x.e.name.localeCompare(y.e.name),
      position: (x, y) => String(x.e.position).localeCompare(String(y.e.position)),
    };
    rows.sort(sorters[S.sort]);
    let h = `<div>Sort: <select data-act="sort" class="bcm-in" style="width:auto">${['attention', 'name', 'position'].map((s) => `<option value="${s}" ${S.sort === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <span class="bcm-dim"> Fit = lowest stat/requirement ratio of the position: &lt;100% Insufficient · ≥100% Sufficient · ≥125% Good · ≥200% Excellent</span></div>
    <table class="bcm-tbl"><tr><th>Employee</th><th>Position</th><th>MAN / INT / END</th><th>Fit</th><th>Last train</th><th style="text-align:right">Best role</th></tr>`;
    for (const { e, a } of rows) {
      const t = S.trains[e.id];
      const bestChip = a.best ? `<span class="chip ${rate(a.best.f.ratio).c}">${Math.round(a.best.f.ratio * 100)}%</span>` : '';
      const adv = a.keep
        ? `<span class="bcm-ok">✔ ${esc(e.position)}</span> ${a.best && a.cur && a.best.p.name === a.cur.p.name ? '' : '<span class="bcm-dim">(keep)</span>'}`
        : `<b>→ ${esc(a.best ? a.best.p.name : '?')}</b> ${bestChip}`;
      h += `<tr class="row" data-act="open" data-v="${e.id}"><td>${esc(e.name)}</td><td>${esc(e.position)}</td>
        <td>${kfmt(e.st.MAN)} / ${kfmt(e.st.INT)} / ${kfmt(e.st.END)}</td>
        <td><span class="chip ${a.rating.c}">${a.rating.t}</span>${a.cur ? ` <span class="bcm-dim">${Math.round(a.cur.f.ratio * 100)}% · ${a.cur.f.eff}pt</span>` : ''}</td>
        <td>${t ? ago(t.ts) + (t.src === 'est' ? '*' : '') : '<span class="bcm-dim">—</span>'}</td>
        <td class="bcm-best" title="${esc(a.note)}">${adv}</td></tr>`;
      if (S.open === e.id) h += `<tr><td colspan="6">${detail(e, a, P)}</td></tr>`;
    }
    h += '</table><div class="bcm-dim">* estimated from stat changes between refreshes</div>';

    const plan = reshufflePlan(P);
    if (plan) {
      h += `<div class="bcm-box"><b>Optimal reshuffle (keeping your current set of slots)</b><br>
        Working-stat efficiency points: ${plan.effBefore} → <b class="${plan.effAfter > plan.effBefore ? 'bcm-ok' : ''}">${plan.effAfter}</b> (${plan.effAfter - plan.effBefore >= 0 ? '+' : ''}${plan.effAfter - plan.effBefore})`;
      if (plan.moves.length) h += '<ul style="margin:4px 0 0 16px;padding:0">' + plan.moves.map((m) => `<li>${esc(m.e.name)}: ${esc(m.from)} → <b>${esc(m.to)}</b> <span class="chip ${m.rating.c}">${m.rating.t}</span></li>`).join('') + '</ul>';
      else h += '<br><span class="bcm-ok">Current assignment is already optimal.</span>';
      h += `<div class="bcm-dim">Note: this maximises stat fit only. Some positions are essential to your company type's output — don't empty a key role.</div></div>`;
    }
    return h;
  }

  function detail(e, a, P) {
    const cur = a.cur;
    let h = '<div class="bcm-box">';
    if (cur) {
      h += `<b>${esc(e.name)}</b> as <b>${esc(cur.p.name)}</b>: ` + cur.f.parts.map((p) => `${p.k} ${num(p.s)} / ${num(p.r)} (${Math.round(p.ratio * 100)}%, ${p.ef}pt)`).join(' · ') + '<br>';
      const g = trainGain(e, cur.p);
      h += `One director train here: ${g >= 0 ? '+' : ''}${g} efficiency pt. Days in company: ${e.days}. Wage: ${money(e.wage)}. ${esc(e.lastAction)}<br>`;
    }
    if (a.note) h += `<span class="bcm-warn">Advice: ${esc(a.note)}</span><br>`;
    const alts = Object.values(P).map((p) => ({ p, f: evalFit(e, p) })).sort((x, y) => y.f.score - x.f.score).slice(0, 4);
    h += '<span class="bcm-dim">Closest fits:</span> ' + alts.map((x) => `${esc(x.p.name)} <span class="chip ${rate(x.f.ratio).c}">${Math.round(x.f.ratio * 100)}%</span>`).join(' · ');
    return h + '</div>';
  }

  function viewTraining() {
    if (!S.data) return '<div class="bcm-dim">No data.</div>';
    const P = (S.positions && S.positions.map) || {};
    const list = Object.values(S.data.emps);
    let h = `<div class="bcm-box"><b>Trains available:</b> ${S.data.trainsAvail ?? '?'}</div>`;
    const sug = list.filter((e) => P[e.position]).map((e) => ({ e, g: trainGain(e, P[e.position]), r: evalFit(e, P[e.position]).ratio })).sort((a, b) => b.g - a.g || a.r - b.r).slice(0, 5);
    h += '<div class="bcm-box"><b>Best next trains</b> <span class="bcm-dim">(biggest efficiency gain per train)</span><br>' +
      sug.map((x) => `${esc(x.e.name)} (${esc(x.e.position)}): <b class="bcm-ok">+${x.g}pt</b> <span class="bcm-dim">last: ${S.trains[x.e.id] ? ago(S.trains[x.e.id].ts) : '—'}</span>`).join('<br>') + '</div>';
    const known = new Set(Object.keys(S.trains));
    const sorted = [...list].sort((a, b) => ((S.trains[b.id] || {}).ts || 0) - ((S.trains[a.id] || {}).ts || 0));
    h += '<table class="bcm-tbl"><tr><th>Employee</th><th>Last trained</th><th>Source</th><th>Trains</th></tr>' +
      sorted.map((e) => { const t = S.trains[e.id]; return `<tr><td>${esc(e.name)}</td><td>${t ? ago(t.ts) : '<span class="bcm-dim">not seen yet</span>'}</td><td>${t ? (t.src === 'news' ? 'company news' : 'estimate*') : ''}</td><td>${t ? t.n : ''}</td></tr>`; }).join('') + '</table>';
    h += `<div class="bcm-dim">News-based entries are exact; * entries are inferred from stat jumps (+50 primary/+25 secondary) between two refreshes, so refresh often. ${known.size ? '' : 'Tracking starts from your first refresh.'}</div>`;
    return h;
  }

  function viewStock() {
    if (!S.data || !Object.keys(S.data.stock).length) return '<div class="bcm-dim">No stock data (needs the company stock selection / director key).</div>';
    const o = S.stockOpts, items = Object.values(S.data.stock);
    let tot = 0, units = 0;
    items.forEach((i) => { const q = S.stockPlan[i.name] || 0; tot += q * i.cost; units += q; });
    let h = `<div class="bcm-box">Budget $ <input class="bcm-in" data-act="sopt" data-v="budget" value="${o.budget || ''}" placeholder="no limit">
      Max units <input class="bcm-in" data-act="sopt" data-v="maxUnits" value="${o.maxUnits || ''}" placeholder="free storage" style="width:80px">
      Mode <select class="bcm-in" style="width:auto" data-act="sopt" data-v="mode">
        <option value="demand" ${o.mode === 'demand' ? 'selected' : ''}>Balance by demand (sold)</option>
        <option value="equal" ${o.mode === 'equal' ? 'selected' : ''}>Equal units for all items</option></select><br>
      <button class="bcm-btn pri" data-act="calcstock">Calculate</button>
      <button class="bcm-btn" data-act="applystock">Fill Torn order fields</button>
      <span class="bcm-dim">Total: ${num(units)} units · <b>${money(tot)}</b>. You press Torn's own order button.</span></div>
      <table class="bcm-tbl"><tr><th>Item</th><th>In stock</th><th>On order</th><th>Sold</th><th>Cover</th><th>Cost</th><th>Order</th></tr>`;
    for (const i of items) {
      const cover = i.sold > 0 ? ((i.inStock + i.onOrder) / i.sold).toFixed(1) + '×' : '—';
      const low = i.sold > 0 && i.inStock < i.sold;
      h += `<tr><td>${esc(i.name)}</td><td class="${low ? 'bcm-warn' : ''}">${num(i.inStock)}</td><td>${num(i.onOrder)}</td><td>${num(i.sold)}</td><td>${cover}</td><td>${money(i.cost)}</td>
        <td><input class="bcm-in" style="width:70px" data-act="qty" data-v="${esc(i.name)}" value="${S.stockPlan[i.name] || 0}"></td></tr>`;
    }
    return h + '</table><div class="bcm-dim">"Cover" = (stock + on order) ÷ units sold. The planner raises every item to the same cover (or the same unit level) within your budget / storage limit. Edit any quantity by hand before filling.</div>';
  }

  function viewSettings() {
    return `<div class="bcm-box">Torn API key (Limited Access, director account):<br>
      <input class="bcm-in" id="bcm-key" style="width:260px" type="password" value="${esc(store.get('key', ''))}">
      <button class="bcm-btn pri" data-act="savekey">Save</button></div>
      <div class="bcm-box"><button class="bcm-btn" data-act="forcepos">Reload position requirements</button>
      <button class="bcm-btn" data-act="reset">Reset tracked data</button></div>
      <div class="bcm-dim">Read-only: the script never clicks game buttons. Position requirements come from the Torn API (cached 24h), so they stay current automatically.</div>`;
  }

  function render() {
    const body = document.getElementById('bcm-body');
    if (!body) return;
    renderStrip(); renderTabs();
    body.innerHTML = { employees: viewEmployees, training: viewTraining, stock: viewStock, settings: viewSettings }[S.tab]();
  }

  /* ------------------------------------------------------------------ */
  /* Events                                                              */
  /* ------------------------------------------------------------------ */
  function onClick(ev) {
    const t = ev.target.closest('[data-act]'); if (!t) return;
    const act = t.dataset.act, v = t.dataset.v;
    if (act === 'toggle') { if (S.justDragged) return; const p = document.getElementById('bcm-panel'); p.hidden = !p.hidden; if (!p.hidden) { applyLayout(); render(); } }
    else if (act === 'resetlayout') resetLayout();
    else if (act === 'refresh') refresh(false);
    else if (act === 'tab') { S.tab = v; render(); }
    else if (act === 'open') { S.open = S.open === v ? null : v; render(); }
    else if (act === 'calcstock') {
      S.stockPlan = planStock(S.data.stock, +S.stockOpts.budget || 0, +S.stockOpts.maxUnits || 0, S.stockOpts.mode);
      render();
    }
    else if (act === 'applystock') applyStockToPage();
    else if (act === 'savekey') { store.set('key', document.getElementById('bcm-key').value.trim()); S.msg = 'Key saved.'; refresh(true); }
    else if (act === 'forcepos') { S.positions = null; refresh(true); }
    else if (act === 'reset') { S.trains = {}; S.snap = {}; store.set('trains', {}); store.set('snap', {}); S.msg = 'Tracking reset.'; render(); }
  }

  function onChange(ev) {
    const t = ev.target.closest('[data-act]'); if (!t) return;
    const act = t.dataset.act, v = t.dataset.v;
    if (act === 'sort') { S.sort = t.value; render(); }
    else if (act === 'sopt') { S.stockOpts[v] = v === 'mode' ? t.value : Math.max(0, +String(t.value).replace(/[^\d.]/g, '') || 0); store.set('stockOpts', S.stockOpts); }
    else if (act === 'qty') { S.stockPlan[v] = Math.max(0, parseInt(t.value, 10) || 0); render(); }
  }

  /* ------------------------------------------------------------------ */
  /* Badges next to employee names on Torn's own page                    */
  /* ------------------------------------------------------------------ */
  function decoratePage() {
    if (!S.data) return;
    const P = (S.positions && S.positions.map) || {};
    document.querySelectorAll('a[href*="profiles.php?XID="]').forEach((a) => {
      if (a.closest('#bcm-root')) return;
      const m = a.href.match(/XID=(\d+)/); if (!m) return;
      const e = S.data.emps[m[1]]; if (!e) return;
      const next = a.nextElementSibling;
      if (next && next.classList && next.classList.contains('bcm-badge')) return;
      const an = analyze(e, P);
      const b = document.createElement('span');
      b.className = 'bcm-badge chip ' + an.rating.c;
      b.textContent = an.rating.t + (an.keep ? '' : ' → ' + (an.best ? an.best.p.name : '?'));
      const g = an.cur ? trainGain(e, an.cur.p) : 0;
      b.title = (an.cur ? an.cur.f.parts.map((p) => `${p.k}: ${num(p.s)}/${num(p.r)} (${Math.round(p.ratio * 100)}%)`).join('\n') + `\nTrain gain: +${g}pt\n` : '') +
        `Last train: ${S.trains[e.id] ? ago(S.trains[e.id].ts) : 'n/a'}\nClick for details`;
      b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); S.tab = 'employees'; S.open = e.id; document.getElementById('bcm-panel').hidden = false; applyLayout(); render(); });
      a.insertAdjacentElement('afterend', b);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */
  function showFatal(err) {
    try {
      console.error('[BCM] error', err);
      let b = document.getElementById('bcm-fatal');
      if (!b) {
        b = document.createElement('div'); b.id = 'bcm-fatal';
        b.style.cssText = 'position:fixed;left:6px;top:10px;z-index:2147483647;background:#7a1020;color:#fff;font:12px Arial;padding:6px 10px;border-radius:6px;max-width:80vw';
        (document.body || document.documentElement).appendChild(b);
      }
      b.textContent = "Baphomet's Company Manager error: " + (err && err.message ? err.message : err);
    } catch (_) { /* ignore */ }
  }

  function ensureMounted() {
    if (document.getElementById('bcm-root')) return;
    mount(); render();
    if (!store.get('key', '')) { S.tab = 'settings'; document.getElementById('bcm-panel').hidden = false; applyLayout(); render(); }
  }

  function boot() {
    console.log("[BCM] Baphomet's Company Manager loaded on", location.href);
    ensureMounted();
    let t = null;
    new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => { try { ensureMounted(); decoratePage(); } catch (e) { showFatal(e); } }, 400); })
      .observe(document.body, { childList: true, subtree: true });
    setInterval(() => { try { ensureMounted(); } catch (e) { showFatal(e); } }, 3000);
    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('Open Company Manager', () => { ensureMounted(); const p = document.getElementById('bcm-panel'); p.hidden = false; applyLayout(); render(); });
    }
    if (store.get('key', '') && (!S.data || Date.now() - S.data.ts > AUTO_REFRESH_MS)) refresh(false);
    else decoratePage();
  }

  window.addEventListener('error', (e) => { if (e && e.message && /BCM|bcm/.test(String(e.filename || '') + e.message)) showFatal(e.error || e.message); });
  const start = () => { try { boot(); } catch (e) { showFatal(e); } };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();