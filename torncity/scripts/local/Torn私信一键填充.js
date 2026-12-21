// ==UserScript==
// @name         Torn 私信一键填充
// @namespace    web_script.torn.compose.fill
// @version      0.2.2
// @description  messages.php 撰写页一键填充标题与正文；右上角模板编辑窗口。仅辅助输入：不自动发送、不拦截请求、不调用任何 API。
// @author       web_script
// @match        https://www.torn.com/messages.php*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

/*
 * 红线约束（AGENTS.md 基线）：
 * - 只做「用户点击按钮后填充表单文本」，发送动作永远由玩家自己点 Send；
 * - 不自动触发填充、不模拟点击发送、不拦截/改写请求、不调用 Torn API。
 *
 * 0.2.0 变更（2026-12-15 实机探针核对 torncity/scripts/local/universal-probe.user.js · torn-compose 预设）：
 * - 撰写页结构已实机确认：form#editor-form；标题 = input[name="subject"]（maxlength=50）；
 *   正文 = TinyMCE 富文本编辑器 #mailbox-wrapper .mce-content-body[contenteditable="true"]；
 *   收件人 input[name="sendto"] 由页面按 URL XID 自动填好，脚本不碰。
 * - 正文优先走 TinyMCE API（unsafeWindow.tinymce）setContent，会自动同步隐藏的
 *   textarea.sourceArea（siyuan 序列化）；API 不可用时 DOM 兜底（innerHTML + input 事件），
 *   并提示用户发送前自查内容。
 */

