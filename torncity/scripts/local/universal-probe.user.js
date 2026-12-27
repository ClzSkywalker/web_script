// ==UserScript==
// @name         Universal Probe · 通用 Web 行为探针
// @namespace    web_script.universal.probe
// @version      1.2.0
// @description  站点无关的只读行为探针：网络(fetch/XHR/beacon/WS/ES + 响应体捕获)、事件/存储/历史、DOM 监视、webpack chunk 信标扫描、点选元素探查(候选选择器+React handler)、区域 HTML 快照，输出 L1/L2/L3 分层报告供 AI 辅助脚本开发。全程只读旁路：不拦截改写、不模拟点击、不自行发起请求。1.2.0 新增普照助手调研预设 torn-giveaway 与「普照抓取」。
// @author       web_script
// @match        *://*/*
// @run-at       document-start
// @grant        unsafeWindow
// @noframes
// ==/UserScript==

/*
 * ============================== 使用说明（给开发者的备忘） ==============================
 * 1. 定位：脚本开发期的“侦察工具”，风险等级等同手动看 DevTools。全程只读旁路：
 *    - 只记录页面自身流量与状态变化，不拦截/改写任何请求；
 *    - 不模拟点击（探查模式下用户点击会被拦截为“纯读取”，页面不会执行任何行为）；
 *    - 不自行发起任何网络请求（响应捕获是对页面已收到响应的只读 clone）。
 * 2. 分层报告（控制 token，按层复制给 AI）：
 *    - L1 概览：事件计数 + URL 清单 + 环境自检（几百 token）
 *    - L2 过滤：按 type 或关键词过滤事件（面板输入框 / __probe.l2(q)）
 *    - L3 钻取：单事件完整详情（__probe.l3(序号)，序号 = 事件数组下标 i）
 *    - 全部：L1 + 全量事件 + chunk 扫描 + 导出 dump + 快照（体积大，慎用）
 * 3. 控制台 API：__probe.l1() / l2(q) / l3(i) / scan(/正则/) / exports(/正则/) / snap()
 *    / inspect() / clear() / copy(text) / usePreset('名字') / panel()
 *    注：ScriptCat 沙箱下若控制台看不到 __probe，请把 Console 顶部上下文切换到脚本所在上下文，
 *    或直接用面板按钮（面板覆盖所有常用操作）。
 * 4. 沙箱自检：面板状态行显示“钩子: OK/异常”。若显示异常（页面流量为 0 但页面明显有请求），
 *    说明脚本运行在隔离环境、钩子未挂到页面真实上下文——请改用 Tampermonkey，或在脚本管理器中
 *    将该脚本切换为页面注入模式。
 * 5. 新站点调研：在下方 PRESETS 数组最前部插入新预设（match + beacons + domWatch 等），
 *    或由 AI 直接下发预设片段粘贴进来；工具本体不需要改动。
 * 6. 1.1.0 新增：犯罪页预设 torn-crimes-scamming + 面板「诊断」按钮（__probe.diag()）——
 *    一次性核对 Crime Morale 失效原因：注入痕迹 / 旧哈希 vs 前缀通配 / crimesData 请求形态与响应 schema。
 * 7. 1.2.0 新增：普照助手调研预设 torn-giveaway（档案页 / 物品页）+ 面板「普照抓取」按钮（__probe.gw() / gwCopy()）——
 *    只读抓取 Send Money 弹窗(.send-cash)、档案页按钮弹窗成功文案(.profile-buttons-dialog)、
 *    物品行 li[data-item]、物品 Send 面板(.send-act / input.user-id / amount / message / h5) 与 You sent 成功提示，
 *    并记录弹窗出现 / class 变化的时间线（GW.logs）。用法见下方预设注释。
 * =====================================================================================
 */

