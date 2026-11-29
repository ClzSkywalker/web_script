// ==UserScript==
// @name         Torn 玩家列表私聊按钮
// @namespace    torn.userlist.pchat
// @version      0.3.2
// @description  在 UserList 玩家列表每行最右侧增加"私聊"文字按钮，点击直达 Torn 原生 DM 聊天窗口（自动展开/聚焦，可立即打字）。实现：优先调用 tchat 内部 openDm 动作（fiber 树定位实例），其次恢复已存在的 DM 页签，再退 People 搜索流程，最后复制用户名兜底。
// @match        https://www.torn.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // ========== 环境门控 ==========
    // @match 无法匹配查询参数，运行时校验：仅玩家搜索页激活
    if (new URLSearchParams(location.search).get('sid') !== 'UserList') return;

    // ========== 合规边界（Torn《SCRIPTING ABUSE》规则）==========
    // 1. 只读取用户手动加载且正在浏览的页面 DOM；
    // 2. 脚本自身绝不发起任何网络请求；
    // 3. 打开会话只由用户手动点击触发，绝不自动化、绝不批量。

    const BTN_FLAG = 'data-torn-pchat';            // 幂等标记（li 与按钮双重标记）
    const LIST_SEL = 'ul.user-info-list-wrap';     // 列表容器（M0-1 已确认）
    const ROW_USER_RE = /(^|\s)user(\d+)(\s|$)/;   // 行 li 类名形如 user1234567

    // ========== 样式（对齐 Torn 深色主题）==========
    const style = document.createElement('style');
    style.textContent = [
        '.torn-pchat-btn{position:absolute;right:10px;top:50%;transform:translateY(-50%);',
        'margin:0;padding:2px 10px;font:12px/18px Arial,sans-serif;color:#d6d6d6;',
        'background:#2e2e2e;border:1px solid #565656;border-radius:3px;cursor:pointer;',
        'user-select:none;white-space:nowrap;z-index:5}',
        '.torn-pchat-btn:hover{color:#fff;background:#3d3d3d;border-color:#8fd07a}',
        '.torn-pchat-toast{position:fixed;right:16px;bottom:96px;z-index:99999;',
        'max-width:340px;padding:10px 14px;font:13px/20px Arial,sans-serif;color:#eee;',
        'background:#222;border:1px solid #555;border-radius:6px;',
        'box-shadow:0 4px 12px rgba(0,0,0,.5)}',
    ].join('\n');
    document.head.appendChild(style);

    // ========== 行解析（M0-1 结论，来自你提供的存档 HTML）==========
    // 行结构：
    // <li class="user1234567" data-estimate="none">
    //   <div class="expander ...">
    //     <a class="user name" href="https://www.torn.com/profiles.php?XID=1234567"
    //        title="SomePlayer [1234567]" data-placeholder="SomePlayer [1234567]">...</a>
    //   </div>
    //   <div class="level-icons-wrap"><span class="level">...</span><span class="user-icons">...</span></div>
    // </li>
    // 注意：TornTools 会在 ul 内插入 div.tt-stats-estimate 分隔行，必须跳过；
    //       FF Scouter 会在名字链接内注入元素，不影响 href/title 解析。

    function parseRow(li) {
        if (!li || li.tagName !== 'LI') return null;
        const nameLink = li.querySelector('a.user.name[href*="profiles.php?XID="]');
        if (!nameLink) return null; // 无资料链接的行不处理
        const href = nameLink.getAttribute('href') || '';
        const fromHref = (href.match(/XID=(\d+)/) || [])[1];
        const fromCls = (li.className.match(ROW_USER_RE) || [])[2];
        const xid = fromHref || fromCls;
        if (!xid) return null;
        // 用户名：title 形如 "SomePlayer [1234567]"，去掉尾部的 [XID]
        let name = nameLink.getAttribute('title')
                || nameLink.getAttribute('data-placeholder')
                || nameLink.textContent || '';
        name = name.replace(/\s*\[\d+\]\s*$/, '').trim() || ('玩家' + xid);
        return { xid: xid, name: name };
    }

    // ========== 按钮注入 ==========
    // 注入方式：绝对定位挂在行右上角（垂直居中），不参与文档流——
    // 避免撑高行高或把"等级+状态图标"挤到第二行（0.3.1 及之前的流内注入存在此问题）

    function injectRow(li) {
        if (li.getAttribute(BTN_FLAG)) return false;
        const info = parseRow(li);
        if (!info) return false;
        if (li.querySelector('[' + BTN_FLAG + ']')) {
            li.setAttribute(BTN_FLAG, '1');
            return false;
        }
        // 让 li 成为按钮的定位基准（仅当它还不是定位元素时）
        try {
            if (getComputedStyle(li).position === 'static') li.style.position = 'relative';
        } catch (e) {
            li.style.position = 'relative';
        }
        const btn = document.createElement('span');
        btn.className = 'torn-pchat-btn';
        btn.setAttribute(BTN_FLAG, '1');
        btn.textContent = '私聊';
        btn.title = '与 ' + info.name + ' 私聊';
        // 阻止冒泡：避免触发行展开（span.expand）等原生行为
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openChat(info);
        });
        li.appendChild(btn);
        li.setAttribute(BTN_FLAG, '1');
        return true;
    }

    function scan(root) {
        document.querySelectorAll(LIST_SEL).forEach(function (ul) {
            // ul 内混有 TT 的 div 分隔行，querySelectorAll('li') 天然只命中玩家行
            ul.querySelectorAll('li').forEach(injectRow);
        });
    }

    // ========== 动态监听（翻页 #start=N 为异步渲染）==========
    let timer = null;
    const mo = new MutationObserver(function (muts) {
        let hit = false;
        for (const m of muts) {
            if (m.addedNodes.length) { hit = true; break; }
        }
        if (!hit) return;
        clearTimeout(timer);
        timer = setTimeout(function () { scan(document); }, 120); // 防抖
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
    // hash 翻页兜底（列表内容替换后补扫）
    window.addEventListener('hashchange', function () {
        setTimeout(function () { scan(document); }, 300);
    });

    // ========== 私聊调起（M0.7 定案：直接调用 tchat 内部 openDm 动作）==========
    // 机制来源（M0.7 报告）：tchat 应用内部存在 openDm(userId, options) 动作——
    //   登记 DM 状态 → 面板置为 maximized（窗口直接弹出）→ 更新活动面板集合并同步服务端。
    //   原生资料页 "Start chat" 按钮即调用它。本脚本与其调用同一实例，等价原生代码路径。
    // 锚点（均为官方稳定语义 id）：
    //   #chatRoot                       聊天 React 应用根节点
    //   #people_panel_button            底栏 People 按钮
    //   #chat_panel_button:{XID}        某用户的 DM 面板页签（存在即代表有过会话）
    //   #private_chat_card_{XID}        People 面板中的用户卡片
    // 合规：所有调用/合成事件只在用户点击"私聊"后执行一次，等价于手动执行原生动作；
    //       无任何后台行为、无批量操作、脚本自身不构造任何网络请求（服务端同步由
    //       tchat 自身代码完成，与原生点击完全一致）。

    function reactPropsOf(el) {
        const k = Object.keys(el).find(function (k) { return k.indexOf('__reactProps$') === 0; });
        return k ? el[k] : null;
    }

    function nativeClick(el) {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    }

    // 受控 input：必须用原型 setter 赋值再派发 input 事件，React onChange 才会触发
    function setReactInput(input, value) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }

    // 点击后 UI 响应轮询（纯 DOM 观察，无任何网络行为）
    function waitFor(fn, timeout, interval) {
        timeout = timeout || 5000;
        interval = interval || 200;
        return new Promise(function (resolve) {
            const t0 = Date.now();
            (function poll() {
                let v = null;
                try { v = fn(); } catch (e) {}
                if (v) return resolve(v);
                if (Date.now() - t0 >= timeout) return resolve(null);
                setTimeout(poll, interval);
            })();
        });
    }

    function visible(el) {
        return !!(el && (el.offsetParent !== null || el.getClientRects().length > 0));
    }

    function isActionsObj(v) {
        try { return v && typeof v === 'object' && typeof v.openDm === 'function'; } catch (e) { return false; }
    }

    // 在 #chatRoot 的 React fiber 树中定位 {openDm} 动作实例
    //（openDm 由 hook useMemo 创建并挂在使用它的组件 props / hooks 上）
    function findOpenDm(root) {
        const fk = Object.keys(root).find(function (k) { return k.indexOf('__reactContainer$') === 0; });
        if (!fk) return null;
        const seen = new Set();
        const queue = [root[fk]];
        let count = 0;
        while (queue.length && count < 10000) {
            const f = queue.shift();
            if (!f || seen.has(f)) continue;
            seen.add(f);
            count++;
            // props 上找
            try {
                const props = f.memoizedProps;
                if (props && typeof props === 'object') {
                    for (const k of Object.keys(props)) {
                        const v = props[k];
                        if (isActionsObj(v)) return v;
                    }
                }
            } catch (e) {}
            // hooks 链上找（注意：useMemo 的 memoizedState 是 [值, deps] 元组）
            try {
                let hook = f.memoizedState;
                let i = 0;
                while (hook && i < 40) {
                    const ms = hook.memoizedState;
                    if (isActionsObj(ms)) return ms;
                    if (Array.isArray(ms)) {
                        for (let j = 0; j < Math.min(ms.length, 3); j++) {
                            if (isActionsObj(ms[j])) return ms[j];
                        }
                    }
                    hook = hook.next;
                    i++;
                }
            } catch (e) {}
            if (f.child) queue.push(f.child);
            if (f.sibling) queue.push(f.sibling);
        }
        return null;
    }

    // People 面板头（官方文本锚点，跨版本稳定）
    function peopleHeader(root) {
        const btns = root.querySelectorAll('button');
        for (const b of btns) {
            if ((b.textContent || '').trim() === 'Your private chats') return b;
        }
        return null;
    }

    // 搜索框：从面板头向上找容器，再取其中带 onChange 的可见受控 input
    function findSearchInput(root) {
        const head = peopleHeader(root);
        if (!head) return null;
        let node = head;
        for (let i = 0; i < 8 && node; i++) {
            const inputs = node.querySelectorAll('input');
            for (const input of inputs) {
                const p = reactPropsOf(input);
                if (visible(input) && p && typeof p.onChange === 'function') return input;
            }
            node = node.parentElement;
        }
        return null;
    }

    // 从元素向上（≤6 层）找第一个可点击目标：React onClick 或 button/[role=button]
    function clickableOf(root, el) {
        let node = el;
        for (let i = 0; node && node !== root && i < 6; i++, node = node.parentElement) {
            try {
                const p = reactPropsOf(node);
                if (p && typeof p.onClick === 'function') return node;
            } catch (e) {}
            if (node.tagName === 'BUTTON' || node.getAttribute('role') === 'button') return node;
        }
        return null;
    }

    // 结果卡定位（三级）：
    // 1) 任意元素 id 以 _{XID} 结尾
    // 2) 文本包含 "[{XID}]" 的最内层元素 → 向上找可点击祖先（搜索结果行形如 "• AnotherPlayer [7654321]"）
    // 3) 兜底：精确匹配卡内用户名链接文本（排除 DM 面板头）
    function findResultCard(root, info) {
        const byId = root.querySelector('[id$="_' + info.xid + '"]');
        if (byId && visible(byId)) {
            const c = clickableOf(root, byId);
            if (c) return c;
            return byId;
        }
        let best = null;
        const all = root.querySelectorAll('li, div, span, a, button, td');
        for (const el of all) {
            const t = el.textContent || '';
            if (t.indexOf('[' + info.xid + ']') !== -1) {
                if (!best || t.length < (best.textContent || '').length) best = el;
            }
        }
        if (best) {
            const c = clickableOf(root, best);
            if (c && visible(c)) return c;
        }
        const cards = root.querySelectorAll('button, [role="button"]');
        for (const c of cards) {
            if (!visible(c)) continue;
            if (c.querySelector('[aria-label*="Minimize"], [aria-label*="Close chat"]')) continue;
            const link = c.querySelector('a');
            const text = ((link && link.textContent) || c.textContent || '').trim();
            if (text === info.name) return c;
        }
        return null;
    }

    async function openChat(info) {
        try {
            const root = document.getElementById('chatRoot');
            if (!root) throw new Error('chatRoot 不存在');
            // 1) 快速通道：该用户的 DM 面板页签已存在，直接点击恢复
            const tab = root.querySelector('[id="chat_panel_button:' + info.xid + '"]');
            if (tab && visible(tab)) {
                nativeClick(tab);
                return;
            }
            // 2) 直达：定位并调用 tchat 内部 openDm（窗口直接弹出）
            if (await openViaInternal(root, info)) return;
            // 3) 兜底 A：People 面板搜索流程
            if (await openViaPeopleSearch(root, info)) return;
        } catch (err) {
            console.warn('[私聊] 调起失败:', err);
        }
        // 4) 兜底 B：复制用户名
        await openViaFallback(info);
    }

    // 直达：调用 tchat 内部 openDm 实例
    async function openViaInternal(root, info) {
        let actions = findOpenDm(root);
        let openedFlyout = false;
        if (!actions) {
            // 部分组件仅在抽屉展开时渲染：先展开 People 面板再找
            const peopleBtn = root.querySelector('#people_panel_button');
            if (!peopleBtn) return false;
            nativeClick(peopleBtn);
            openedFlyout = true;
            await waitFor(function () { return peopleHeader(root); }, 2500);
            actions = findOpenDm(root);
        }
        if (!isActionsObj(actions)) return false;

        // 依次尝试数字/字符串两种 ID 形态，以 DM 页签出现为成功标志
        const candidates = [Number(info.xid), String(info.xid)];
        for (const cand of candidates) {
            try {
                actions.openDm(cand);
            } catch (err) {
                console.warn('[私聊] openDm(' + cand + ') 异常:', err);
                continue;
            }
            const ok = await waitFor(function () {
                return root.querySelector('[id="chat_panel_button:' + info.xid + '"]');
            }, 3000);
            if (ok) {
                // 若 People 面板是本流程展开的，调用成功后收回，保持界面干净
                if (openedFlyout) {
                    const btn = root.querySelector('#people_panel_button');
                    try { if (btn) nativeClick(btn); } catch (e) {}
                }
                return true;
            }
        }
        return false;
    }

    // 兜底 A：People 面板搜索流程（openDm 定位失败时自动启用，全自动完成）
    async function openViaPeopleSearch(root, info) {
        let openedFlyout = false;
        // 打开 People 面板（若未展开）
        if (!findSearchInput(root)) {
            const peopleBtn = root.querySelector('#people_panel_button');
            if (!peopleBtn) return false;
            nativeClick(peopleBtn);
            openedFlyout = true;
            await waitFor(function () { return findSearchInput(root); }, 3000);
            if (!findSearchInput(root)) return false;
        }

        // 输入用户名 → React onChange 触发搜索 → 等待结果卡 → 自动点击
        const input = findSearchInput(root);
        if (!input) return false;
        try { input.focus(); } catch (e) {}
        setReactInput(input, info.name);
        const card = await waitFor(function () { return findResultCard(root, info); }, 5000);
        if (!card) return false;
        nativeClick(card);
        const ok = await waitFor(function () {
            return root.querySelector('[id="chat_panel_button:' + info.xid + '"]');
        }, 3000);
        // 成功且面板是本流程展开的 → 收回，保持界面干净
        if (ok && openedFlyout) {
            const btn = root.querySelector('#people_panel_button');
            try { if (btn) nativeClick(btn); } catch (e) {}
        }
        return true;
    }

    // —— 路径 C：兜底 ——
    async function openViaFallback(info) {
        try {
            await navigator.clipboard.writeText(info.name);
            toast('已复制「' + info.name + '」：请展开右下角聊天抽屉，用"新建会话"粘贴搜索该用户');
        } catch (e) {
            toast('请手动记录用户名：' + info.name + '（自动复制失败）');
        }
    }

    function toast(text) {
        const t = document.createElement('div');
        t.className = 'torn-pchat-toast';
        t.textContent = text;
        document.body.appendChild(t);
        setTimeout(function () { t.remove(); }, 6000);
    }

    // ========== 启动 ==========
    scan(document);
})();