(function () {
    'use strict';

    const PREFIX = 'tmf';
    const KEY_TEMPLATES = PREFIX + '_templates';
    const KEY_PANEL_POS = PREFIX + '_panelPos';

    // ---------- 存储 ----------
    const store = {
        get(key, def) {
            try { const v = GM_getValue(key); return v === undefined ? def : JSON.parse(v); }
            catch (e) { return def; }
        },
        set(key, val) { GM_setValue(key, JSON.stringify(val)); },
    };

    const loadTemplates = () => store.get(KEY_TEMPLATES, []);
    const saveTemplates = (arr) => store.set(KEY_TEMPLATES, arr);

    // ---------- 路由 ----------
    // 实际 hash 形如 "#/p=compose&XID=3913465"：p=compose 前面是 "/"，不能要求它紧跟 # 或 &
    function isComposePage() {
        return /p=compose(?:&|$)/.test(location.hash);
    }
    function getXID() {
        const m = location.hash.match(/XID=(\d+)/);
        return m ? m[1] : '';
    }

    // ---------- 填充目标发现（0.2.0：精确选择器 + 结构兜底） ----------
    function isVisible(el) {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function findTargets() {
        const form = document.querySelector('#editor-form');
        if (form) {
            const title = form.querySelector('input[name="subject"]');
            const content = form.querySelector(
                '#mailbox-wrapper .mce-content-body[contenteditable="true"]'
            ) || form.querySelector('#mailbox-wrapper [contenteditable="true"]');
            if (content) return { title, content };
        }
        // 结构兜底（页面改版时不至于完全失效；排除收件人框 / 隐藏源 / 聊天 / 本脚本 UI）
        const root = document.querySelector('#mainContainer') || document.body;
        const all = [...root.querySelectorAll(
            'input[type="text"], textarea, [contenteditable="true"]'
        )].filter((el) =>
            isVisible(el) &&
            el.name !== 'sendto' &&
            !(el.classList.contains('sourceArea') || /sourceArea/.test(el.className)) &&
            !el.closest('#chatRoot') &&
            !el.closest('#sidebar') &&
            !el.closest('#tmf-panel') &&
            !el.closest('#tmf-launcher') &&
            !el.disabled && !el.readOnly
        );
        const content = all.find((el) => el.getAttribute('contenteditable') === 'true') ||
            all.find((el) => el.tagName === 'TEXTAREA');
        const title = all.find((el) => el.tagName === 'INPUT' && el !== content);
        if (content) return { title: title || null, content };
        return null;
    }

    // ---------- 值写入 + 事件补发 ----------
    function setNativeValue(el, text) {
        const proto = el.tagName === 'INPUT' ? window.HTMLInputElement.prototype : window.HTMLTextAreaElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(el, text);
    }

    function fireEvent(el, Ctor, type, init) {
        el.dispatchEvent(new Ctor(type, Object.assign({ bubbles: true, cancelable: true }, init)));
    }

    function fillElement(el, text) {
        el.focus();
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            setNativeValue(el, text);
            fireEvent(el, Event, 'input');
            fireEvent(el, Event, 'change');
            fireEvent(el, KeyboardEvent, 'keyup', { key: 'a' });
        } else {
            // contenteditable：走 execCommand，保证进 undo 栈且触发编辑器内部监听
            el.focus();
            document.execCommand('selectAll', false, null);
            document.execCommand('insertText', false, text);
            fireEvent(el, InputEvent, 'input');
        }
    }

    // ---------- 正文填充（TinyMCE 优先） ----------
    // 纯文本模板 → 段落 HTML；空行 → <p><br></p>；转义防注入破坏编辑器结构
    function textToHtml(text) {
        return text.split(/\r?\n/).map((line) => {
            const esc = line
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            return '<p>' + (esc || '<br>') + '</p>';
        }).join('');
    }

    function applyPlaceholders(text) {
        const xid = getXID();
        return text.replace(/\{XID\}/g, xid);
    }

    function getTinyMCE() {
        try {
            const w = (typeof unsafeWindow !== 'undefined' && unsafeWindow) || window;
            if (w.tinymce && typeof w.tinymce.get === 'function') return w.tinymce;
        } catch (e) { /* 沙箱取不到页面 window 就走 DOM 兜底 */ }
        return null;
    }

    function findTinymceEditor(contentEl) {
        const tm = getTinyMCE();
        if (!tm) return null;
        try {
            const editors = tm.get() || [];
            const arr = Array.isArray(editors) ? editors : Object.values(editors);
            return arr.find((ed) =>
                (ed.id && ed.id === contentEl.id) ||
                (ed.targetEl === contentEl) ||
                (ed.getBody && ed.getBody() === contentEl)
            ) || null;
        } catch (e) { return null; }
    }

    function fillContent(contentEl, plain) {
        const html = textToHtml(plain);
        // 路径 1：TinyMCE API —— 自动同步隐藏 sourceArea、触发 Change，最干净
        const ed = findTinymceEditor(contentEl);
        if (ed) {
            try {
                ed.setContent(html);
                if (ed.undoManager) ed.undoManager.add();
                return 'tinymce';
            } catch (e) { /* 落到 DOM 兜底 */ }
        }
        // 路径 2：DOM 兜底 —— TinyMCE classic 模式以 DOM 为模型，监听 input 事件同步
        contentEl.focus();
        contentEl.innerHTML = html;
        contentEl.dispatchEvent(new InputEvent('input', { bubbles: true }));
        contentEl.dispatchEvent(new Event('change', { bubbles: true }));
        return 'dom';
    }

    function fillTemplate(tpl) {
        const targets = findTargets();
        if (!targets) {
            alert('[一键填充] 未找到撰写表单输入框。请确认当前在撰写页且已加载完成。');
            return;
        }
        let titleNote = '';
        if (targets.title && tpl.title) {
            let titleText = applyPlaceholders(tpl.title);
            // subject maxlength=50：赋值不触发 maxlength 截断，脚本主动截断
            if (titleText.length > 50) {
                titleText = titleText.slice(0, 50);
                titleNote = '（标题超 50 字已截断）';
            }
            fillElement(targets.title, titleText);
        }
        let via = null;
        if (tpl.content) via = fillContent(targets.content, applyPlaceholders(tpl.content));
        toast(`已填充「${tpl.name || '未命名'}」${titleNote}${via === 'dom' ? ' · 正文为兜底路径，发送前请自查' : ''}`);
    }

    // ---------- UI ----------
    let panelEl = null;
    let toastEl = null;
    let toastTimer = null;

    function toast(msg) {
        if (!toastEl) {
            toastEl = document.createElement('div');
            toastEl.id = PREFIX + '-toast';
            Object.assign(toastEl.style, {
                position: 'fixed', bottom: '24px', left: '50%', transform: 'translateX(-50%)',
                background: 'rgba(20,20,20,.85)', color: '#fff', padding: '6px 14px',
                borderRadius: '6px', fontSize: '13px', zIndex: '2147483647', pointerEvents: 'none',
            });
            document.body.appendChild(toastEl);
        }
        toastEl.textContent = msg;
        toastEl.style.display = 'block';
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toastEl.style.display = 'none'; }, 1800);
    }

    function el(tag, props, children) {
        const node = document.createElement(tag);
        if (props) {
            for (const [k, v] of Object.entries(props)) {
                if (k === 'style') Object.assign(node.style, v);
                else if (k === 'text') node.textContent = v;
                else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
                else node.setAttribute(k, v);
            }
        }
        (children || []).forEach((c) => node.appendChild(c));
        return node;
    }

    function button(label, onClick, primary) {
        return el('button', {
            text: label,
            style: {
                padding: '2px 8px', fontSize: '12px', borderRadius: '4px', cursor: 'pointer',
                border: '1px solid #555',
                background: primary ? '#4a7dff' : 'transparent',
                color: primary ? '#fff' : '#ccc',
            },
            onclick: onClick,
        });
    }

    function renderPanel() {
        const pos = store.get(KEY_PANEL_POS, { x: null, y: 12 });

        panelEl = el('div', { id: PREFIX + '-panel', style: {
            position: 'fixed', top: (pos.y ?? 12) + 'px',
            left: pos.x != null ? pos.x + 'px' : 'auto',
            right: pos.x != null ? 'auto' : '12px',
            width: '300px', maxHeight: '70vh', overflow: 'auto',
            background: 'rgba(25,25,28,.96)', color: '#ddd',
            border: '1px solid #444', borderRadius: '8px', zIndex: '2147483646',
            fontSize: '13px', boxShadow: '0 4px 16px rgba(0,0,0,.5)', display: 'none',
        }});
        document.body.appendChild(panelEl);

        // 标题栏（可拖动）
        const header = el('div', { text: '文案模板', style: {
            padding: '6px 10px', fontWeight: 'bold', cursor: 'move',
            borderBottom: '1px solid #444', userSelect: 'none',
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }});
        const closeBtn = button('—', () => { panelEl.style.display = 'none'; });
        header.appendChild(closeBtn);
        panelEl.appendChild(header);

        // 模板列表
        const listEl = el('div', { style: { padding: '8px' } });
        panelEl.appendChild(listEl);

        // 编辑表单区（隐藏，编辑时显示）
        const editorEl = el('div', { style: { display: 'none', padding: '8px', borderTop: '1px solid #444' } });
        panelEl.appendChild(editorEl);

        // 导入导出区
        const ioEl = el('div', { style: { display: 'none', padding: '8px', borderTop: '1px solid #444' } });
        panelEl.appendChild(ioEl);

        // 底部按钮
        const footer = el('div', { style: {
            padding: '8px', borderTop: '1px solid #444',
            display: 'flex', gap: '6px', flexWrap: 'wrap',
        }});
        footer.appendChild(button('＋新建', () => openEditor(null), true));
        footer.appendChild(button('导入/导出', () => {
            ioEl.style.display = ioEl.style.display === 'none' ? 'block' : 'none';
            if (ioEl.style.display === 'block') ioEl.querySelector('textarea').value =
                JSON.stringify(loadTemplates(), null, 2);
        }));
        footer.appendChild(button('关闭', () => { panelEl.style.display = 'none'; }));
        panelEl.appendChild(footer);

        function renderList() {
            listEl.textContent = '';
            const tpls = loadTemplates();
            if (!tpls.length) {
                listEl.appendChild(el('div', {
                    text: '还没有模板，点下方「＋新建」添加。',
                    style: { color: '#888', padding: '8px 0' },
                }));
                return;
            }
            tpls.forEach((tpl, idx) => {
                const row = el('div', { style: {
                    display: 'flex', alignItems: 'center', gap: '6px',
                    padding: '6px 0', borderBottom: '1px solid #333',
                }});
                row.appendChild(el('span', { text: tpl.name || '(未命名)', style: {
                    flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                }}));
                row.appendChild(button('填充', () => fillTemplate(tpl), true));
                row.appendChild(button('编辑', () => openEditor(idx)));
                row.appendChild(button('删', () => {
                    if (!confirm(`删除模板「${tpl.name || '未命名'}」？`)) return;
                    const arr = loadTemplates();
                    arr.splice(idx, 1);
                    saveTemplates(arr);
                    renderList();
                }));
                listEl.appendChild(row);
            });
        }

        function openEditor(idx) {
            const tpls = loadTemplates();
            const tpl = idx == null ? { name: '', title: '', content: '' } : tpls[idx];

            editorEl.textContent = '';
            const nameIn = el('input', { placeholder: '模板名称', style: {
                width: '100%', boxSizing: 'border-box', margin: '4px 0', padding: '4px 6px',
                background: '#1a1a1a', color: '#ddd', border: '1px solid #555', borderRadius: '4px',
            }});
            nameIn.value = tpl.name;
            const titleIn = el('input', { placeholder: '标题（留空则不填标题）', style: {
                width: '100%', boxSizing: 'border-box', margin: '4px 0', padding: '4px 6px',
                background: '#1a1a1a', color: '#ddd', border: '1px solid #555', borderRadius: '4px',
            }});
            titleIn.value = tpl.title;
            const contentIn = el('textarea', { placeholder: '正文，支持占位符 {XID}', style: {
                width: '100%', boxSizing: 'border-box', margin: '4px 0', height: '110px',
                background: '#1a1a1a', color: '#ddd', border: '1px solid #555', borderRadius: '4px',
            }});
            contentIn.value = tpl.content;

            const hint = el('div', { text: '{XID} 会在填充时替换为收件人 XID。', style: {
                color: '#888', fontSize: '11px', margin: '4px 0',
            }});

            editorEl.appendChild(el('div', { text: idx == null ? '新建模板' : `编辑：${tpl.name || '未命名'}`, style: { fontWeight: 'bold' } }));
            editorEl.appendChild(nameIn);
            editorEl.appendChild(titleIn);
            editorEl.appendChild(contentIn);
            editorEl.appendChild(hint);
            editorEl.appendChild(button('保存', () => {
                const arr = loadTemplates();
                const item = {
                    id: idx == null ? Date.now() : (tpl.id || Date.now()),
                    name: nameIn.value.trim(),
                    title: titleIn.value,
                    content: contentIn.value,
                };
                if (idx == null) arr.push(item); else arr[idx] = item;
                saveTemplates(arr);
                editorEl.style.display = 'none';
                renderList();
            }, true));
            editorEl.appendChild(button('取消', () => { editorEl.style.display = 'none'; }));
            editorEl.style.display = 'block';
        }

        // 导入导出区内容
        const ioText = el('textarea', { style: {
            width: '100%', boxSizing: 'border-box', height: '90px', margin: '4px 0',
            background: '#1a1a1a', color: '#ddd', border: '1px solid #555', borderRadius: '4px',
        }});
        ioEl.appendChild(ioText);
        ioEl.appendChild(button('导出到文本框', () => { ioText.value = JSON.stringify(loadTemplates(), null, 2); }));
        ioEl.appendChild(button('从文本框导入', () => {
            try {
                const arr = JSON.parse(ioText.value);
                if (!Array.isArray(arr)) throw new Error('not array');
                if (!confirm(`用文本框里的 ${arr.length} 条模板覆盖当前全部？`)) return;
                saveTemplates(arr.filter((t) => t && typeof t.content === 'string'));
                renderList();
            } catch (e) { alert('导入失败：不是合法的模板 JSON 数组'); }
        }));
        ioEl.appendChild(button('收起', () => { ioEl.style.display = 'none'; }));

        renderList();

        // 拖动
        header.addEventListener('mousedown', (e) => {
            if (e.target === closeBtn) return;
            const startX = e.clientX, startY = e.clientY;
            const rect = panelEl.getBoundingClientRect();
            const move = (ev) => {
                panelEl.style.left = rect.left + ev.clientX - startX + 'px';
                panelEl.style.top = rect.top + ev.clientY - startY + 'px';
                panelEl.style.right = 'auto';
            };
            const up = () => {
                document.removeEventListener('mousemove', move);
                document.removeEventListener('mouseup', up);
                const r = panelEl.getBoundingClientRect();
                store.set(KEY_PANEL_POS, { x: r.left, y: r.top });
            };
            document.addEventListener('mousemove', move);
            document.addEventListener('mouseup', up);
        });

        return panelEl;
    }

    // 悬浮开关（始终显示；点击开合面板，任何页面都可编辑模板，填充仅在撰写页生效）
    function ensureLauncher() {
        if (document.getElementById(PREFIX + '-launcher')) return;
        const launcher = el('div', { id: PREFIX + '-launcher', text: '文案', style: {
            position: 'fixed', top: '60px', right: '4px', zIndex: '2147483647',
            writingMode: 'vertical-lr', letterSpacing: '2px',
            padding: '8px 3px', background: 'rgba(25,25,28,.9)', color: '#9cf',
            border: '1px solid #556', borderRadius: '0 6px 6px 0', cursor: 'pointer',
            fontSize: '12px', userSelect: 'none',
        }, onclick: () => {
            if (!panelEl) renderPanel();
            const show = panelEl.style.display === 'none';
            panelEl.style.display = show ? 'block' : 'none';
            if (show && !isComposePage()) toast('当前不在撰写页：可编辑模板，填充需在私信撰写页使用');
        }});
        document.body.appendChild(launcher);
    }

    // ---------- 撰写页就绪监视 ----------
    let readyFlag = false;
    let mo = null;

    function checkReady() {
        if (!isComposePage()) { readyFlag = false; return; }
        readyFlag = !!findTargets();
    }

    // 进入撰写页自动弹出面板（0.2.2）
    function autoShowPanel() {
        if (!isComposePage()) return;
        if (!panelEl) renderPanel();
        if (panelEl.style.display === 'none') panelEl.style.display = 'block';
    }

    function startWatch() {
        mo = new MutationObserver(() => {
            // 节流：每 300ms 最多查一次
            if (mo._pending) return;
            mo._pending = true;
            setTimeout(() => { mo._pending = false; checkReady(); }, 300);
        });
        mo.observe(document.body, { childList: true, subtree: true });
        // hash 路由切换：进入撰写页自动弹出；离开不强制收起（用户可能还要改文案）
        window.addEventListener('hashchange', () => {
            checkReady();
            autoShowPanel();
        });
        checkReady();
        autoShowPanel();
    }

    // ---------- 启动 ----------
    ensureLauncher();
    startWatch();
})();