(function () {
    'use strict';

    // ---------- 0. 运行环境解析（ScriptCat 沙箱优先，兼容 Tampermonkey / 页面直注） ----------
    const HAS_UNSAFE = typeof unsafeWindow !== 'undefined' && unsafeWindow;
    const PAGE = HAS_UNSAFE ? unsafeWindow : window; // 页面真实 window：钩子必须挂在这里
    const IN_SANDBOX = HAS_UNSAFE && unsafeWindow !== window;

    // ---------- 1. 预设配置（新增站点 = 在数组最前部加一段，不动工具本体） ----------
    // 字段说明：
    //   match         location.href 匹配规则（命中即启用该预设，按数组顺序先命中先用）
    //   autoShowPanel 页面加载后是否自动弹出面板（通用站点建议 false，控制台 __probe.panel() 呼出）
    //   eventFilter   dispatchEvent 事件名过滤正则（null = 只记录 CustomEvent）
    //   storageFilter localStorage 键名过滤正则
    //   respRules     响应体捕获规则 [{test, limit}]，只读 clone 页面已收到的响应
    //   domWatch      DOM 监视 [{selector, label, listSelector?}]，listSelector 用于列出页签类子元素 id
    //   snapshot      区域 HTML 快照 [{selector, label, limit}]
    //   beacons       webpack chunk 信标正则（null = 跳过代码层扫描）
    const PRESETS = [
        {
            // —— Torn 普照助手 · 现金 / 物品发送弹窗 DOM 调研（2026-12-26，1.2.0） ——
            // 目的：给扩展 M3（内容脚本浮窗 + B 档预填）取真实 DOM 证据（对照参考脚本 giveaway-helper.js 的线索）：
            //   档案页：Send Money 弹窗（.send-cash / 金额输入 / 留言输入 / 按钮）、确认后成功提示（.profile-buttons-dialog .text）。
            //   物品页：物品行 li[data-item]、Send 面板（.send-act / h5 / input.user-id / amount / message / msg-active）、
            //          You sent 成功文本。
            // 用法：
            //   1) 打开 https://www.torn.com/profiles.php?XID=...（或 item.php），面板自动出现；
            //   2) 点开 Send Money 弹窗（物品页点某物品的 Send 面板）——只打开，不要点确认；
            //   3) 点面板「普照抓取」（或控制台 __probe.gwCopy()）→ 剪贴板得到 JSON，粘贴给 AI；
            //   4) 手动发一笔（现金 / 物品）→ 成功提示出现时（或消失前）再点一次「普照抓取」。
            // 控制台：__probe.gw() 打印报告；__probe.gwLogs() 看弹窗 / 成功提示出现时间线。
            // 只读旁路：只观察 DOM，不写输入框、不点按钮、不发请求。
            // 必须排最前：item.php 会被后面的 torn-items / torn 预设先匹配走。
            name: 'torn-giveaway',
            match: /https?:\/\/(www\.)?torn\.com\/(profiles\.php\?XID=|item\.php)/i,
            autoShowPanel: true,
            eventFilter: /send|money|item|giveaway|profile|success/i,
            storageFilter: null,
            respRules: null,
            domWatch: [],
            snapshot: [
                { selector: '.send-cash', label: '现金发送弹窗', limit: 8000, max: 1 },
                { selector: '.profile-buttons-dialog', label: '档案页按钮弹窗 / 成功提示', limit: 4000, max: 2 },
                { selector: '.send-act', label: '物品发送面板', limit: 8000, max: 1 },
                { selector: '.items-wrap li[data-item]', label: '物品行', limit: 3000, max: 1 },
                { selector: 'p', label: 'You sent 成功提示 p', limit: 1500, max: 2, filterText: /You sent/i },
            ],
            beacons: null,
        },
        {
            // —— Torn 犯罪页 · Crime Morale 脚本 PC 端失效诊断（2026-12-21） ——
            // 目的：确认 PC 上 v1.4.15 失效到底是「脚本没注入 / jQuery(@require unpkg) 没加载 /
            //      crimesData 没走 fetch 钩子 / 响应 schema 变了 / 写死的哈希类名过期」中的哪一种。
            // 用法：打开 https://www.torn.com/page.php?sid=crimes#/scamming，等目标卡片渲染出来（没有就先点一次
            //      Scrape/Phish 或 Spam 让卡片出现）→ 面板点「诊断」→ 粘贴剪贴板 JSON。需要完整 HTML 再点「快照」。
            // 诊断内容（__probe.diag()）：crimeMorale（#CRIME-MORALE-STYLE / #crime-morale-value / cm-* 痕迹 /
            //      localStorage / 页面 jQuery）、dom（旧哈希命中数 vs 前缀通配命中数+真实类名样本）、
            //      network（crimesData 请求是 fetch 还是 xhr、input 形态、body 形态、响应 schema 摘要）。
            // 本预设必须排在 'torn' 之前。
            name: 'torn-crimes-scamming',
            match: /https?:\/\/(www\.)?torn\.com\/(?:page\.php\?sid=crimes|loader\.php\?sid=crimes|crimes\.php)/i,
            autoShowPanel: true,
            eventFilter: /crime|scam|morale|crimesData/i,
            storageFilter: null,
            respRules: null,
            domWatch: [
                { selector: '.scamming-root', label: 'scamming 根容器' },
                { selector: '.crimes-app-header', label: '犯罪页头' },
            ],
            snapshot: [
                { selector: '.crimes-app-header', label: '犯罪页头', limit: 1500 },
                { selector: '.crime-option', label: 'scamming 目标卡片', limit: 14000 },
            ],
            beacons: null,
        },
        {
            // —— Torn 健身房页 · Gym EXP 进度调研（2026-12-15） ——
            // 目的：训练规划模块想把「需 Gym EXP 106.3k」改成「还需锻炼多少次」。API 拿不到当前 EXP
            //      （/v2/user/gym 只有 gym+unlocked_gyms；personalstats 全字段无 exp），需确认页面
            //      是否直接暴露「当前 EXP / 下一馆进度 % / 剩余能量」，以及 gym.php 自己的 AJAX
            //      响应里有没有 exp / progress / threshold 字段。
            // 用法：打开 https://www.torn.com/gym.php → 等馆列表渲染完 → 面板「快照」→「复制全部」贴回。
            //      另外把鼠标悬停在「下一馆 / George's」按钮和进度条上再点一次「快照」（tooltip 常藏精确数字）。
            //      网络区：L2 过滤 gym → L3 钻取看响应体。若快照全空，跑 __probe.l2('gym') 再 __probe.l3(序号)。
            //      本预设必须排在通用 'torn' 之前。
            //      respRules：getInitialGymInfo 响应体（含全部馆的 status / 会员费 / 可能的 EXP 门槛字段）
            //      必须完整落盘——2026-12-15 实测通用预设 respRules=null 导致该响应只留截断片段。
            name: 'torn-gym-exp',
            match: /https?:\/\/(www\.)?torn\.com\/gym\.php/i,
            autoShowPanel: true,
            eventFilter: /gym|exp|progress|train|unlock/i,
            storageFilter: null,
            respRules: [
                { test: /gym\.php/i, limit: 30000 },
                { test: /sidebarAjaxAction/i, limit: 4000 },
            ],
            domWatch: [],
            snapshot: [
                { selector: '#gymroot', label: 'gym根容器', limit: 8000 },
                { selector: '[class*="exp"], [class*="progress"], [class*="unlock"], [class*="threshold"]', label: 'exp/进度/解锁元素', limit: 6000 },
                { selector: '#gymroot .gym-list, #gymroot ul, #gymroot [class*="list"]', label: '馆列表', limit: 6000 },
                { selector: '[class*="tooltip"]', label: '悬停提示(常藏门槛数字)', limit: 4000 },
                { selector: '#mainContainer [class*="next"], #mainContainer [class*="Next"]', label: '下一馆元素', limit: 4000 },
            ],
            beacons: null,
        },
        {
            // —— Torn 私信撰写页 · 一键填充脚本调研（2026-12-15） ——
            // 目的：拿到 messages.php 撰写页 title / content 输入框的真实结构（id/name/class/placeholder
            //      /是否 contenteditable）。正文框可能是 torn_text_editor 富文本组件，必须实机确认。
            // 用法：打开 messages.php#/p=compose&XID=xxx → 等表单渲染完 → 面板「快照」→「复制全部」贴回。
            //      若全部「未找到元素」，改跑 __probe.l2('messages') 找 tt-xhr 事件再 __probe.l3(序号)
            //      取 compose 响应 HTML。本预设必须排在 'torn' / 'torn-chat-input' 之前。
            name: 'torn-compose',
            match: /https?:\/\/(www\.)?torn\.com\/messages\.php/i,
            autoShowPanel: true,
            eventFilter: /message|compose|mail|send/i,
            storageFilter: null,
            respRules: null,
            domWatch: [],
            snapshot: [
                { selector: '#mainContainer form', label: '撰写表单', limit: 8000 },
                { selector: '#mainContainer input[type="text"]', label: '文本输入框', limit: 3000 },
                { selector: '#mainContainer textarea', label: 'textarea', limit: 3000 },
                { selector: '#mainContainer [contenteditable="true"]', label: '富文本框', limit: 3000 },
                { selector: 'form', label: '页面全部form兜底', limit: 8000 },
                { selector: 'textarea', label: '页面textarea兜底', limit: 3000 },
                { selector: '[contenteditable="true"]', label: '页面富文本兜底', limit: 3000 },
            ],
            beacons: null,
        },
        {
            // —— Torn 卖货页 · 锁定物品「剔除行」调研（2026-12-09 Big Al 翻车后补） ——
            // 目的：拿到 bigalgunshop / shops / bazaar / trade / ItemMarket / factions 的真实行 HTML，
            //      确认行容器、身份属性（data-id / data-armoryid / data-item）、全选控件的位置。
            // 用法：打开对应页面 → 面板「快照」→「复制全部」贴回。不要只看 L1 概览，必须 L3 快照。
            // 必须排在通用 'torn' 之前，否则会被聊天预设先匹配走。
            name: 'torn-sell-pages',
            match: /https?:\/\/(www\.)?torn\.com\/(bigalgunshop\.php|shops\.php|bazaar\.php|trade\.php|factions\.php|page\.php\?sid=ItemMarket)/i,
            autoShowPanel: true,
            eventFilter: /sell|market|bazaar|shop|item|listing/i,
            storageFilter: null,
            respRules: null,
            domWatch: [],
            snapshot: [
                { selector: '.sell-items-list li', label: '卖货列表行', limit: 3000 },
                { selector: 'ul.items-cont li', label: '物品列表行', limit: 3000 },
                { selector: 'li[data-id]', label: '带 data-id 的 li', limit: 3000 },
                { selector: 'li[data-item]', label: '带 data-item 的 li', limit: 3000 },
                { selector: '[class*="itemRow"]', label: 'itemRow 候选', limit: 3000 },
                { selector: '[class*="selectAllCheckbox"], [id*="selectAll"], [aria-label*="Select All"]', label: '全选控件', limit: 1500 },
            ],
            beacons: null,
        },
        {
            // —— Torn 库存页 · 锁定物品模块调研 ——
            // 目的：确认「实例标识」（DOM 里有没有 uid/唯一 id）+「行内与详情面板各能读到哪些属性」
            // 用法：打开 item.php → 切 Weapons → 搜索框筛到同型号（如 AK-47）→ 面板「快照」→「复制全部」
            // 注意：本预设必须排在 'torn' 之前，否则会被通用 Torn 预设先匹配走。
            name: 'torn-items',
            match: /https?:\/\/(www\.)?torn\.com\/item\.php/i,
            autoShowPanel: true,
            eventFilter: null,
            storageFilter: null,
            respRules: null,
            // 不做 domWatch：库存页有几百个物品行，逐条记录会把事件缓冲冲爆，快照已经够用
            domWatch: [],
            snapshot: [
                { selector: 'li[data-item]', label: '物品行', limit: 3000 },
                { selector: '[data-armoryid]', label: '军械库行', limit: 3000 },
            ],
            beacons: null,
        },
        {
            // —— Torn 预设：等价复刻旧版 torncity/探针.js（M0.7）行为 ——
            name: 'torn',
            match: /https?:\/\/(www\.)?torn\.com\//i,
            autoShowPanel: true,
            eventFilter: /chat|dm|torn|panel|message|loader|profile|user/i,
            storageFilter: /chat|dm|torn/i,
            respRules: [{ test: /tchat|chat|dm/i, limit: 3000 }],
            domWatch: [
                { selector: '#chatRoot', label: '聊天 Dock', listSelector: '[id^="chat_panel_button:"]' },
            ],
            snapshot: [{ selector: '#chatRoot', label: '聊天 Dock', limit: 4000 }],
            beacons: /initiateChat|profile-button-initiateChat|Start chat|openDm|openDM|open_dm|startDm|createDm|startChat|openChat|tchat\/dm/gi,
        },
        {
            // —— 通用默认：全层观测、不做业务扫描、面板默认隐藏 ——
            name: 'generic',
            match: /.*/,
            autoShowPanel: false,
            eventFilter: null,
            storageFilter: null,
            respRules: null,
            domWatch: [],
            snapshot: [],
            beacons: null,
        },
        // ★ 新站点调研时：在这里（generic 之前）插入新预设，或让 AI 下发预设片段直接粘贴。
    ];

    let cfg = PRESETS.find(p => p.match && p.match.test(location.href)) || PRESETS[PRESETS.length - 1];

    // ---------- 2. 记录器（环形缓冲，满时丢最旧） ----------
    const LOG = [];
    const MAX_LOG = 800;
    let T0 = Date.now();

    function log(type, data) {
        try {
            if (LOG.length >= MAX_LOG) LOG.shift();
            LOG.push({ t: Date.now(), type: type, data: data });
        } catch (e) { /* 记录失败不影响页面 */ }
    }

    function safe(v, n) {
        n = n || 300;
        try {
            if (v == null) return v;
            let s = typeof v === 'string' ? v : JSON.stringify(v);
            if (s == null) s = String(v);
            return s.length > n ? s.slice(0, n) + '…(len=' + s.length + ')' : s;
        } catch (e) { return '(不可序列化)'; }
    }

    function shortUrl(u) { try { return String(u).slice(0, 200); } catch (e) { return '?'; } }

    function describeEl(el) {
        try {
            if (!el || !el.tagName) return String(el);
            const id = el.id ? '#' + el.id : '';
            let cls = '';
            if (typeof el.className === 'string' && el.className) {
                cls = '.' + el.className.trim().split(/\s+/).slice(0, 3).filter(Boolean).join('.');
            }
            return el.tagName.toLowerCase() + id + cls;
        } catch (e) { return '?'; }
    }

    function matchResp(url) {
        const rules = cfg.respRules;
        if (!rules) return 0;
        const s = String(url);
        for (let i = 0; i < rules.length; i++) {
            try { if (rules[i].test.test(s)) return rules[i].limit || 2000; } catch (e) {}
        }
        return 0;
    }

    // ---------- 3. 环境自检 ----------
    const envCheck = { hasUnsafeWindow: !!HAS_UNSAFE, sandbox: IN_SANDBOX, pageWorldWrite: false, hooks: {}, trafficSeen: false };

    function checkPageWorldWrite() {
        if (!IN_SANDBOX) return true; // 无沙箱：window 即页面 window
        try {
            const marker = function __up_marker__() {};
            PAGE.__up_marker = marker;
            const back = PAGE.__up_marker;
            let ok = false;
            try { ok = back === marker || (back && back.name === '__up_marker__'); } catch (e) { ok = false; }
            try { delete PAGE.__up_marker; } catch (e) { try { PAGE.__up_marker = undefined; } catch (e2) {} }
            return !!ok;
        } catch (e) { return false; }
    }
    envCheck.pageWorldWrite = checkPageWorldWrite();

    // ---------- 3.5 犯罪页诊断采集（Crime Morale 失效排查专用；全程只读） ----------
    const DIAG = { fetchAtInstall: null, reqs: [], resps: [] };
    const DIAG_MAX = 6;

    function describeBody(body) {
        try {
            if (body == null) return { kind: 'none' };
            if (typeof body === 'string') {
                return { kind: 'string', hasTypeID: /(?:^|&)typeID=/.test(body), snippet: body.slice(0, 240) };
            }
            if (PAGE.URLSearchParams && body instanceof PAGE.URLSearchParams) {
                return {
                    kind: 'URLSearchParams',
                    hasTypeID: typeof body.has === 'function' ? body.has('typeID') : undefined,
                    hasGet: typeof body.get === 'function',
                    snippet: String(body).slice(0, 240),
                };
            }
            if (PAGE.FormData && body instanceof PAGE.FormData) {
                let has = false;
                try { has = !!body.get('typeID'); } catch (e) {}
                return { kind: 'FormData', hasTypeID: has };
            }
            if (PAGE.Blob && body instanceof PAGE.Blob) return { kind: 'Blob', size: body.size };
            if (typeof ArrayBuffer !== 'undefined' && (body instanceof ArrayBuffer || ArrayBuffer.isView(body))) {
                return { kind: 'binary' };
            }
            return { kind: (body.constructor && body.constructor.name) || typeof body };
        } catch (e) { return { kind: '?', err: String(e && e.message) }; }
    }

    function summarizeCrimesData(txt) {
        const out = {};
        try {
            const j = JSON.parse(txt);
            out.topKeys = j && typeof j === 'object' ? Object.keys(j).slice(0, 15) : [];
            out.hasError = !!(j && j.error);
            const DB = j && j.DB;
            if (!DB) { out.hasDB = false; out.sample = String(txt).slice(0, 200); return out; }
            out.hasDB = true;
            out.demMod = typeof DB.demMod === 'number' ? DB.demMod : '(' + typeof DB.demMod + ')';
            out.DBKeys = Object.keys(DB).slice(0, 40);
            out.userMoney = DB.user && typeof DB.user.money !== 'undefined' ? DB.user.money : null;
            const cbt = DB.crimesByType;
            if (cbt && typeof cbt === 'object') {
                out.crimesByTypeKeys = Object.keys(cbt).slice(0, 20);
                const tg = cbt.targets;
                if (Array.isArray(tg)) {
                    out.targets = { type: 'array', len: tg.length };
                    const t0 = tg[0];
                    if (t0 && typeof t0 === 'object') {
                        out.targets.keys = Object.keys(t0).slice(0, 40);
                        out.targets.sample = {
                            subID: t0.subID,
                            target: t0.target,
                            email: t0.email,
                            pip: t0.pip,
                            level: t0.level,
                            expire: t0.expire,
                            isNew: t0.new,
                            barLen: Array.isArray(t0.bar) ? t0.bar.length : '(' + typeof t0.bar + ')',
                            barHead: Array.isArray(t0.bar) ? t0.bar.slice(0, 12) : null,
                            methodsType: typeof t0.methods,
                        };
                    }
                } else if (tg && typeof tg === 'object') {
                    out.targets = { type: 'object', keys: Object.keys(tg).slice(0, 10) };
                } else {
                    out.targets = { type: typeof tg };
                }
                if (cbt.methods && typeof cbt.methods === 'object') {
                    out.methods = {
                        type: Array.isArray(cbt.methods) ? 'array(len=' + cbt.methods.length + ')' : 'object',
                        keys: Object.keys(cbt.methods).slice(0, 16),
                    };
                    const m0 = Array.isArray(cbt.methods) ? cbt.methods[0] : cbt.methods[Object.keys(cbt.methods)[0]];
                    if (m0 && typeof m0 === 'object') out.methods.sampleKeys = Object.keys(m0).slice(0, 25);
                }
                if (cbt.properties) {
                    out.properties = Array.isArray(cbt.properties) ? 'array(len=' + cbt.properties.length + ')' : 'object';
                }
            } else {
                out.crimesByTypeKeys = null;
            }
            if (DB.additionalInfo && typeof DB.additionalInfo === 'object') {
                out.additionalInfoKeys = Object.keys(DB.additionalInfo).slice(0, 15);
                const co = DB.additionalInfo.currentOngoing;
                out.currentOngoing = Array.isArray(co) ? 'array(len=' + co.length + ')' : typeof co;
            }
            if (DB.currentUserStats && typeof DB.currentUserStats === 'object') {
                out.currentUserStatsKeys = Object.keys(DB.currentUserStats).slice(0, 25);
                const att = DB.currentUserStats.crimesByIDAttempts;
                out.crimesByIDAttempts = Array.isArray(att) ? 'array(len=' + att.length + ')' : typeof att;
            }
        } catch (e) {
            out.parseError = String(e && e.message);
            out.sample = String(txt).slice(0, 200);
        }
        return out;
    }

    function recordCrimesReq(rec) {
        try {
            if (DIAG.reqs.length >= DIAG_MAX) return;
            rec.ms = Date.now() - T0;
            DIAG.reqs.push(rec);
        } catch (e) {}
    }

    function recordCrimesResp(via, url, status, txt) {
        try {
            if (DIAG.resps.length >= DIAG_MAX) return;
            DIAG.resps.push({
                ms: Date.now() - T0,
                via: via,
                url: shortUrl(url),
                status: status,
                len: txt ? txt.length : 0,
                summary: summarizeCrimesData(txt || ''),
            });
        } catch (e) {}
    }

    // ---------- 4. 网络观测钩子（只记录，不改写请求内容） ----------
    function installNetworkHooks() {
        const out = envCheck.hooks;

        // fetch
        try {
            const origFetch = PAGE.fetch;
            if (typeof origFetch === 'function') {
                try {
                    const src0 = Function.prototype.toString.call(origFetch);
                    DIAG.fetchAtInstall = {
                        isNative: /\[native code\]/.test(src0),
                        mentionsCrimesData: /crimesData/.test(src0),
                    };
                } catch (e) {}
                PAGE.fetch = function (input, init) {
                    let url = '', method = 'GET', body, inputKind = typeof input;
                    try {
                        if (typeof input === 'string') {
                            url = input;
                        } else if (input && typeof input === 'object') {
                            url = input.url || String(input);
                            inputKind = (input.constructor && input.constructor.name) || 'object';
                        } else {
                            url = String(input);
                        }
                        method = (init && init.method) || (input && input.method) || 'GET';
                        body = init && init.body ? safe(init.body, 400) : undefined;
                    } catch (e) {}
                    log('fetch', { url: shortUrl(url), method: method, body: body });
                    const isCrimes = /crimesData/i.test(url);
                    if (isCrimes) {
                        const rec = {
                            via: 'fetch', inputKind: inputKind, url: shortUrl(url), method: method,
                            initBody: describeBody(init && init.body),
                        };
                        // input 是 Request 对象时，只 clone 读 body 片段，不影响原请求
                        try {
                            if (input && typeof input === 'object' && typeof input.clone === 'function' && typeof input.text === 'function') {
                                input.clone().text().then(function (t) { rec.requestBodySnippet = String(t).slice(0, 240); }).catch(function () {});
                            }
                        } catch (e) {}
                        recordCrimesReq(rec);
                    }
                    const p = origFetch.apply(this, arguments);
                    try {
                        const lim = matchResp(url);
                        if ((lim || isCrimes) && p && typeof p.then === 'function') {
                            p.then(function (r) {
                                try {
                                    if (isCrimes) {
                                        r.clone().text().then(function (txt) { recordCrimesResp('fetch', url, r.status, txt); }).catch(function () {});
                                    }
                                    if (lim) {
                                        r.clone().text().then(function (txt) {
                                            log('fetch.resp', { url: shortUrl(url), status: r.status, body: safe(txt, lim) });
                                        }).catch(function () {});
                                    }
                                } catch (e) {}
                            }).catch(function () {});
                        }
                    } catch (e) {}
                    return p;
                };
                out.fetch = true;
            }
        } catch (e) { out.fetch = false; }

        // XHR
        try {
            const XO = PAGE.XMLHttpRequest.prototype;
            const origOpen = XO.open, origSend = XO.send;
            XO.open = function (method, url) {
                try { this.__up = { method: method, url: String(url).slice(0, 300) }; } catch (e) {}
                return origOpen.apply(this, arguments);
            };
            XO.send = function (body) {
                try {
                    log('xhr', {
                        req: this.__up ? (this.__up.method + ' ' + this.__up.url) : '?',
                        body: body ? safe(body, 400) : undefined,
                    });
                } catch (e) {}
                try {
                    const xurl = this.__up ? this.__up.url : '';
                    const isCrimes = /crimesData/i.test(xurl);
                    if (isCrimes) {
                        recordCrimesReq({
                            via: 'xhr', inputKind: 'XMLHttpRequest', url: shortUrl(xurl),
                            method: this.__up ? this.__up.method : '?',
                            initBody: describeBody(body),
                        });
                    }
                    const lim = this.__up ? matchResp(xurl) : 0;
                    if (lim || isCrimes) {
                        this.addEventListener('load', function () {
                            try {
                                const isText = !this.responseType || this.responseType === 'text';
                                const txt = isText ? this.responseText : '(非文本响应:' + this.responseType + ')';
                                if (lim) log('xhr.resp', { url: this.__up ? this.__up.url : '?', status: this.status, body: safe(txt, lim) });
                                if (isCrimes) recordCrimesResp('xhr', xurl, this.status, txt);
                            } catch (e) {}
                        });
                    }
                } catch (e) {}
                return origSend.apply(this, arguments);
            };
            out.xhr = true;
        } catch (e) { out.xhr = false; }

        // sendBeacon
        try {
            const NavProto = PAGE.Navigator && PAGE.Navigator.prototype;
            if (NavProto && typeof NavProto.sendBeacon === 'function') {
                const origBeacon = NavProto.sendBeacon;
                NavProto.sendBeacon = function (url, data) {
                    try { log('sendBeacon', { url: shortUrl(url), body: safe(data, 300) }); } catch (e) {}
                    return origBeacon.call(this, url, data);
                };
                out.sendBeacon = true;
            }
        } catch (e) { out.sendBeacon = false; }

        // EventSource
        try {
            const OrigES = PAGE.EventSource;
            if (typeof OrigES === 'function') {
                const NewES = function (url, esCfg) {
                    log('eventsource.new', shortUrl(url));
                    const es = new OrigES(url, esCfg);
                    try {
                        es.addEventListener('message', function (ev) {
                            log('es.message', safe(ev && ev.data, 600));
                        });
                    } catch (e) {}
                    return es;
                };
                NewES.prototype = OrigES.prototype;
                PAGE.EventSource = NewES;
                out.eventsource = true;
            }
        } catch (e) { out.eventsource = false; }

        // WebSocket（含被动监听接收消息）
        try {
            const OrigWS = PAGE.WebSocket;
            if (typeof OrigWS === 'function') {
                const NewWS = function (url, protocols) {
                    log('websocket.new', shortUrl(url));
                    const ws = protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
                    try {
                        ws.addEventListener('message', function (ev) {
                            log('ws.message', safe(ev && ev.data, 800));
                        });
                    } catch (e) {}
                    try {
                        const origSend = ws.send.bind(ws);
                        ws.send = function (data) {
                            try { log('websocket.send', safe(data, 400)); } catch (e) {}
                            return origSend(data);
                        };
                    } catch (e) {}
                    return ws;
                };
                NewWS.prototype = OrigWS.prototype;
                PAGE.WebSocket = NewWS;
                out.websocket = true;
            }
        } catch (e) { out.websocket = false; }
    }

    // ---------- 5. 事件 / 存储 / 历史钩子 ----------
    function installStateHooks() {
        const out = envCheck.hooks;

        // dispatchEvent（CustomEvent 全记；具名事件按预设过滤）
        try {
            const origDispatch = PAGE.EventTarget.prototype.dispatchEvent;
            PAGE.EventTarget.prototype.dispatchEvent = function (ev) {
                try {
                    const t = (ev && ev.type) || '';
                    const isCustom = typeof PAGE.CustomEvent !== 'undefined' && ev instanceof PAGE.CustomEvent;
                    const ef = cfg.eventFilter;
                    if (isCustom || (ef && ef.test(t))) {
                        log('dispatch', {
                            target: describeEl(this),
                            type: t,
                            detail: isCustom ? safe(ev.detail, 500) : undefined,
                        });
                    }
                } catch (e) {}
                return origDispatch.apply(this, arguments);
            };
            out.dispatch = true;
        } catch (e) { out.dispatch = false; }

        // localStorage / sessionStorage
        try {
            const SProto = PAGE.Storage && PAGE.Storage.prototype;
            if (SProto) {
                const origSet = SProto.setItem, origRemove = SProto.removeItem;
                SProto.setItem = function (k, v) {
                    try { const f = cfg.storageFilter; if (f && f.test(String(k))) log('storage.set', { key: String(k), value: safe(v) }); } catch (e) {}
                    return origSet.apply(this, arguments);
                };
                SProto.removeItem = function (k) {
                    try { const f = cfg.storageFilter; if (f && f.test(String(k))) log('storage.remove', { key: String(k) }); } catch (e) {}
                    return origRemove.apply(this, arguments);
                };
                out.storage = true;
            }
        } catch (e) { out.storage = false; }

        // history / hash
        try {
            const H = PAGE.history;
            if (H) {
                const oPush = H.pushState, oRep = H.replaceState;
                H.pushState = function (s, t2, u) {
                    try { log('history.push', { url: u == null ? shortUrl(location.href) : shortUrl(u) }); } catch (e) {}
                    return oPush.apply(this, arguments);
                };
                H.replaceState = function (s, t2, u) {
                    try { log('history.replace', { url: u == null ? shortUrl(location.href) : shortUrl(u) }); } catch (e) {}
                    return oRep.apply(this, arguments);
                };
                out.history = true;
            }
        } catch (e) { out.history = false; }
        try {
            PAGE.addEventListener('popstate', function () { log('history.pop', { url: shortUrl(location.href) }); }, true);
            PAGE.addEventListener('hashchange', function () { log('history.hash', { url: shortUrl(location.href) }); }, true);
        } catch (e) {}
    }

    // ---------- 6. DOM 监视（按预设选择器挂 MutationObserver） ----------
    function attachDomWatch() {
        (cfg.domWatch || []).forEach(function (w) {
            try {
                if (w.__attached) return;
                const root = document.querySelector(w.selector);
                if (!root) return;
                w.__attached = true;
                const mo = new MutationObserver(function (muts) {
                    try {
                        if (w.listSelector) {
                            const ids = [];
                            root.querySelectorAll(w.listSelector).forEach(function (b) {
                                ids.push(b.id || describeEl(b));
                            });
                            const key = ids.join(',');
                            if (w.__lastKey !== key) {
                                w.__lastKey = key;
                                log('dom.tabs', { label: w.label, tabs: key || '(空)' });
                            }
                        } else {
                            let added = 0, removed = 0;
                            const firstAdd = [];
                            muts.forEach(function (m) {
                                added += m.addedNodes.length;
                                removed += m.removedNodes.length;
                                m.addedNodes.forEach(function (n) {
                                    if (firstAdd.length < 3 && n.nodeType === 1) firstAdd.push(describeEl(n));
                                });
                            });
                            log('dom.watch', { label: w.label, added: added, removed: removed, firstAdd: firstAdd });
                        }
                    } catch (e) {}
                });
                mo.observe(root, { childList: true, subtree: true });
                log('probe', 'DOM 监视已挂载: ' + w.label + ' → ' + w.selector);
            } catch (e) {}
        });
    }

    function startDomWatchLoop() {
        let attempts = 0;
        const timer = setInterval(function () {
            attempts++;
            attachDomWatch();
            const all = (cfg.domWatch || []).every(w => w.__attached);
            if (all || attempts >= 120) clearInterval(timer);
        }, 800);
    }

    // ---------- 7. 区域 HTML 快照 ----------
    function takeSnapshots() {
        const arr = [];
        (cfg.snapshot || []).forEach(function (s) {
            try {
                const els = document.querySelectorAll(s.selector);
                if (!els.length) { arr.push({ label: s.label, selector: s.selector, error: '未找到元素' }); return; }
                let taken = 0;
                els.forEach(function (el, i) {
                    if (arr.length >= 10) return;
                    if (s.max && taken >= s.max) return;
                    if (s.filterText && !s.filterText.test(el.textContent || '')) return;
                    taken++;
                    arr.push({
                        label: s.label + (i ? '#' + (i + 1) : ''),
                        selector: s.selector,
                        html: safe(el.outerHTML, s.limit || 4000),
                    });
                });
            } catch (e) {
                arr.push({ label: s.label, selector: s.selector, error: String(e && e.message) });
            }
        });
        return arr;
    }

    // ---------- 8. 代码探查（webpack chunk 信标扫描，只读已加载进内存的代码文本） ----------
    function listChunkGlobals() {
        const out = {};
        try {
            Object.getOwnPropertyNames(PAGE).forEach(function (k) {
                if (/chunk/i.test(k)) {
                    const v = PAGE[k];
                    out[k] = Array.isArray(v) ? 'array(len=' + v.length + ')' : typeof v;
                }
            });
        } catch (e) {}
        return out;
    }

    function tryGrabRequire(chunk) {
        try {
            if (!chunk || typeof chunk.push !== 'function') return null;
            let req = null;
            chunk.push([['__up_probe__'], {}, function (r) { req = r; }]);
            return req;
        } catch (e) { return null; }
    }

    function collectFactories(chunk) {
        const mods = [];
        function scanObj(obj, depth) {
            if (!obj || typeof obj !== 'object' || depth > 3) return;
            Object.keys(obj).forEach(function (id) {
                const f = obj[id];
                if (typeof f === 'function' && mods.length < 8000) mods.push({ id: id, f: f });
                else if (f && typeof f === 'object') scanObj(f, depth + 1);
            });
        }
        if (Array.isArray(chunk)) {
            chunk.forEach(function (entry) {
                if (Array.isArray(entry)) {
                    entry.forEach(function (part) {
                        if (part && typeof part === 'object' && !Array.isArray(part)) scanObj(part, 0);
                    });
                } else if (entry && typeof entry === 'object') {
                    scanObj(entry, 0);
                }
            });
        } else if (chunk && typeof chunk === 'object') {
            scanObj(chunk, 0);
        }
        return mods;
    }

    function hitPattern(pattern, src) {
        try {
            pattern.lastIndex = 0;
            const m = pattern.exec(src);
            pattern.lastIndex = 0;
            return m;
        } catch (e) { return null; }
    }

    function scanAllChunks(pattern) {
        const result = { chunkGlobals: listChunkGlobals(), perChunk: {} };
        if (!pattern) { result.skipped = '未配置信标（beacons），跳过 chunk 扫描；可用 __probe.scan(/正则/) 临时扫描'; return result; }
        try {
            Object.getOwnPropertyNames(PAGE).forEach(function (k) {
                if (!/chunk/i.test(k)) return;
                const chunk = PAGE[k];
                const req = tryGrabRequire(chunk);
                const mods = collectFactories(chunk);
                const beacons = [];
                let scanned = 0;
                mods.forEach(function (m) {
                    if (beacons.length >= 25) return;
                    scanned++;
                    let src = '';
                    try { src = Function.prototype.toString.call(m.f); } catch (e) { return; }
                    const hit = hitPattern(pattern, src);
                    if (hit) {
                        beacons.push({
                            id: m.id,
                            pattern: hit[0],
                            snippet: src.slice(Math.max(0, hit.index - 150), hit.index + 250),
                        });
                    }
                });
                result.perChunk[k] = { requireOk: !!req, factoriesScanned: scanned, beacons: beacons };
            });
        } catch (e) { result.error = String(e && e.message); }
        return result;
    }

    function dumpBeaconExports(pattern) {
        const out = {};
        if (!pattern) return { skipped: '未配置信标，跳过导出读取' };
        try {
            Object.getOwnPropertyNames(PAGE).forEach(function (k) {
                if (!/chunk/i.test(k)) return;
                const chunk = PAGE[k];
                const req = tryGrabRequire(chunk);
                if (!req) { out[k] = { error: 'require 不可用' }; return; }
                const mods = collectFactories(chunk);
                const dumped = [];
                mods.forEach(function (m) {
                    if (dumped.length >= 4) return;
                    let src = '';
                    try { src = Function.prototype.toString.call(m.f); } catch (e) { return; }
                    if (!hitPattern(pattern, src)) return;
                    try {
                        const exp = req(m.id);
                        const shape = {};
                        Object.getOwnPropertyNames(exp || {}).slice(0, 40).forEach(function (name) {
                            let v;
                            try { v = exp[name]; } catch (e) { return; }
                            if (typeof v === 'function') {
                                let fsrc = '';
                                try { fsrc = Function.prototype.toString.call(v); } catch (e) {}
                                shape[name] = { type: 'function', src: fsrc.slice(0, 600) };
                            } else if (v && typeof v === 'object') {
                                shape[name] = { type: 'object', keys: Object.keys(v).slice(0, 25) };
                            } else {
                                shape[name] = { type: typeof v, value: safe(v, 80) };
                            }
                        });
                        dumped.push({ id: m.id, exports: shape });
                    } catch (e) {
                        dumped.push({ id: m.id, error: 'require 失败: ' + (e && e.message) });
                    }
                });
                out[k] = { dumped: dumped };
            });
        } catch (e) { out.error = String(e && e.message); }
        return out;
    }

    // ---------- 9. 元素探查（点选 → 选择器建议 + React/Vue 信息；只读，不触发页面行为） ----------
    let inspecting = false;
    let INSPECTED = null;

    function cssEscapeStr(s) {
        try { return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/([^\w-])/g, '\\$1'); } catch (e) { return s; }
    }

    function cssPath(el) {
        try {
            const parts = [];
            let node = el, depth = 0;
            while (node && node.nodeType === 1 && depth < 6 && node !== document.documentElement) {
                let part = node.tagName.toLowerCase();
                if (node.id) { parts.unshift(part + '#' + cssEscapeStr(node.id)); break; }
                const cls = typeof node.className === 'string'
                    ? node.className.trim().split(/\s+/).filter(Boolean).slice(0, 2)
                    : [];
                if (cls.length) part += '.' + cls.map(cssEscapeStr).join('.');
                const parent = node.parentElement;
                if (parent) {
                    const sibs = Array.prototype.filter.call(parent.children, function (c) { return c.tagName === node.tagName; });
                    if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(node) + 1) + ')';
                }
                parts.unshift(part);
                node = parent;
                depth++;
            }
            return parts.join(' > ');
        } catch (e) { return '(生成失败)'; }
    }

    function buildSelectors(el) {
        const out = [];
        try {
            if (el.id) out.push('#' + cssEscapeStr(el.id));
            const aria = el.getAttribute && el.getAttribute('aria-label');
            if (aria) out.push('[aria-label="' + aria.replace(/"/g, '\\"') + '"]');
            const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
            if (cls.length) out.push(el.tagName.toLowerCase() + '.' + cls.map(cssEscapeStr).join('.'));
            out.push(cssPath(el));
        } catch (e) {}
        return out.filter(Boolean);
    }

    function ancestorChain(el, max) {
        const arr = [];
        let n = el && el.parentElement;
        while (n && arr.length < (max || 8)) {
            arr.push({ el: describeEl(n), id: n.id || undefined });
            n = n.parentElement;
        }
        return arr;
    }

    function inspectElement(el) {
        const info = {
            time: new Date().toISOString(),
            el: describeEl(el),
            tag: el.tagName ? el.tagName.toLowerCase() : undefined,
            id: el.id || undefined,
            classList: typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 8) : undefined,
            text: safe(el.textContent, 120),
            aria: (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'))) || undefined,
            selectors: buildSelectors(el),
            ancestors: ancestorChain(el, 8),
        };
        try {
            const keys = Object.keys(el);
            const pk = keys.find(function (k) { return k.indexOf('__reactProps$') === 0; });
            const fk = keys.find(function (k) { return k.indexOf('__reactFiber$') === 0; });
            if (pk && el[pk]) {
                const p = el[pk];
                const rp = { source: pk, keys: Object.keys(p).slice(0, 25) };
                ['onClick', 'onMouseDown', 'onMouseUp', 'onSubmit'].forEach(function (n) {
                    if (typeof p[n] === 'function') {
                        let s = '';
                        try { s = Function.prototype.toString.call(p[n]); } catch (e) {}
                        rp[n] = s.slice(0, 600);
                    }
                });
                info.reactProps = rp;
            }
            if (fk && el[fk]) {
                const f = el[fk];
                let compName;
                try {
                    compName = (f.return && f.return.type && (f.return.type.displayName || f.return.type.name))
                        || (f.type && (f.type.displayName || f.type.name));
                } catch (e) {}
                let propKeys;
                try { propKeys = f.memoizedProps ? Object.keys(f.memoizedProps).slice(0, 25) : undefined; } catch (e) {}
                info.reactFiber = { component: compName || undefined, memoizedPropsKeys: propKeys };
            }
        } catch (e) {}
        try { if (el.__vue__ || el.__vueParentComponent) info.vue = { detected: true }; } catch (e) {}
        return info;
    }

    function inspectClick(e) {
        try { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); } catch (e2) {}
        setInspect(false);
        try {
            INSPECTED = inspectElement(e.target);
            log('inspect', { el: INSPECTED.el, selectors: INSPECTED.selectors });
        } catch (err) {
            INSPECTED = { error: String(err && err.message) };
        }
        previewText(JSON.stringify(INSPECTED, null, 2));
    }

    function inspectCancel(e) { if (e && e.key === 'Escape') setInspect(false); }

    function setInspect(on) {
        inspecting = on;
        try {
            if (on) {
                document.addEventListener('click', inspectClick, true);
                document.addEventListener('keydown', inspectCancel, true);
                setStatus('探查模式：点击页面任意元素（该点击不会传给页面），Esc 取消');
            } else {
                document.removeEventListener('click', inspectClick, true);
                document.removeEventListener('keydown', inspectCancel, true);
                setStatus('');
            }
        } catch (e) {}
    }

    // ---------- 10. 可点击元素信标扫描（泛化旧版“chat 按钮 dump”） ----------
    function scanBeaconElements() {
        const out = [];
        if (!cfg.beacons) return out;
        try {
            const els = document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"], [onclick]');
            let checked = 0;
            els.forEach(function (el) {
                if (out.length >= 15 || checked >= 800) return;
                checked++;
                if (el.closest && el.closest('#universal-probe-panel')) return;
                const sig = [
                    el.getAttribute('aria-label') || '',
                    el.getAttribute('title') || '',
                    el.id || '',
                    typeof el.className === 'string' ? el.className : '',
                    safe(el.textContent, 60) || '',
                ].join(' ');
                if (!hitPattern(cfg.beacons, sig)) return;
                const item = {
                    el: describeEl(el),
                    aria: el.getAttribute('aria-label') || el.getAttribute('title') || undefined,
                    text: safe(el.textContent, 60),
                    path: cssPath(el),
                };
                try {
                    const pk = Object.keys(el).find(function (k) { return k.indexOf('__reactProps$') === 0; });
                    if (pk && el[pk] && typeof el[pk].onClick === 'function') {
                        item.reactHandler = Function.prototype.toString.call(el[pk].onClick).slice(0, 400);
                    }
                } catch (e) {}
                out.push(item);
            });
        } catch (e) {}
        return out;
    }

    // ---------- 10.5 犯罪页专项诊断（Crime Morale 失效排查；纯只读 DOM/存储/已捕获数据汇总） ----------
    function countSel(sel) {
        try { return document.querySelectorAll(sel).length; } catch (e) { return -1; }
    }

    function samplePrefix(prefix) {
        try {
            const els = document.querySelectorAll('[class*="' + prefix + '"]');
            const names = [];
            for (let i = 0; i < els.length && names.length < 3; i++) {
                const c = typeof els[i].className === 'string' ? els[i].className.trim() : '';
                const hit = c.split(/\s+/).filter(function (x) { return x.indexOf(prefix) !== -1; })[0];
                if (hit && names.indexOf(hit) === -1) names.push(hit);
            }
            return { count: els.length, names: names };
        } catch (e) { return { error: String(e && e.message) }; }
    }

    function readLocalKeys(prefix) {
        const out = {};
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && k.indexOf(prefix) === 0) out[k] = safe(localStorage.getItem(k), 120);
            }
        } catch (e) {}
        return out;
    }

    function buildDiagnose() {
        const d = {
            time: new Date().toISOString(),
            url: shortUrl(location.href),
            preset: cfg.name,
            readyState: document.readyState,
            env: { sandbox: envCheck.sandbox, pageWorldWrite: envCheck.pageWorldWrite },
        };

        // 1) Crime Morale 脚本留下的可观测痕迹
        const styleEl = document.getElementById('CRIME-MORALE-STYLE');
        const moraleEl = document.getElementById('crime-morale-value');
        d.crimeMorale = {
            pageWindowFlag: (function () { try { return !!PAGE.CRIME_MORALE_INJECTED; } catch (e) { return '?'; } })(),
            styleTag: !!styleEl,
            styleLen: styleEl ? (styleEl.textContent || '').length : 0,
            moraleEl: !!moraleEl,
            moraleText: moraleEl ? safe(moraleEl.textContent, 40) : null,
            appHeader: countSel('.crimes-app-header'),
            pageJQuery: (function () { try { return typeof PAGE.jQuery + '/' + typeof PAGE.$; } catch (e) { return '?'; } })(),
            cmMarks: {
                'cm-sc-seen': countSel('.cm-sc-seen'),
                'cm-bg-seen': countSel('.cm-bg-seen'),
                'cm-sc-info': countSel('.cm-sc-info'),
                'cm-sc-hint': countSel('.cm-sc-hint'),
                'cm-sc-scale': countSel('.cm-sc-scale'),
                '[data-cm-action]': countSel('[data-cm-action]'),
                '[data-cm-id]': countSel('[data-cm-id]'),
            },
            localStorage: readLocalKeys('CRIME_MORALE_'),
        };

        // 2) DOM：根容器 + 原脚本写死的旧哈希 vs 前缀通配 + 当前真实类名
        d.dom = {
            roots: {
                '.scamming-root': countSel('.scamming-root'),
                '.burglary-root': countSel('.burglary-root'),
                '.pickpocketing-root': countSel('.pickpocketing-root'),
                '.crime-option': countSel('.crime-option'),
                '.response-type-button': countSel('.response-type-button'),
            },
            oldExact: {
                'span.email___ga8BY': countSel('span.email___ga8BY'),
                '.cell___ZwSaW': countSel('.cell___ZwSaW'),
                '.scraperPhisher___lS7va': countSel('.scraperPhisher___lS7va'),
                '.optionWithLevelRequirement___CojuV': countSel('.optionWithLevelRequirement___CojuV'),
                '.virtualList___noLef': countSel('.virtualList___noLef'),
                '.emailAddresses___ky_qG': countSel('.emailAddresses___ky_qG'),
                '.commitButtonSection___wJfnI': countSel('.commitButtonSection___wJfnI'),
                '.title___kOWyb': countSel('.title___kOWyb'),
                '.crimeOptionSection___hslpu': countSel('.crimeOptionSection___hslpu'),
                '.lastOfGroup___YNUeQ': countSel('.lastOfGroup___YNUeQ'),
            },
            prefixWildcard: {},
        };
        ['email___', 'cell___', 'scraperPhisher___', 'optionWithLevelRequirement___', 'virtualList___',
            'emailAddresses___', 'commitButtonSection___', 'title___', 'crimeOptionSection___',
            'lastOfGroup___', 'levelLabel___', 'separator___'].forEach(function (p) {
            d.dom.prefixWildcard[p] = samplePrefix(p);
        });

        // 3) 网络：crimesData 请求形态与响应 schema 摘要
        d.network = {
            fetchAtProbeInstall: DIAG.fetchAtInstall,
            crimesRequests: DIAG.reqs,
            crimesResponses: DIAG.resps,
        };

        // 4) 自动判读（只给方向，最终以事实字段为准）
        const cm = d.crimeMorale, oldE = d.dom.oldExact, pw = d.dom.prefixWildcard;
        const v = [];
        if (!cm.styleTag) {
            v.push('NO_STYLE_TAG: 没有 #CRIME-MORALE-STYLE —— 脚本未注入，或注入后很早抛错（先查管理器是否启用/开发者模式）');
        } else {
            if (cm.appHeader > 0 && !cm.moraleEl) {
                v.push('STYLE_OK_NO_MORALE: 样式已注入且页头存在，但没有 #crime-morale-value —— 优先怀疑 $ / jQuery 未加载（@require unpkg 失败）');
            }
            if (cm.moraleEl && cm.moraleText === '-') {
                v.push('MORALE_PLACEHOLDER: Morale 节点在但值是 "-" —— 没收到含 DB.demMod 的响应，或 GM 存储里还没值');
            }
            if (pw['email___'].count > 0 && oldE['span.email___ga8BY'] === 0) {
                v.push('EMAIL_HASH_STALE: 页面上有 email___ 元素，但旧选择器 span.email___ga8BY 命中 0 —— _refreshTarget 必然拿不到 email');
            }
            if (pw['cell___'].count > 0 && oldE['.cell___ZwSaW'] === 0) {
                v.push('CELL_HASH_STALE: 页面上有 cell___ 元素，但 .cell___ZwSaW 命中 0');
            }
            if (pw['email___'].count > 0 && cm.cmMarks['cm-sc-seen'] === 0) {
                v.push('OBSERVER_NOT_RAN: 目标卡片已渲染但没有任何 .cm-sc-seen —— start() 抛错（$ 缺失 / .scamming-root 不存在）或 crimeType 没按 12 进 onCrimeData');
            }
            if (cm.cmMarks['cm-sc-hint'] > 0) {
                v.push('HINTS_RENDERED: 已有 cm-sc-hint，脚本提示功能生效（对照是否只是个别目标未匹配）');
            }
        }
        if (!Object.keys(cm.localStorage).length) {
            v.push('NO_LOCAL_KEYS: 没有 CRIME_MORALE_* 本地键（PC 走 GM 存储时属正常，不代表没运行）');
        }
        if (!d.network.crimesRequests.length) {
            v.push('NO_CRIMESDATA_SEEN: 探针未捕获到 crimesData 请求 —— 请先产生一次犯罪页请求（切页签/发垃圾邮件/等轮询）再点诊断');
        }
        d.verdict = v;
        return d;
    }

    // ---------- 10.6 普照助手调研采集（档案页 Send Money / 物品页 Send 面板 / 成功提示；全程只读） ----------
    // 只观察 DOM 变化并采样：不写输入框、不点按钮、不自行发请求。结论只给 AI 用于 M3 DOM 适配层。
    const GW = {
        started: false,
        logs: [],
        maxLogs: 24,
        cashEl: null,
        pbText: '',
        confirmBtn: null,
        actEl: null,
        actSig: '',
        seenItemRow: false,
        succSeen: {},
        scanTimer: null,
    };

    function gwKind() {
        try {
            if (/torn\.com\/profiles\.php\?XID=/i.test(location.href)) return 'profile';
            if (/torn\.com\/item\.php/i.test(location.href)) return 'item';
        } catch (e) {}
        return 'other';
    }

    function isGiveawayPage() {
        try {
            return /https?:\/\/(www\.)?torn\.com\/(profiles\.php\?XID=|item\.php)/i.test(location.href);
        } catch (e) { return false; }
    }

    function gwAttrInfo(el) {
        const attrs = {};
        try {
            Array.prototype.forEach.call(el.attributes || [], function (a) {
                if (/^(id|class|name|type|value|placeholder|aria-label|role|href|data-.*)$/i.test(a.name)) {
                    attrs[a.name] = safe(a.value, 160);
                }
            });
        } catch (e) {}
        return attrs;
    }

    function gwInputsInfo(root) {
        const out = [];
        if (!root) return out;
        try {
            const els = root.querySelectorAll('input, textarea, select');
            for (let i = 0; i < els.length && i < 14; i++) {
                const el = els[i];
                const item = {
                    tag: el.tagName.toLowerCase(),
                    attrs: gwAttrInfo(el),
                    path: cssPath(el),
                    html: safe(el.outerHTML, 700),
                };
                try { item.value = String(el.value == null ? '' : el.value).slice(0, 80); } catch (e) {}
                out.push(item);
            }
        } catch (e) {}
        return out;
    }

    function gwButtonsInfo(root) {
        const out = [];
        if (!root) return out;
        try {
            const els = root.querySelectorAll('button, a, input[type="submit"], input[type="button"], [role="button"]');
            for (let i = 0; i < els.length && i < 12; i++) {
                const el = els[i];
                out.push({
                    tag: el.tagName.toLowerCase(),
                    attrs: gwAttrInfo(el),
                    path: cssPath(el),
                    text: safe(el.textContent, 80),
                    html: safe(el.outerHTML, 700),
                });
            }
        } catch (e) {}
        return out;
    }

    function gwSuccessCandidates() {
        const out = [];
        const seen = {};
        try {
            const sels = ['p', '.profile-buttons-dialog .text', '[role="alert"]', '[class*="success"]', '[class*="Success"]', '[class*="notify"]', '[class*="message"]'];
            for (let i = 0; i < sels.length; i++) {
                let els;
                try { els = document.querySelectorAll(sels[i]); } catch (e) { continue; }
                for (let j = 0; j < els.length && out.length < 8; j++) {
                    const el = els[j];
                    if (!el || (el.closest && el.closest('#universal-probe-panel'))) continue;
                    const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
                    if (!txt || txt.length > 600 || !/You sent/i.test(txt)) continue;
                    // 只取最内层命中节点，避免父容器重复
                    let hasChildHit = false;
                    for (let k = 0; k < el.children.length; k++) {
                        if (/You sent/i.test(el.children[k].textContent || '')) { hasChildHit = true; break; }
                    }
                    if (hasChildHit) continue;
                    const key = txt.slice(0, 220);
                    if (seen[key]) continue;
                    seen[key] = 1;
                    out.push({
                        tag: el.tagName.toLowerCase(),
                        attrs: gwAttrInfo(el),
                        path: cssPath(el),
                        text: txt.slice(0, 260),
                        html: safe(el.outerHTML, 2000),
                    });
                }
            }
        } catch (e) {}
        return out;
    }

    function gwPushLog(kind, data) {
        try {
            const entry = Object.assign({ ms: Date.now() - T0, kind: kind }, data || {});
            GW.logs.push(entry);
            while (GW.logs.length > GW.maxLogs) GW.logs.shift();
            const txt = entry.text ? ' · ' + String(entry.text).slice(0, 48) : '';
            try { if (panel) setStatus('[普照抓取] 已捕获 ' + kind + txt); } catch (e) {}
        } catch (e) {}
    }

    function gwRelevantNode(n) {
        try {
            if (!n || n.nodeType !== 1) return false;
            if (n.id === 'universal-probe-panel') return false;
            if (n.closest && n.closest('#universal-probe-panel')) return false;
            const sel = '.send-cash, .send-act, .profile-buttons-dialog, button.confirm-action, li[data-item]';
            if (n.matches && n.matches(sel)) return true;
            if (n.querySelector && n.querySelector(sel)) return true;
            const txt = n.textContent || '';
            if (txt.length > 0 && txt.length < 500 && /You sent/i.test(txt)) return true;
        } catch (e) {}
        return false;
    }

    function gwScanDom() {
        if (!isGiveawayPage()) return;
        try {
            // 1) 现金发送弹窗：.send-cash（每次新节点记录一次）
            const cash = document.querySelector('.send-cash');
            if (cash) {
                if (GW.cashEl !== cash) {
                    GW.cashEl = cash;
                    gwPushLog('cash-dialog', {
                        selector: '.send-cash',
                        path: cssPath(cash),
                        text: safe(cash.textContent, 160),
                        html: safe(cash.outerHTML, 8000),
                        inputs: gwInputsInfo(cash),
                        buttons: gwButtonsInfo(cash),
                    });
                }
            } else {
                GW.cashEl = null;
            }

            // 2) 档案页按钮弹窗 / 成功提示：.profile-buttons-dialog
            const pb = document.querySelector('.profile-buttons-dialog');
            if (pb) {
                const txt = String(pb.textContent || '').replace(/\s+/g, ' ').trim();
                if (txt && GW.pbText !== txt) {
                    GW.pbText = txt;
                    gwPushLog('profile-dialog', {
                        selector: '.profile-buttons-dialog',
                        path: cssPath(pb),
                        text: safe(txt, 260),
                        html: safe(pb.outerHTML, 4000),
                    });
                }
            } else {
                GW.pbText = '';
            }

            // 3) 确认按钮：button.confirm-action
            const cb = document.querySelector('button.confirm-action');
            if (cb) {
                if (GW.confirmBtn !== cb) {
                    GW.confirmBtn = cb;
                    gwPushLog('confirm-action', {
                        selector: 'button.confirm-action',
                        path: cssPath(cb),
                        text: safe(cb.textContent, 80),
                        html: safe(cb.outerHTML, 800),
                    });
                }
            } else {
                GW.confirmBtn = null;
            }

            // 4) 物品发送面板：.send-act（节点变化或 class / h5 变化时记录）
            const act = document.querySelector('.send-act');
            if (act) {
                const h5 = act.querySelector('h5');
                const sig = String(act.className || '') + '|' + (h5 ? String(h5.textContent || '').trim() : '');
                if (GW.actEl !== act || GW.actSig !== sig) {
                    GW.actEl = act;
                    GW.actSig = sig;
                    gwPushLog('item-send-act', {
                        selector: '.send-act',
                        classes: act.className,
                        h5: h5 ? safe(h5.textContent, 120) : null,
                        path: cssPath(act),
                        text: safe(act.textContent, 200),
                        html: safe(act.outerHTML, 8000),
                        inputs: gwInputsInfo(act),
                    });
                }
            } else {
                GW.actEl = null;
                GW.actSig = '';
            }

            // 5) 物品行样本（一次）
            if (!GW.seenItemRow) {
                const row = document.querySelector('.items-wrap li[data-item], li[data-item]');
                if (row) {
                    GW.seenItemRow = true;
                    gwPushLog('item-row', {
                        selector: 'li[data-item]',
                        dataItem: row.getAttribute('data-item'),
                        path: cssPath(row),
                        html: safe(row.outerHTML, 4000),
                    });
                }
            }

            // 6) 成功提示（文本含 You sent）
            const succ = gwSuccessCandidates();
            for (let i = 0; i < succ.length; i++) {
                const s = succ[i];
                const key = s.text.slice(0, 180);
                if (GW.succSeen[key]) continue;
                GW.succSeen[key] = 1;
                gwPushLog('success-text', s);
            }
        } catch (e) {}
    }

    function gwScheduleScan() {
        if (GW.scanTimer) return;
        GW.scanTimer = setTimeout(function () { GW.scanTimer = null; gwScanDom(); }, 60);
    }

    function setupGiveawayObserver() {
        if (GW.started) return;
        if (!document.body) return;
        GW.started = true;
        try {
            const obs = new MutationObserver(function (muts) {
                let hit = false;
                try {
                    for (let i = 0; i < muts.length && !hit; i++) {
                        const m = muts[i];
                        const t = m.target;
                        if (t && t.nodeType === 1 && t.closest && t.closest('#universal-probe-panel')) continue;
                        if (t && t.nodeType !== 1 && t.parentElement && t.parentElement.closest && t.parentElement.closest('#universal-probe-panel')) continue;
                        if (m.type === 'childList') {
                            const nodes = m.addedNodes || [];
                            for (let j = 0; j < nodes.length && !hit; j++) {
                                if (gwRelevantNode(nodes[j])) hit = true;
                            }
                        } else if (m.type === 'attributes') {
                            if (gwRelevantNode(t) || (t.parentElement && gwRelevantNode(t.parentElement))) hit = true;
                        } else if (m.type === 'characterData') {
                            const p = t.parentElement;
                            if (p) {
                                const txt = p.textContent || '';
                                if (txt.length > 0 && txt.length < 500 && /You sent/i.test(txt)) hit = true;
                            }
                        }
                    }
                } catch (e) {}
                if (hit) gwScheduleScan();
            });
            obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], characterData: true });
            setTimeout(gwScanDom, 500);
        } catch (e) {}
    }

    function gwSelectorCounts() {
        const sels = [
            '.send-cash', '.send-cash .input-money-group input', 'input.send-cash-message-input',
            'button.confirm-action', '.profile-buttons-dialog', '.profile-buttons-dialog .text',
            '.items-wrap', '.items-wrap li[data-item]', 'li[data-item]',
            '.send-act', '.send-act.msg-active', '.send-act h5',
            '.send-act input.user-id', '.send-act input.amount', '.send-act input.message',
        ];
        const out = {};
        for (let i = 0; i < sels.length; i++) {
            try { out[sels[i]] = document.querySelectorAll(sels[i]).length; } catch (e) { out[sels[i]] = -1; }
        }
        return out;
    }

    function buildGiveawayReport() {
        const kind = gwKind();
        const cash = document.querySelector('.send-cash');
        const pb = document.querySelector('.profile-buttons-dialog');
        const act = document.querySelector('.send-act');
        const row = document.querySelector('.items-wrap li[data-item], li[data-item]');
        const honor = document.querySelector('span.honor-text');
        const xidMatch = /[?&]XID=(\d+)/i.exec(location.href);
        const report = {
            time: new Date().toISOString(),
            url: location.href,
            pageKind: kind,
            urlXid: xidMatch ? xidMatch[1] : null,
            preset: cfg.name,
            counts: gwSelectorCounts(),
            cash: {
                honorText: honor ? safe(honor.textContent, 60) : null,
                dialog: cash ? {
                    path: cssPath(cash),
                    html: safe(cash.outerHTML, 10000),
                    inputs: gwInputsInfo(cash),
                    buttons: gwButtonsInfo(cash),
                } : null,
                profileDialog: pb ? {
                    path: cssPath(pb),
                    text: safe(String(pb.textContent || '').replace(/\s+/g, ' ').trim(), 300),
                    html: safe(pb.outerHTML, 5000),
                } : null,
                confirmActions: gwButtonsInfo(document).filter(function (b) {
                    return /confirm-action/.test(String(b.attrs && b.attrs['class'] || ''));
                }),
            },
            item: {
                itemsWrap: (function () {
                    const w = document.querySelector('.items-wrap');
                    return w ? { path: cssPath(w), classes: w.className, childCount: w.children.length } : null;
                })(),
                itemRowSample: row ? {
                    path: cssPath(row),
                    dataItem: row.getAttribute('data-item'),
                    html: safe(row.outerHTML, 4000),
                } : null,
                sendAct: act ? {
                    path: cssPath(act),
                    classes: act.className,
                    h5: (function () { const h = act.querySelector('h5'); return h ? safe(h.textContent, 120) : null; })(),
                    html: safe(act.outerHTML, 10000),
                    inputs: gwInputsInfo(act),
                } : null,
            },
            successCandidates: gwSuccessCandidates(),
            logs: GW.logs.slice(),
        };
        const v = [];
        if (kind === 'profile') {
            if (!cash) v.push('NO_SEND_CASH: 当前没有 .send-cash —— 先在档案页点开 Send Money 弹窗（打开即可、不要点确认），再点「普照抓取」');
            if (cash) {
                if (!cash.querySelector('.input-money-group input')) v.push('NO_AMOUNT_INPUT: .send-cash 里没有 .input-money-group input —— 金额选择器可能已改，看 cash.dialog.html');
                if (!cash.querySelector('input.send-cash-message-input')) v.push('NO_MESSAGE_INPUT: .send-cash 里没有 input.send-cash-message-input —— 留言选择器可能已改');
            }
            const hasSuccess = GW.logs.some(function (l) { return l.kind === 'profile-dialog' && /You sent/i.test(String(l.text || '')); });
            if (!hasSuccess) v.push('NO_CASH_SUCCESS_YET: 还没捕获到含 You sent 的 .profile-buttons-dialog —— 手动发一笔后等提示出现（或消失前）再抓一次');
        } else if (kind === 'item') {
            if (!document.querySelector('.items-wrap')) v.push('NO_ITEMS_WRAP: 没找到 .items-wrap —— 可能未展开物品分类或页面结构已变');
            if (!act) v.push('NO_SEND_ACT: 当前没有 .send-act —— 先在物品页点开某物品的 Send 面板再抓');
            if (act) {
                if (!act.querySelector('h5')) v.push('NO_SEND_ACT_H5: .send-act 里没有 h5（物品名标题可能已改）');
                if (!act.querySelector('input.user-id') || !act.querySelector('input.amount')) v.push('NO_SEND_ACT_INPUTS: .send-act 里缺 input.user-id / input.amount —— 看 item.sendAct.html');
            }
            const hasItemSuccess = GW.logs.some(function (l) { return l.kind === 'success-text' && /You sent/i.test(String(l.text || '')); });
            if (!hasItemSuccess) v.push('NO_ITEM_SUCCESS_YET: 还没捕获到成功提示 —— 手动发 1 个便宜物品后提示出现时再抓一次');
        } else {
            v.push('NOT_GIVEAWAY_PAGE: 当前不是 profiles.php?XID= 或 item.php 页面');
        }
        report.verdict = v;
        return report;
    }

    // ---------- 11. 分层报告 ----------
    function collectEvents(q) {
        const matched = [];
        LOG.forEach(function (e, i) {
            if (q) {
                if (q.indexOf('type:') === 0) {
                    if (e.type !== q.slice(5)) return;
                } else {
                    const s = e.type + ' ' + safe(e.data, 400);
                    if (s.indexOf(q) === -1) return;
                }
            }
            matched.push({ i: i, ms: e.t - T0, type: e.type, data: e.data });
        });
        const total = matched.length;
        if (matched.length > 400) matched.length = 400; // L2 上限防爆炸
        return { events: matched, total: total, truncated: total > 400 };
    }

    function buildL1() {
        const counts = {};
        LOG.forEach(function (e) { counts[e.type] = (counts[e.type] || 0) + 1; });
        const urls = [];
        const seen = {};
        let overflow = false;
        LOG.forEach(function (e) {
            const d = e.data || {};
            const u = d.url || (typeof d === 'string' ? d.slice(0, 120) : (d.req ? String(d.req).split(' ')[1] : null));
            if (!u) return;
            const key = e.type + '|' + u;
            if (seen[key]) return;
            seen[key] = 1;
            if (urls.length >= 120) { overflow = true; return; }
            urls.push({ type: e.type, url: u });
        });
        return {
            time: new Date().toISOString(),
            url: location.href,
            preset: cfg.name,
            env: {
                sandbox: envCheck.sandbox,
                pageWorldWrite: envCheck.pageWorldWrite,
                hooks: envCheck.hooks,
                trafficSeen: envCheck.trafficSeen,
            },
            eventCount: LOG.length,
            counts: counts,
            urls: urls,
            urlsOverflow: overflow,
            domWatch: (cfg.domWatch || []).map(function (w) { return { label: w.label, selector: w.selector, attached: !!w.__attached }; }),
            note: 'L1=概览。L2=__probe.l2(关键词) 或 type:fetch 形式过滤。L3=__probe.l3(i) 单事件详情（i=events 数组下标）。全部=__probe.report()。',
        };
    }

    function buildL2(q) {
        const r = collectEvents(q);
        return {
            time: new Date().toISOString(),
            preset: cfg.name,
            filter: q || null,
            totalEvents: LOG.length,
            matched: r.total,
            truncated: r.truncated,
            events: r.events,
        };
    }

    function buildFull() {
        const pattern = cfg.beacons || null;
        const r = collectEvents(null);
        return {
            meta: { tool: 'Universal Probe', version: '1.2.0', time: new Date().toISOString(), url: location.href, preset: cfg.name },
            env: { sandbox: envCheck.sandbox, pageWorldWrite: envCheck.pageWorldWrite, hooks: envCheck.hooks, trafficSeen: envCheck.trafficSeen },
            l1: buildL1(),
            diagnose: buildDiagnose(),
            events: r.events,
            elsScan: scanBeaconElements(),
            chunkScan: scanAllChunks(pattern),
            beaconExports: pattern ? dumpBeaconExports(pattern) : null,
            snapshots: takeSnapshots(),
            inspect: INSPECTED,
        };
    }

    // ---------- 12. 复制 / 面板 UI ----------
    function copyText(t) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(t).catch(function () { fallbackCopy(t); });
                return true;
            }
        } catch (e) {}
        return fallbackCopy(t);
    }

    function fallbackCopy(t) {
        try {
            const ta = document.createElement('textarea');
            ta.value = t;
            ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return ok;
        } catch (e) { return false; }
    }

    let panel = null;

    function setStatus(msg) {
        try {
            if (panel) panel.querySelector('.up-status').textContent = msg || '';
        } catch (e) {}
    }

    function previewText(t) {
        try {
            if (!panel) ensurePanel();
            if (panel) panel.querySelector('textarea').value = t;
        } catch (e) {}
    }

    function previewL1() {
        previewText(JSON.stringify(buildL1(), null, 2));
    }

    function refreshStatusLine() {
        try {
            if (!panel) return;
            const h = envCheck.hooks;
            const hooksOk = envCheck.pageWorldWrite && h.fetch && h.xhr;
            const core = '预设:' + cfg.name + ' · 事件:' + LOG.length
                + ' · 沙箱:' + (envCheck.sandbox ? '是' : '否')
                + ' · 钩子:' + (hooksOk ? 'OK' : '异常');
            const extra = inspecting ? ' · [探查中]' : '';
            panel.querySelector('.up-state').textContent = core + extra;
            panel.querySelector('.up-state').style.color = hooksOk ? '#0c9140' : '#c0392b';
        } catch (e) {}
    }

    function ensurePanel() {
        if (panel) return panel;
        if (!document.body) return null;
        panel = document.createElement('div');
        panel.id = 'universal-probe-panel';
        panel.innerHTML = ''
            + '<style>'
            + '#universal-probe-panel{position:fixed;top:12px;right:12px;width:560px;max-width:94vw;z-index:2147483647;'
            + 'background:#ffffff;color:#1a1a1a;border:1px solid #c9c9cf;border-radius:10px;'
            + 'box-shadow:0 6px 24px rgba(0,0,0,.28);font:12px/18px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;}'
            + '#universal-probe-panel .up-head{display:flex;align-items:center;gap:8px;padding:8px 10px;'
            + 'border-bottom:1px solid #e2e2e6;cursor:move;user-select:none;background:#f4f4f6;border-radius:10px 10px 0 0;}'
            + '#universal-probe-panel .up-title{font-weight:600;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'
            + '#universal-probe-panel .up-state{font-size:11px;color:#0c9140;white-space:nowrap;}'
            + '#universal-probe-panel .up-btn{font:11px/16px system-ui,sans-serif;padding:3px 8px;border:1px solid #c9c9cf;'
            + 'border-radius:6px;background:#fff;color:#1a1a1a;cursor:pointer;white-space:nowrap;}'
            + '#universal-probe-panel .up-btn:hover{background:#ececf0;}'
            + '#universal-probe-panel .up-btn.on{background:#0c9140;color:#fff;border-color:#0c9140;}'
            + '#universal-probe-panel .up-bar{display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;border-bottom:1px solid #e2e2e6;align-items:center;}'
            + '#universal-probe-panel .up-q{font:11px/16px system-ui,sans-serif;padding:3px 6px;border:1px solid #c9c9cf;border-radius:6px;width:150px;}'
            + '#universal-probe-panel .up-status{padding:2px 10px;color:#b3541e;font-size:11px;min-height:16px;}'
            + '#universal-probe-panel textarea{display:block;box-sizing:border-box;width:100%;height:220px;'
            + 'border:0;border-top:1px solid #e2e2e6;padding:8px 10px;font:11px/15px Consolas,monospace;'
            + 'color:#1a1a1a;background:#fafafa;resize:vertical;outline:none;border-radius:0 0 10px 10px;}'
            + '</style>'
            + '<div class="up-head">'
            + '  <span class="up-title">通用探针 v1.2</span>'
            + '  <span class="up-state">初始化…</span>'
            + '  <button class="up-btn" data-act="min">—</button>'
            + '  <button class="up-btn" data-act="close">关闭</button>'
            + '</div>'
            + '<div class="up-bar">'
            + '  <button class="up-btn" data-act="clear">清零</button>'
            + '  <button class="up-btn" data-act="l1">复制 L1</button>'
            + '  <input class="up-q" placeholder="L2 关键词 / type:fetch" />'
            + '  <button class="up-btn" data-act="l2">复制 L2</button>'
            + '  <button class="up-btn" data-act="full">复制全部</button>'
            + '  <button class="up-btn" data-act="rescan">重新生成</button>'
            + '  <button class="up-btn" data-act="inspect">探查元素</button>'
            + '  <button class="up-btn" data-act="snap">快照</button>'
            + '  <button class="up-btn" data-act="diag">诊断</button>'
            + '  <button class="up-btn" data-act="gw">普照抓取</button>'
            + '</div>'
            + '<div class="up-status"></div>'
            + '<textarea spellcheck="false"></textarea>';

        document.body.appendChild(panel);

        panel.addEventListener('click', function (e) {
            const btn = e.target;
            const act = btn && btn.getAttribute && btn.getAttribute('data-act');
            if (!act) return;
            try {
                if (act === 'clear') {
                    LOG.length = 0;
                    T0 = Date.now();
                    refreshStatusLine();
                    flash(btn, '已清零');
                } else if (act === 'l1') {
                    const r = JSON.stringify(buildL1(), null, 2);
                    previewText(r);
                    copyText(r);
                    flash(btn, '已复制');
                } else if (act === 'l2') {
                    const q = panel.querySelector('.up-q').value.trim();
                    const r = JSON.stringify(buildL2(q), null, 2);
                    previewText(r);
                    copyText(r);
                    flash(btn, '已复制');
                } else if (act === 'full') {
                    const r = JSON.stringify(buildFull(), null, 2);
                    copyText(r);
                    previewText('(全部报告已复制到剪贴板，长度 ' + r.length + ' 字符)');
                    flash(btn, '已复制');
                } else if (act === 'rescan') {
                    previewText(JSON.stringify(buildFull(), null, 2));
                    flash(btn, '已生成');
                } else if (act === 'inspect') {
                    setInspect(!inspecting);
                    btn.classList.toggle('on', inspecting);
                } else if (act === 'snap') {
                    const s = JSON.stringify(takeSnapshots(), null, 2);
                    previewText(s);
                    copyText(s);
                    flash(btn, '已复制');
                } else if (act === 'diag') {
                    const d = JSON.stringify(buildDiagnose(), null, 2);
                    previewText(d);
                    copyText(d);
                    flash(btn, '已复制');
                } else if (act === 'gw') {
                    const g = JSON.stringify(buildGiveawayReport(), null, 2);
                    previewText(g);
                    copyText(g);
                    flash(btn, '已复制');
                } else if (act === 'min') {
                    const ta = panel.querySelector('textarea');
                    const st = panel.querySelector('.up-status');
                    const bar = panel.querySelector('.up-bar');
                    const hidden = ta.style.display === 'none';
                    ta.style.display = hidden ? 'block' : 'none';
                    st.style.display = hidden ? 'block' : 'none';
                    bar.style.display = hidden ? 'flex' : 'none';
                    btn.textContent = hidden ? '—' : '+';
                } else if (act === 'close') {
                    setInspect(false);
                    panel.remove();
                    panel = null;
                }
                refreshStatusLine();
            } catch (err) { setStatus('操作失败: ' + (err && err.message)); }
        });

        function flash(btn, txt) {
            const old = btn.textContent;
            btn.textContent = txt;
            setTimeout(function () { btn.textContent = old; }, 1200);
        }

        // 拖动
        (function () {
            const head = panel.querySelector('.up-head');
            let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
            head.addEventListener('pointerdown', function (e) {
                if (e.target.closest('.up-btn')) return;
                dragging = true;
                sx = e.clientX; sy = e.clientY;
                const r = panel.getBoundingClientRect();
                ox = r.left; oy = r.top;
                panel.style.right = 'auto';
                e.preventDefault();
            });
            document.addEventListener('pointermove', function (e) {
                if (!dragging) return;
                panel.style.left = Math.max(0, ox + e.clientX - sx) + 'px';
                panel.style.top = Math.max(0, oy + e.clientY - sy) + 'px';
            });
            document.addEventListener('pointerup', function () { dragging = false; });
        })();

        refreshStatusLine();
        return panel;
    }

    // ---------- 13. 控制台 API ----------
    const probeAPI = {
        version: '1.2.0',
        preset: function () { return cfg.name; },
        usePreset: function (name) {
            const p = PRESETS.find(function (x) { return x.name === name; });
            if (!p) return '未找到预设: ' + name;
            cfg = p;
            attachDomWatch();
            if (p.name === 'torn-giveaway') setupGiveawayObserver();
            refreshStatusLine();
            return '已切换预设: ' + name;
        },
        panel: function () { ensurePanel(); return '面板已显示'; },
        l1: function () { const r = buildL1(); console.log('[Probe L1]', r); return r; },
        l2: function (q) { const r = buildL2(q); console.log('[Probe L2]', r); return r; },
        l3: function (i) {
            const e = LOG[i];
            return e ? { i: i, ms: e.t - T0, type: e.type, data: e.data } : null;
        },
        events: function () { return collectEvents(null).events; },
        scan: function (pattern) {
            try {
                const re = pattern instanceof RegExp ? pattern : new RegExp(String(pattern), 'gi');
                return scanAllChunks(re);
            } catch (e) { return String(e && e.message); }
        },
        exports: function (pattern) {
            try {
                const re = pattern instanceof RegExp ? pattern : new RegExp(String(pattern), 'gi');
                return dumpBeaconExports(re);
            } catch (e) { return String(e && e.message); }
        },
        snap: function () { return takeSnapshots(); },
        diag: function () { const r = buildDiagnose(); console.log('[Probe Diag]', r); return r; },
        copyDiag: function () { const r = JSON.stringify(buildDiagnose(), null, 2); copyText(r); return '已复制诊断报告，长度 ' + r.length; },
        inspect: function () { setInspect(true); return '探查模式已开启：点击目标元素（该点击不会传给页面）'; },
        gw: function () { const r = buildGiveawayReport(); console.log('[Probe GW]', r); return r; },
        gwCopy: function () { const r = JSON.stringify(buildGiveawayReport(), null, 2); copyText(r); return '已复制普照抓取报告，长度 ' + r.length; },
        gwLogs: function () { return GW.logs.slice(); },
        clear: function () { LOG.length = 0; T0 = Date.now(); refreshStatusLine(); return '已清零'; },
        copy: function (text) { return copyText(typeof text === 'string' ? text : JSON.stringify(text, null, 2)); },
        report: function () { return buildFull(); },
        copyReport: function () { const r = JSON.stringify(buildFull(), null, 2); copyText(r); return '已复制，长度 ' + r.length; },
    };
    try { window.__probe = probeAPI; } catch (e) {}
    try { PAGE.__probe = probeAPI; } catch (e) {}

    // ---------- 14. 启动 ----------
    function startTrafficCheck() {
        let tries = 0;
        const timer = setInterval(function () {
            tries++;
            if (!envCheck.trafficSeen) {
                envCheck.trafficSeen = LOG.some(function (e) {
                    return e.type === 'fetch' || e.type === 'xhr' || e.type === 'sendBeacon'
                        || e.type === 'websocket.new' || e.type === 'eventsource.new';
                });
            }
            refreshStatusLine();
            if ((envCheck.trafficSeen && tries > 3) || tries > 30) clearInterval(timer);
        }, 2000);
    }

    function onReady() {
        attachDomWatch();
        if (cfg.name === 'torn-giveaway') setupGiveawayObserver();
        startDomWatchLoop();
        startTrafficCheck();
        if (cfg.autoShowPanel) {
            ensurePanel();
            setTimeout(previewL1, 2500);
        }
        log('probe', 'Universal Probe 就绪 · 预设=' + cfg.name + ' · 沙箱=' + envCheck.sandbox);
    }

    installNetworkHooks();
    installStateHooks();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', onReady);
    } else {
        onReady();
    }
})();
