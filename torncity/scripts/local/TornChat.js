// ==UserScript==
// @name         TornChat
// @namespace    torn.chat.multiprovider
// @version      3.1.1
// @description  Translate Torn chat via Index-Translate / Bing / Google, add an input-box translate button, and add floating, dockable, resizable chat windows with input auto-grow
// @author       Carol [4021053] (multi-provider fork), LuaMoRuffle [4261602] (chat layout)
// @match        https://www.torn.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @connect      index-translate.bilibili.com
// @connect      www.bing.com
// @connect      cn.bing.com
// @connect      translate.googleapis.com
// @run-at       document-end
// @license      GPL-3.0-only
// ==/UserScript==

(function () {
    'use strict';

    if (window.__TORN_CHAT_MERGED_LOADED__) return;
    window.__TORN_CHAT_MERGED_LOADED__ = true;
    try {
        if (window.top !== window.self) return;
    } catch (_) {
        return;
    }

    const STORE = {
        targetLang: 'torn_target_lang',
        provider: 'torn_translate_provider',
        minimized: 'torn_switcher_minimized',
        pos: 'torn_switcher_pos'
    };

    const SELECTORS = {
        chatRoot: '#chatRoot',
        message: '[class*="message___"], [class*="text___"]',
        exclude: '[class*="header___"], [class*="chat-box-head"], [class*="title___"]'
    };

    const OWN_FLAG = 'tornOwn';

    let layoutModule = null;

    let targetLang = GM_getValue(STORE.targetLang, 'en');
    let providerId = GM_getValue(STORE.provider, 'indexTranslate');
    let isMinimized = GM_getValue(STORE.minimized, false);

    const languages = [
        { code: 'af', name: 'Afrikaans' },
        { code: 'sq', name: 'Shqip' },
        { code: 'am', name: 'አማርኛ' },
        { code: 'ar', name: 'العربية' },
        { code: 'hy', name: 'Հայերեն' },
        { code: 'az', name: 'Azərbaycan' },
        { code: 'eu', name: 'Euskara' },
        { code: 'be', name: 'Беларуская' },
        { code: 'bn', name: 'বাংলা' },
        { code: 'bs', name: 'Bosanski' },
        { code: 'bg', name: 'Български' },
        { code: 'ca', name: 'Català' },
        { code: 'ceb', name: 'Cebuano' },
        { code: 'zh-CN', name: '简体中文' },
        { code: 'zh-TW', name: '繁體中文' },
        { code: 'co', name: 'Corsu' },
        { code: 'hr', name: 'Hrvatski' },
        { code: 'cs', name: 'Čeština' },
        { code: 'da', name: 'Dansk' },
        { code: 'nl', name: 'Nederlands' },
        { code: 'en', name: 'English' },
        { code: 'eo', name: 'Esperanto' },
        { code: 'et', name: 'Eesti' },
        { code: 'fi', name: 'Suomi' },
        { code: 'fr', name: 'Français' },
        { code: 'fy', name: 'Frysk' },
        { code: 'gl', name: 'Galego' },
        { code: 'ka', name: 'ქართული' },
        { code: 'de', name: 'Deutsch' },
        { code: 'el', name: 'Ελληνικά' },
        { code: 'gu', name: 'ગુજરાતી' },
        { code: 'ht', name: 'Kreyòl Ayisyen' },
        { code: 'ha', name: 'Hausa' },
        { code: 'haw', name: 'ʻŌlelo Hawaiʻi' },
        { code: 'he', name: 'עברית' },
        { code: 'hi', name: 'हिन्दी' },
        { code: 'hmn', name: 'Hmoob' },
        { code: 'hu', name: 'Magyar' },
        { code: 'is', name: 'Íslenska' },
        { code: 'ig', name: 'Asụsụ Igbo' },
        { code: 'id', name: 'Bahasa Indonesia' },
        { code: 'ga', name: 'Gaeilge' },
        { code: 'it', name: 'Italiano' },
        { code: 'ja', name: '日本語' },
        { code: 'jv', name: 'Basa Jawa' },
        { code: 'kn', name: 'ಕನ್ನಡ' },
        { code: 'kk', name: 'Қазақ тілі' },
        { code: 'km', name: 'ភាសាខ្មែរ' },
        { code: 'rw', name: 'Kinyarwanda' },
        { code: 'ko', name: '한국어' },
        { code: 'ku', name: 'Kurdî' },
        { code: 'ky', name: 'Кыргызча' },
        { code: 'lo', name: 'ພາສາລາວ' },
        { code: 'la', name: 'Latina' },
        { code: 'lv', name: 'Latviešu' },
        { code: 'lt', name: 'Lietuvių' },
        { code: 'lb', name: 'Lëtzebuergesch' },
        { code: 'mk', name: 'Македонски' },
        { code: 'mg', name: 'Malagasy' },
        { code: 'ms', name: 'Bahasa Melayu' },
        { code: 'ml', name: 'മലയാളം' },
        { code: 'mt', name: 'Malti' },
        { code: 'mi', name: 'Te Reo Māori' },
        { code: 'mr', name: 'मराठी' },
        { code: 'mn', name: 'Монгол' },
        { code: 'my', name: 'မြန်မာဘာသာ' },
        { code: 'ne', name: 'नेपाली' },
        { code: 'no', name: 'Norsk' },
        { code: 'ny', name: 'Chichewa' },
        { code: 'or', name: 'ଓଡ଼ିଆ' },
        { code: 'ps', name: 'پښتو' },
        { code: 'fa', name: 'فارسی' },
        { code: 'pl', name: 'Polski' },
        { code: 'pt', name: 'Português' },
        { code: 'pa', name: 'ਪੰਜਾਬੀ' },
        { code: 'ro', name: 'Română' },
        { code: 'ru', name: 'Русский' },
        { code: 'sm', name: 'Gagana Samoa' },
        { code: 'gd', name: 'Gàidhlig' },
        { code: 'sr', name: 'Српски' },
        { code: 'st', name: 'Sesotho' },
        { code: 'sn', name: 'ChiShona' },
        { code: 'sd', name: 'سنڌي' },
        { code: 'si', name: 'සිංහල' },
        { code: 'sk', name: 'Slovenčina' },
        { code: 'sl', name: 'Slovenščina' },
        { code: 'so', name: 'Soomaali' },
        { code: 'es', name: 'Español' },
        { code: 'su', name: 'Basa Sunda' },
        { code: 'sw', name: 'Kiswahili' },
        { code: 'sv', name: 'Svenska' },
        { code: 'tg', name: 'Тоҷикӣ' },
        { code: 'ta', name: 'தமிழ்' },
        { code: 'tt', name: 'Татар' },
        { code: 'te', name: 'తెలుగు' },
        { code: 'th', name: 'ไทย' },
        { code: 'tr', name: 'Türkçe' },
        { code: 'tk', name: 'Türkmen dili' },
        { code: 'uk', name: 'Українська' },
        { code: 'ur', name: 'اردو' },
        { code: 'ug', name: 'ئۇيغۇرچە' },
        { code: 'uz', name: 'Oʻzbek' },
        { code: 'vi', name: 'Tiếng Việt' },
        { code: 'cy', name: 'Cymraeg' },
        { code: 'xh', name: 'isiXhosa' },
        { code: 'yi', name: 'ייִדיש' },
        { code: 'yo', name: 'Yorùbá' },
        { code: 'zu', name: 'isiZulu' }
    ];

    const langNameMap = new Map(languages.map(lang => [lang.code, lang.name]));

    function toBingLang(code) {
        if (code === 'auto') return 'auto';
        if (code === 'zh-CN') return 'zh-Hans';
        if (code === 'zh-TW') return 'zh-Hant';
        return code.split('-')[0];
    }

    function gmRequest(options) {
        return new Promise((resolve, reject) => {
            const api = typeof GM_xmlhttpRequest === 'function'
                ? GM_xmlhttpRequest
                : (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function'
                    ? GM.xmlHttpRequest.bind(GM)
                    : null);
            if (!api) {
                reject(new Error('GM_xmlhttpRequest 不可用'));
                return;
            }
            api({
                method: options.method || 'GET',
                url: options.url,
                headers: options.headers || {},
                data: options.data,
                timeout: options.timeout || 10000,
                onload: (res) => {
                    const status = res && res.status;
                    if (status && (status < 200 || status >= 300)) {
                        reject(new Error('HTTP ' + status));
                        return;
                    }
                    resolve((res && res.responseText) || '');
                },
                onerror: (err) => reject(new Error('网络错误 ' + ((err && err.error) || ''))),
                ontimeout: () => reject(new Error('请求超时')),
                onabort: () => reject(new Error('请求被取消'))
            });
        });
    }

    async function translateWithIndex(text, from, to) {
        const targetName = langNameMap.get(to) || to;
        const body = {
            model: 'Index-Translate-35B-A3B',
            messages: [
                {
                    role: 'system',
                    content: 'You are a translation engine. Translate the user text into ' + targetName + '. Output only the translation, no explanation. Keep line breaks.'
                },
                { role: 'user', content: text }
            ],
            temperature: 0,
            enable_thinking: false,
            stream: false
        };
        const raw = await gmRequest({
            method: 'POST',
            url: 'https://index-translate.bilibili.com/v1/chat/completions',
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify(body)
        });
        let json;
        try {
            json = JSON.parse(raw);
        } catch (e) {
            throw new Error('Index-Translate 返回非 JSON');
        }
        const choice = json && json.choices && json.choices[0];
        const out = choice && choice.message && choice.message.content;
        if (typeof out !== 'string' || !out.trim()) throw new Error('Index-Translate 返回空译文');
        return { text: out.trim(), detectedLang: null };
    }

    let bingAuthCache = null;
    let bingAuthTask = null;

    async function getBingAuth(force) {
        const now = Date.now();
        if (!force && bingAuthCache && bingAuthCache.expiresAt - 60000 > now) return bingAuthCache;
        if (bingAuthTask) return bingAuthTask;
        bingAuthTask = (async () => {
            const raw = await gmRequest({
                method: 'GET',
                url: 'https://cn.bing.com/translator?ref=TThis',
                headers: { 'User-Agent': navigator.userAgent }
            });
            const ig = raw.match(/IG\s*:\s*"([A-Fa-f0-9]+)"/);
            const iid = raw.match(/data-iid\s*=\s*"([^"]+)"/);
            const abuse = raw.match(/params_AbusePreventionHelper\s*=\s*\[\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*(\d+)\s*\]/);
            if (!ig || !iid || !abuse) throw new Error('Bing 鉴权参数解析失败');
            bingAuthCache = {
                ig: ig[1],
                iid: iid[1],
                key: abuse[1],
                token: abuse[2],
                expiresAt: now + (Number(abuse[3]) || 3600000)
            };
            return bingAuthCache;
        })();
        try {
            return await bingAuthTask;
        } finally {
            bingAuthTask = null;
        }
    }

    function splitByUnits(text, maxUnits) {
        const chunks = [];
        let start = 0;
        while (start < text.length) {
            let end = Math.min(start + maxUnits, text.length);
            if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(end))) {
                end -= 1;
            }
            if (end <= start) end = Math.min(start + 1, text.length);
            chunks.push(text.slice(start, end));
            start = end;
        }
        return chunks;
    }

    async function bingTranslateOnce(text, from, to, auth) {
        const url = 'https://cn.bing.com/ttranslatev3?isVertical=1&IG=' +
            encodeURIComponent(auth.ig) + '&IID=' + encodeURIComponent(auth.iid);
        const data = 'fromLang=' + encodeURIComponent(toBingLang(from)) +
            '&to=' + encodeURIComponent(toBingLang(to)) +
            '&text=' + encodeURIComponent(text) +
            '&token=' + encodeURIComponent(auth.token) +
            '&key=' + encodeURIComponent(auth.key);
        const raw = await gmRequest({
            method: 'POST',
            url: url,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            data: data
        });
        let json;
        try {
            json = JSON.parse(raw);
        } catch (e) {
            throw new Error('Bing 返回非 JSON');
        }
        if (!Array.isArray(json) || !json.length) throw new Error('Bing 返回格式异常');
        const code = json[0].statusCode;
        if (code && code !== 200) {
            const err = new Error('Bing statusCode ' + code);
            if (code === 205) err.bingTokenExpired = true;
            throw err;
        }
        const trans = json[0].translations && json[0].translations[0];
        const out = trans && trans.text;
        if (typeof out !== 'string' || !out.trim()) throw new Error('Bing 返回空译文');
        return {
            text: out.trim(),
            detectedLang: (json[0].detectedLanguage && json[0].detectedLanguage.language) || null
        };
    }

    async function translateWithBing(text, from, to) {
        let auth = await getBingAuth(false);
        const chunks = splitByUnits(text, 900);
        const runAll = async () => {
            const parts = [];
            let detected = null;
            for (const chunk of chunks) {
                const result = await bingTranslateOnce(chunk, from, to, auth);
                parts.push(result.text);
                detected = detected || result.detectedLang;
            }
            return { text: parts.join(''), detectedLang: detected };
        };
        try {
            return await runAll();
        } catch (e) {
            if (!e.bingTokenExpired) throw e;
            auth = await getBingAuth(true);
            return await runAll();
        }
    }

    async function translateWithGoogle(text, from, to) {
        const sl = from === 'auto' ? 'auto' : from;
        const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=' +
            encodeURIComponent(sl) + '&tl=' + encodeURIComponent(to) +
            '&dt=t&q=' + encodeURIComponent(text);
        const raw = await gmRequest({ method: 'GET', url: url });
        let data;
        try {
            data = JSON.parse(raw);
        } catch (e) {
            throw new Error('Google 返回非 JSON');
        }
        const segments = Array.isArray(data && data[0]) ? data[0] : [];
        const out = segments.map(seg => (seg && seg[0]) || '').join('');
        if (!out.trim()) throw new Error('Google 返回空译文');
        return { text: out, detectedLang: (data && data[2]) || null };
    }

    const PROVIDERS = [
        {
            id: 'indexTranslate',
            label: 'Index-Translate (default)',
            translate: translateWithIndex,
            supports: () => true
        },
        {
            id: 'bing',
            label: 'Bing web',
            translate: translateWithBing,
            supports: code => code !== 'auto'
        },
        {
            id: 'google',
            label: 'Google',
            translate: translateWithGoogle,
            supports: () => true
        }
    ];

    const CACHE_LIMIT = 300;
    const translationCache = new Map();
    const MAX_ACTIVE = 2;
    let activeSlots = 0;
    const slotQueue = [];

    function releaseSlot() {
        const next = slotQueue.shift();
        if (next) next(releaseSlot);
        else activeSlots -= 1;
    }

    function acquireSlot() {
        return new Promise(resolve => {
            if (activeSlots < MAX_ACTIVE) {
                activeSlots += 1;
                resolve(releaseSlot);
            } else {
                slotQueue.push(resolve);
            }
        });
    }

    function delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    async function withRetry(fn) {
        let lastError;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                return await fn();
            } catch (e) {
                lastError = e;
                if (attempt === 0) await delay(500);
            }
        }
        throw lastError;
    }

    async function translateText(text, from, to, options) {
        if (!text) throw new Error('没有可翻译的文本');
        const force = !!(options && options.force);
        const cacheKey = [providerId, from, to, text].join('\u0001');
        if (!force && translationCache.has(cacheKey)) {
            return Object.assign({}, translationCache.get(cacheKey), { cached: true });
        }

        const release = await acquireSlot();
        try {
            const preferred = PROVIDERS.find(p => p.id === providerId) || PROVIDERS[0];
            const chain = [preferred].concat(PROVIDERS.filter(p => p !== preferred))
                .filter(p => p.supports(to));
            const failures = [];

            for (const provider of chain) {
                try {
                    const result = await withRetry(() => provider.translate(text, from, to));
                    const value = {
                        text: result.text,
                        detectedLang: result.detectedLang || null,
                        provider: provider.id
                    };
                    translationCache.set(cacheKey, value);
                    if (translationCache.size > CACHE_LIMIT) {
                        translationCache.delete(translationCache.keys().next().value);
                    }
                    return Object.assign({}, value, { cached: false });
                } catch (e) {
                    failures.push(provider.label + '：' + ((e && e.message) || e));
                    console.warn('[Torn Translator] ' + provider.id + ' failed:', (e && e.message) || e);
                }
            }
            if (!failures.length) throw new Error('没有可用翻译源');
            const err = new Error(failures.join('；'));
            err.failures = failures;
            throw err;
        } finally {
            release();
        }
    }

    function markOwn(el) {
        el.dataset[OWN_FLAG] = '1';
        return el;
    }

    function isOwn(node) {
        return !!(node && node.dataset && node.dataset[OWN_FLAG]);
    }

    const ERROR_CLASS = 'torn-translate-error';

    // 重新读取消息原文：隐藏本脚本插入的节点后再取 innerText。
    // 首次 processMessageNode 时节点可能尚未布局（虚拟列表 / 面板折叠），innerText 为空，
    // 直接缓存空串会让这条消息永久无法翻译，重试也只是再失败一次。
    function readSourceText(msgBody, stored) {
        const own = msgBody.querySelectorAll('[data-torn-own], .torn-translated-text, .' + ERROR_CLASS);
        const prev = [];
        for (let i = 0; i < own.length; i++) {
            prev.push(own[i].style.display);
            own[i].style.display = 'none';
        }
        let text = '';
        try {
            text = (msgBody.innerText || '').trim();
        } finally {
            for (let i = 0; i < own.length; i++) {
                if (prev[i]) own[i].style.display = prev[i];
                else own[i].style.removeProperty('display');
            }
        }
        if (text) return text;
        return (stored || '').trim();
    }

    function clearTranslateError(msgBody) {
        const el = msgBody.querySelector('.' + ERROR_CLASS);
        if (el) el.remove();
    }

    function showTranslateError(msgBody, reason, onRetry) {
        let box = msgBody.querySelector('.' + ERROR_CLASS);
        if (!box) {
            box = markOwn(document.createElement('div'));
            box.className = ERROR_CLASS;
            box.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:6px;color:#ff8a8a;font-size:11px;margin-top:3px;border-top:1px dashed #6b2b2b;padding-top:2px;';
            msgBody.appendChild(box);
        }
        box.textContent = '';

        const full = String(reason || '未知错误');
        const text = document.createElement('span');
        text.textContent = '翻译失败：' + (full.length > 90 ? full.slice(0, 90) + '…' : full);
        text.title = full;

        const retry = markOwn(document.createElement('span'));
        retry.textContent = '重试';
        retry.title = 'Retry translation';
        retry.style.cssText = 'cursor:pointer;color:#7fe9f5;text-decoration:underline;flex-shrink:0;';
        retry.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            onRetry();
        });

        box.appendChild(text);
        box.appendChild(retry);
    }

    function processMessageNode(node) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE || isOwn(node)) return;
        if (!node.closest(SELECTORS.chatRoot)) return;
        if (node.closest(SELECTORS.exclude)) return;

        const msgBody = node.matches(SELECTORS.message) ? node : node.querySelector(SELECTORS.message);
        if (!msgBody || msgBody.dataset.hasTranslateBtn) return;
        if (msgBody.closest(SELECTORS.exclude)) return;

        msgBody.dataset.hasTranslateBtn = 'true';
        if (!msgBody.dataset.originalText) {
            msgBody.dataset.originalText = msgBody.innerText.trim();
        }

        const translateBtn = markOwn(document.createElement('span'));
        translateBtn.textContent = ' 🌐';
        translateBtn.title = 'Translate message';
        translateBtn.style.cssText = 'cursor:pointer;font-size:11px;margin-left:5px;opacity:0.7;';
        translateBtn.dataset.state = 'idle';

        const setState = (state, label, title, opacity) => {
            translateBtn.dataset.state = state;
            translateBtn.textContent = label;
            translateBtn.title = title;
            translateBtn.style.opacity = opacity;
        };

        const applyTranslation = (result) => {
            let transElement = msgBody.querySelector('.torn-translated-text');
            if (!transElement) {
                transElement = markOwn(document.createElement('div'));
                transElement.className = 'torn-translated-text';
                transElement.style.cssText = 'color:#7fe9f5;font-style:italic;font-size:11px;margin-top:3px;border-top:1px dashed #444;padding-top:2px;white-space:pre-wrap;';
                msgBody.appendChild(transElement);
            }
            transElement.textContent = result.text;
            transElement.title = result.provider + (result.cached ? ' (cached)' : '');
        };

        const run = async (force) => {
            if (translateBtn.dataset.state === 'loading') return;

            const source = readSourceText(msgBody, msgBody.dataset.originalText);
            if (source) msgBody.dataset.originalText = source;

            if (!source) {
                setState('error', ' ⚠ 重试', '消息内容为空，无法翻译（点击重试）', '1');
                showTranslateError(msgBody, '消息内容为空，无法翻译', () => run(true));
                return;
            }

            setState('loading', ' ⏳', 'Translating...', '1');
            clearTranslateError(msgBody);

            try {
                const result = await translateText(source, 'auto', targetLang, { force: !!force });
                applyTranslation(result);
                setState('done', ' ✔', 'Translated by ' + result.provider + (result.cached ? ' (cached)' : '') + '（点击可重新翻译）', '0.7');
            } catch (err) {
                const reason = (err && err.message) || String(err);
                setState('error', ' ⚠ 重试', '翻译失败：' + reason + '（点击重试）', '1');
                showTranslateError(msgBody, reason, () => run(true));
                console.warn('[Torn Translator] 翻译失败', err);
            }
        };

        translateBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            run(translateBtn.dataset.state === 'done');
        });

        msgBody.appendChild(translateBtn);
    }

    const observer = new MutationObserver((mutations) => {
        if (document.body.classList.contains('pda-is-interacting')) return;
        for (const mutation of mutations) {
            mutation.addedNodes.forEach(node => processMessageNode(node));
        }
        if (layoutModule) layoutModule.onMutation(mutations);
    });

    let observedRoot = null;

    function observeChatRoot() {
        const root = document.querySelector(SELECTORS.chatRoot) || document.body;
        if (root === observedRoot) return;
        observer.disconnect();
        observedRoot = root;
        observer.observe(root, { childList: true, subtree: true });
        document.querySelectorAll(SELECTORS.message).forEach(node => processMessageNode(node));
        if (layoutModule) layoutModule.onRootReady();
    }

    function restorePosition(el) {
        const saved = GM_getValue(STORE.pos, null);
        const left = saved ? parseFloat(saved.left) : NaN;
        const top = saved ? parseFloat(saved.top) : NaN;
        if (Number.isFinite(left) && Number.isFinite(top)) {
            const maxLeft = Math.max(10, window.innerWidth - el.offsetWidth - 10);
            const maxTop = Math.max(10, window.innerHeight - el.offsetHeight - 10);
            el.style.left = Math.min(Math.max(10, left), maxLeft) + 'px';
            el.style.top = Math.min(Math.max(10, top), maxTop) + 'px';
            el.style.right = 'auto';
            el.style.bottom = 'auto';
        } else {
            el.style.top = '15px';
            el.style.right = '15px';
        }
    }

    function makeDraggable(el) {
        let isDragging = false;
        let startX = 0;
        let startY = 0;
        let initialLeft = 0;
        let initialTop = 0;

        const shouldIgnore = target => !!(
            target && typeof target.closest === 'function' &&
            target.closest('select, button, a, #torn-minimize-btn')
        );

        const startDrag = (clientX, clientY) => {
            isDragging = true;
            startX = clientX;
            startY = clientY;
            const rect = el.getBoundingClientRect();
            initialLeft = rect.left;
            initialTop = rect.top;
            el.style.left = `${initialLeft}px`;
            el.style.top = `${initialTop}px`;
            el.style.right = 'auto';
            el.style.bottom = 'auto';
        };

        const moveDrag = (clientX, clientY) => {
            if (!isDragging) return;
            const dx = clientX - startX;
            const dy = clientY - startY;
            const maxLeft = Math.max(10, window.innerWidth - el.offsetWidth - 10);
            const maxTop = Math.max(10, window.innerHeight - el.offsetHeight - 10);
            const newLeft = Math.min(Math.max(10, initialLeft + dx), maxLeft);
            const newTop = Math.min(Math.max(10, initialTop + dy), maxTop);
            el.style.left = `${newLeft}px`;
            el.style.top = `${newTop}px`;
        };

        const endDrag = () => {
            if (!isDragging) return;
            isDragging = false;
            GM_setValue(STORE.pos, {
                left: parseFloat(el.style.left),
                top: parseFloat(el.style.top)
            });
        };

        el.addEventListener('mousedown', (e) => {
            if (shouldIgnore(e.target)) return;
            startDrag(e.clientX, e.clientY);
            const onMouseMove = (ev) => moveDrag(ev.clientX, ev.clientY);
            const onMouseUp = () => {
                endDrag();
                document.removeEventListener('mousemove', onMouseMove);
                document.removeEventListener('mouseup', onMouseUp);
            };
            document.addEventListener('mousemove', onMouseMove);
            document.addEventListener('mouseup', onMouseUp);
        });

        el.addEventListener('touchstart', (e) => {
            if (shouldIgnore(e.target)) return;
            const touch = e.touches[0];
            startDrag(touch.clientX, touch.clientY);
        }, { passive: true });

        el.addEventListener('touchmove', (e) => {
            if (!isDragging) return;
            const touch = e.touches[0];
            moveDrag(touch.clientX, touch.clientY);
        }, { passive: true });

        el.addEventListener('touchend', endDrag);

        window.addEventListener('resize', () => {
            if (!el.style.left || !el.style.top) return;
            const maxLeft = Math.max(10, window.innerWidth - el.offsetWidth - 10);
            const maxTop = Math.max(10, window.innerHeight - el.offsetHeight - 10);
            el.style.left = Math.min(Math.max(10, parseFloat(el.style.left)), maxLeft) + 'px';
            el.style.top = Math.min(Math.max(10, parseFloat(el.style.top)), maxTop) + 'px';
        });
    }

    function injectLanguageSelector() {
        if (document.getElementById('torn-lang-selector-wrap')) return;

        const container = document.createElement('div');
        container.id = 'torn-lang-selector-wrap';
        container.title = '译文会发送至所选翻译服务（Index-Translate / Bing / Google）';
        container.style.cssText = `
            position:fixed;
            z-index:500;
            background:rgba(30,30,36,0.95);
            border:1px solid #7fe9f5;
            padding:6px 8px;
            border-radius:6px;
            display:flex;
            align-items:center;
            gap:6px;
            font-family:Arial,sans-serif;
            box-shadow:0 4px 10px rgba(0,0,0,0.6);
            cursor:move;
            user-select:none;
            touch-action:none;
        `;

        const dragHandle = document.createElement('span');
        dragHandle.textContent = '⠿';
        dragHandle.style.cssText = 'color:#7fe9f5;font-size:12px;cursor:move;';

        const contentBox = document.createElement('div');
        contentBox.style.cssText = `
            display:${isMinimized ? 'none' : 'flex'};
            flex-direction:row;
            align-items:center;
            gap:4px;
        `;

        const label = document.createElement('span');
        label.textContent = '🌐';
        label.style.cssText = 'color:#7fe9f5;font-size:10px;font-weight:bold;pointer-events:none;';

        const selectStyle = `
            background:#2a2a32;
            color:#fff;
            border:1px solid #555;
            border-radius:2px;
            font-size:10px;
            padding:2px 4px;
            outline:none;
            cursor:pointer;
            max-width:130px;
        `;

        const langSelect = document.createElement('select');
        langSelect.style.cssText = selectStyle;
        langSelect.title = '目标语言';
        languages.forEach(lang => {
            const opt = document.createElement('option');
            opt.value = lang.code;
            opt.textContent = lang.name;
            if (lang.code === targetLang) opt.selected = true;
            langSelect.appendChild(opt);
        });
        langSelect.onchange = () => {
            targetLang = langSelect.value;
            GM_setValue(STORE.targetLang, targetLang);
            document.querySelectorAll('#chatRoot .tt-input-translate-btn[data-state="idle"]').forEach(btn => {
                btn.title = `Translate input to ${targetLang} (configured target language)`;
            });
        };

        const providerSelect = document.createElement('select');
        providerSelect.style.cssText = selectStyle + 'max-width:118px;';
        providerSelect.title = '翻译源';
        PROVIDERS.forEach(provider => {
            const opt = document.createElement('option');
            opt.value = provider.id;
            opt.textContent = provider.label;
            if (provider.id === providerId) opt.selected = true;
            providerSelect.appendChild(opt);
        });
        providerSelect.onchange = () => {
            providerId = providerSelect.value;
            GM_setValue(STORE.provider, providerId);
        };

        contentBox.appendChild(label);
        contentBox.appendChild(langSelect);
        contentBox.appendChild(providerSelect);

        const minimizeBtn = document.createElement('span');
        minimizeBtn.id = 'torn-minimize-btn';
        minimizeBtn.textContent = isMinimized ? '+' : '_';
        minimizeBtn.title = isMinimized ? 'Expand' : 'Minimize';
        minimizeBtn.style.cssText = `
            color:#7fe9f5;
            font-size:12px;
            font-weight:bold;
            cursor:pointer;
            padding:0 2px;
            line-height:1;
        `;
        minimizeBtn.onclick = (e) => {
            e.stopPropagation();
            isMinimized = !isMinimized;
            GM_setValue(STORE.minimized, isMinimized);
            contentBox.style.display = isMinimized ? 'none' : 'flex';
            minimizeBtn.textContent = isMinimized ? '+' : '_';
            minimizeBtn.title = isMinimized ? 'Expand' : 'Minimize';
        };

        const tipLink = document.createElement('a');
        tipLink.href = 'https://www.torn.com/profiles.php?XID=4021053';
        tipLink.target = '_blank';
        tipLink.title = 'Buy Carol a coffee / Tip';
        tipLink.textContent = '♡';
        tipLink.style.cssText = 'text-decoration:none;color:#7fe9f5;font-size:12px;cursor:pointer;margin-left:2px;';

        container.appendChild(dragHandle);
        container.appendChild(contentBox);
        container.appendChild(minimizeBtn);
        container.appendChild(tipLink);

        document.body.appendChild(container);
        restorePosition(container);
        makeDraggable(container);
    }

    function normalizeProvider() {
        if (!PROVIDERS.some(provider => provider.id === providerId)) {
            providerId = PROVIDERS[0].id;
            GM_setValue(STORE.provider, providerId);
        }
    }


    // ===== Chat layout module: Torn City - Chat 30.1.js v1.5.2.3 =====
    // GPL-3.0-only, Copyright (c) LuaMoRuffle [4261602]. Integrated with attribution.
    function createChatLayout() {

  const MIN_WIDTH = 195;
  const MIN_HEIGHT = 180;
  const BASE_VANILLA_WIDTH = 300;
  const BASE_VANILLA_HEIGHT = 400;
  const TEXTAREA_MIN_HEIGHT = 40;
  const TEXTAREA_AUTOGROW_MAX_HEIGHT = 120;
  const TEXTAREA_MAX_HEIGHT = 240;
  const FLOATING_TUCK_RATIO = 0.5;
  const FLOATING_MIN_VISIBLE_BOTTOM = 76;

  let vanillaChatWidth = BASE_VANILLA_WIDTH;
  let vanillaChatHeight = BASE_VANILLA_HEIGHT;

  const STORAGE_KEY = 'torn_pda_chat_session_layout';
  const activeChatStates = new Map();
  let highestZIndex = 100;
  let frontFloatingEl = null;
  let isScanningScheduled = false;

  function bringFloatingToFront(itemEl) {
    if (!itemEl || frontFloatingEl === itemEl) return;
    frontFloatingEl = itemEl;
    highestZIndex += 1;
    if (highestZIndex > 180) {
      highestZIndex = 110;
      const chatRoot = document.getElementById('chatRoot');
      const allFloating = chatRoot ? chatRoot.querySelectorAll('.pda-floating-window') : [];
      for (let i = 0; i < allFloating.length; i++) {
        if (allFloating[i] !== itemEl) {
          allFloating[i].style.setProperty('z-index', '105', 'important');
        }
      }
    }
    itemEl.style.setProperty('z-index', highestZIndex.toString(), 'important');
  }

  function escapeSelector(str) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(str);
    }
    return String(str).replace(/([ !"#$%&'()*+,.\/:;<=>?@[\\\]^`{|}~])/g, '\\$1');
  }

  function normalizeTitleKey(text) {
    if (!text) return '';
    return 'chat_' + String(text).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  }

  function getInnerChatBox(itemEl) {
    if (!itemEl) return null;
    return (
      itemEl.querySelector('[class*="root___Ex8tg"]') ||
      itemEl.querySelector('button[class*="header___"]')?.parentElement?.parentElement ||
      itemEl.firstElementChild
    );
  }

  function isChatBoxMinimized(chatBox) {
    if (!chatBox) return false;
    const hasVisibleClass = chatBox.matches('[class*="visible___"]');
    const hasVisibleContent = Boolean(chatBox.querySelector('[class*="content___"]:not([style*="display: none"])'));
    return !hasVisibleClass && !hasVisibleContent;
  }

  function loadPersistedSessionStates() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      for (const [cid, s] of Object.entries(parsed)) {
        if (!cid || !s || typeof s !== 'object') continue;
        activeChatStates.set(cid, {
          isFloating: Boolean(s.isFloating),
          isCustomResized: Boolean(s.isCustomResized),
          x: typeof s.x === 'number' && !isNaN(s.x) ? s.x : null,
          y: typeof s.y === 'number' && !isNaN(s.y) ? s.y : null,
          w: typeof s.w === 'number' && !isNaN(s.w) ? s.w : null,
          h: typeof s.h === 'number' && !isNaN(s.h) ? s.h : null,
        });
      }
    } catch (_) {}
  }

  function savePersistedSessionStates() {
    try {
      const layout = {};
      for (const [cid, s] of activeChatStates.entries()) {
        if (!cid || !s) continue;
        if (s.isFloating || s.isCustomResized) {
          layout[cid] = {
            isFloating: Boolean(s.isFloating),
            isCustomResized: Boolean(s.isCustomResized),
            x: s.x,
            y: s.y,
            w: s.w,
            h: s.h,
          };
        }
      }
      if (Object.keys(layout).length > 0) {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
      } else {
        sessionStorage.removeItem(STORAGE_KEY);
      }
    } catch (_) {}
  }

  loadPersistedSessionStates();

  function getChatState(chatId) {
    if (!activeChatStates.has(chatId)) {
      activeChatStates.set(chatId, {
        isFloating: false,
        isCustomResized: false,
        x: null,
        y: null,
        w: null,
        h: null,
      });
    }
    return activeChatStates.get(chatId);
  }

  function updateVanillaDimensions() {
    const chatRoot = document.getElementById('chatRoot');
    if (!chatRoot) return;

    const sizeContainer = chatRoot.querySelector('[class*="panelSizeContainer___"], #settings_panel');
    if (sizeContainer) {
      const ranges = sizeContainer.querySelectorAll('input[type="range"]');
      if (ranges.length >= 2) {
        const hVal = parseInt(ranges[0].value, 10);
        const wVal = parseInt(ranges[1].value, 10);
        if (!isNaN(hVal) && hVal >= 65 && hVal <= 300) {
          vanillaChatHeight = Math.round(BASE_VANILLA_HEIGHT * (hVal / 100));
        }
        if (!isNaN(wVal) && wVal >= 65 && wVal <= 200) {
          vanillaChatWidth = Math.round(BASE_VANILLA_WIDTH * (wVal / 100));
        }
        return;
      }
    }

    const normalChatBoxes = chatRoot.querySelectorAll(
      '[class*="item___"]:not(.pda-floating-window) [class*="root___IOJWq"], ' +
      '[class*="item___"]:not(.pda-floating-window) [class*="root___Ex8tg"]:not(#people_panel):not(#settings_panel):not(#notes_panel)'
    );
    for (let i = 0; i < normalChatBoxes.length; i++) {
      const box = normalChatBoxes[i];
      const item = box.closest('[class*="item___Db3l9"], [class*="item___"]');
      const cid = item ? getChatId(item) : null;
      const s = cid ? activeChatStates.get(cid) : null;
      if (s && s.isCustomResized) continue;

      const sw = parseInt(box.style.width, 10);
      const sh = parseInt(box.style.height, 10);
      if (!isNaN(sw) && sw >= 195 && sw <= 600) {
        vanillaChatWidth = sw;
      }
      if (!isNaN(sh) && sh >= 260 && sh <= 1200) {
        vanillaChatHeight = sh;
      }
      if (sw && sh) break;
    }
  }

  const TAB_INSTANCE_ID = Math.random().toString(36).slice(2);
  const syncChannel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('torn_pda_chat_sync')
    : null;

  function broadcast(data) {
    if (!syncChannel) return;
    try {
      syncChannel.postMessage({ ...data, sender: TAB_INSTANCE_ID });
    } catch (_) {}
  }

  if (syncChannel) {
    syncChannel.onmessage = (e) => {
      const data = e.data;
      if (!data || data.sender === TAB_INSTANCE_ID) return;

      if (data.type === 'FLOAT') {
        const state = getChatState(data.chatId);
        Object.assign(state, data.state, { isFloating: true });
        savePersistedSessionStates();
        const itemEl = findChatElement(data.chatId);
        if (itemEl) {
          const chatBox = getInnerChatBox(itemEl);
          applyFloatingState(itemEl, chatBox, state);
          const btn = itemEl.querySelector('.pda-header-btn');
          if (btn) { btn.classList.add('active'); btn.title = 'Dock'; }
          realignDockedSlots();
        }
      } else if (data.type === 'DOCK') {
        const state = getChatState(data.chatId);
        const itemEl = findChatElement(data.chatId);
        if (itemEl) {
          const chatBox = getInnerChatBox(itemEl);
          dockWindow(itemEl, chatBox, state, true);
        } else {
          state.isFloating = false;
          state.isCustomResized = false;
          state.w = null;
          state.h = null;
          state.x = null;
          state.y = null;
          savePersistedSessionStates();
        }
      } else if (data.type === 'MOVE_RESIZE') {
        const state = getChatState(data.chatId);
        Object.assign(state, data.state);
        savePersistedSessionStates();
        const itemEl = findChatElement(data.chatId);
        if (itemEl) {
          const chatBox = getInnerChatBox(itemEl);
          if (state.isFloating) {
            applyFloatingState(itemEl, chatBox, state);
          } else {
            applySizeOnly(chatBox, state);
            realignDockedSlots(false);
          }
        }
      } else if (data.type === 'REQUEST_SYNC') {
        const layoutPayload = {};
        for (const [cid, s] of activeChatStates.entries()) {
          if (s.isFloating || s.isCustomResized) {
            layoutPayload[cid] = { isFloating: s.isFloating, isCustomResized: s.isCustomResized, x: s.x, y: s.y, w: s.w, h: s.h };
          }
        }
        if (Object.keys(layoutPayload).length > 0) {
          broadcast({ type: 'SYNC_RESPONSE', allStates: layoutPayload });
        }
      } else if (data.type === 'SYNC_RESPONSE' && data.allStates) {
        for (const [cid, s] of Object.entries(data.allStates)) {
          const state = getChatState(cid);
          Object.assign(state, s);
          const itemEl = findChatElement(cid);
          if (itemEl) {
            const chatBox = getInnerChatBox(itemEl);
            if (state.isFloating) {
              applyFloatingState(itemEl, chatBox, state);
              const btn = itemEl.querySelector('.pda-header-btn');
              if (btn) { btn.classList.add('active'); btn.title = 'Dock'; }
            } else {
              applySizeOnly(chatBox, state);
            }
          }
        }
        savePersistedSessionStates();
        realignDockedSlots(false);
      }
    };

    broadcast({ type: 'REQUEST_SYNC' });
  }

  function injectStyles() {
    if (document.getElementById('torn-chat-pda-styles')) return;

    const style = document.createElement('style');
    style.id = 'torn-chat-pda-styles';
    style.textContent = `
      #chatRoot [class*="item___"].pda-floating-window {
        position: fixed !important;
        right: auto !important;
        bottom: auto !important;
        transform: none !important;
        margin: 0 !important;
        transition: none !important;
        overscroll-behavior: contain !important;
      }
      #chatRoot [class*="item___"].pda-floating-window [class*="root___tV4zg"] {
        transform: none !important;
        transition: none !important;
      }
      #chatRoot [class*="item___"].pda-floating-window *:not(.pda-header-btn) {
        transition: none !important;
        -webkit-transition: none !important;
      }
      #chatRoot [class*="item___"].pda-floating-window [class*="root___Ex8tg"] {
        box-shadow: 0 4px 18px rgba(0, 0, 0, 0.32), 0 1px 3px rgba(0, 0, 0, 0.16) !important;
        border: 1px solid rgba(0, 0, 0, 0.08) !important;
        border-radius: 8px !important;
        transition: none !important;
        position: relative !important;
      }
      body.dark-mode #chatRoot [class*="item___"].pda-floating-window [class*="root___Ex8tg"],
      html.dark-mode #chatRoot [class*="item___"].pda-floating-window [class*="root___Ex8tg"] {
        box-shadow: 0 4px 18px rgba(0, 0, 0, 0.45), 0 1px 3px rgba(0, 0, 0, 0.25) !important;
        border: 1px solid rgba(255, 255, 255, 0.10) !important;
      }
      #chatRoot [class*="item___"].pda-floating-window button[class*="header___"] {
        touch-action: none !important;
      }
      #chatRoot [class*="item___"].pda-primed-to-dock [class*="root___Ex8tg"] {
        opacity: 0.65 !important;
        box-shadow: 0 0 0 2px #38bdf8, 0 6px 20px rgba(0, 0, 0, 0.4) !important;
      }
      .pda-header-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        margin-right: 4px;
        cursor: pointer;
        background: transparent;
        border: none;
        color: #9ca3af;
        border-radius: 4px;
        transition: color 0.15s ease, background 0.15s ease;
        flex-shrink: 0;
      }
      .pda-header-btn:hover { color: #ffffff; background: rgba(255, 255, 255, 0.18); }
      .pda-header-btn.active { color: #38bdf8; }
      #chatRoot .pda-chat-box {
        position: relative !important;
      }
      .pda-resize-handle-tl {
        position: absolute;
        top: 0;
        left: 0;
        width: 38px;
        height: 38px;
        cursor: nwse-resize;
        z-index: 9999 !important;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
      }
      @media (pointer: coarse) {
        .pda-resize-handle-tl {
          width: 44px;
          height: 44px;
        }
      }
      .pda-resize-handle-tl::after {
        content: '';
        position: absolute;
        top: 6px;
        left: 6px;
        width: 9px;
        height: 9px;
        border-top: 2px solid rgba(255, 255, 255, 0.55);
        border-left: 2px solid rgba(255, 255, 255, 0.55);
        filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.85));
        border-radius: 1px 0 0 0;
        transition: border-color 0.15s ease;
      }
      .pda-resize-handle-tl:hover::after,
      .pda-resize-handle-tl:active::after { border-color: #38bdf8; }
      body.pda-is-interacting { user-select: none !important; -webkit-user-select: none !important; }
      body.pda-is-interacting.pda-cursor-grab,
      body.pda-is-interacting.pda-cursor-grab #chatRoot { cursor: grabbing !important; }
      body.pda-is-interacting.pda-cursor-resize,
      body.pda-is-interacting.pda-cursor-resize #chatRoot { cursor: nwse-resize !important; }
      .pda-no-transition,
      .pda-no-transition * { transition: none !important; transition-duration: 0s !important; -webkit-transition: none !important; }
      #chatRoot [class*="root___aBCjE"] {
        flex-shrink: 0 !important;
      }
      #chatRoot [class*="scrollWrapper___"] {
        overscroll-behavior: contain !important;
        -webkit-overflow-scrolling: touch;
      }
      #chatRoot textarea[class*="_resizable-chat_"],
      #chatRoot [class*="root___Ex8tg"] textarea[class*="textarea___"],
      #chatRoot [class*="root___aBCjE"] textarea,
      #chatRoot [class*="item___"] textarea {
        min-height: 40px !important;
        max-height: 240px !important;
        resize: none !important;
        box-sizing: border-box !important;
      }
      .pda-input-drag-handle {
        height: 8px;
        margin: 2px 0;
        cursor: ns-resize;
        touch-action: none;
        user-select: none;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        position: relative;
        z-index: 10;
        flex-shrink: 0 !important;
      }
      .pda-input-drag-handle::before {
        content: '';
        width: 32px;
        height: 3px;
        background: rgba(0, 0, 0, 0.35);
        box-shadow: 0 1px 0 rgba(255, 255, 255, 0.6);
        border-radius: 2px;
        transition: background 0.15s ease;
      }
      .pda-input-drag-handle:hover::before,
      .pda-input-drag-handle:active::before {
        background: #0284c7;
      }
      body.dark-mode .pda-input-drag-handle::before,
      html.dark-mode .pda-input-drag-handle::before {
        background: rgba(255, 255, 255, 0.3);
        box-shadow: 0 1px 0 rgba(0, 0, 0, 0.5);
      }
      body.dark-mode .pda-input-drag-handle:hover::before,
      body.dark-mode .pda-input-drag-handle:active::before,
      html.dark-mode .pda-input-drag-handle:hover::before,
      html.dark-mode .pda-input-drag-handle:active::before {
        background: #38bdf8;
      }
      #chatRoot textarea[class*="textarea___"] {
        padding-right: 32px !important;
      }
      #chatRoot .tt-input-translate-btn {
        position: absolute;
        top: 6px;
        right: 6px;
        z-index: 30;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        padding: 0;
        border: 1px solid rgba(0, 0, 0, 0.18);
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.9);
        color: #334155;
        font: 600 12px/1 system-ui, sans-serif;
        cursor: pointer;
        opacity: 0.6;
        transition: opacity 0.15s ease, background 0.15s ease;
      }
      #chatRoot .tt-input-translate-btn:hover,
      #chatRoot .tt-input-translate-btn:focus-visible {
        opacity: 1;
        background: #e0f2fe;
      }
      #chatRoot .tt-input-translate-btn[data-state="loading"] {
        opacity: 1;
        color: #0284c7;
        cursor: progress;
      }
      #chatRoot .tt-input-translate-btn[data-state="error"] {
        opacity: 1;
        color: #dc2626;
      }
      body.dark-mode #chatRoot .tt-input-translate-btn,
      html.dark-mode #chatRoot .tt-input-translate-btn {
        background: rgba(30, 41, 59, 0.92);
        color: #e2e8f0;
        border-color: rgba(255, 255, 255, 0.22);
      }
      body.dark-mode #chatRoot .tt-input-translate-btn:hover,
      html.dark-mode #chatRoot .tt-input-translate-btn:hover {
        background: #0369a1;
      }
      #pda-dock-zone-indicator {
        position: fixed;
        right: 0;
        bottom: 0;
        height: 76px;
        border: 2px dashed rgba(56, 189, 248, 0.55);
        border-bottom: none;
        border-right: none;
        background: rgba(56, 189, 248, 0.08);
        border-radius: 8px 0 0 0;
        backdrop-filter: blur(4px);
        opacity: 0;
        pointer-events: none;
        z-index: 999999;
        transition: opacity 0.15s ease, transform 0.15s ease;
      }
      #pda-dock-zone-indicator.visible { opacity: 1; transform: translateY(-2px); }
    `;
    document.head.appendChild(style);
  }

  function ensureDockZoneIndicator() {
    let indicator = document.getElementById('pda-dock-zone-indicator');
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.id = 'pda-dock-zone-indicator';
      document.body.appendChild(indicator);
    }
    return indicator;
  }

  function getDockAnchorLeft() {
    const chatRoot = document.getElementById('chatRoot');
    const anchorBtn = chatRoot?.querySelector('#chat_panel_button\\:faction, #chat_panel_button\\:global, [id*="chat_panel_button:"], [class*="root___Ef1Ql"]');
    const rect = anchorBtn?.getBoundingClientRect();
    if (rect && rect.left > 0) {
      return Math.floor(rect.left);
    }
    return window.innerWidth - 420;
  }

  function setDockIndicatorVisible(show) {
    const indicator = ensureDockZoneIndicator();
    if (show) {
      const minX = getDockAnchorLeft();
      indicator.style.left = `${minX}px`;
      indicator.style.right = '0px';
      indicator.style.width = 'auto';
      indicator.classList.add('visible');
    } else {
      indicator.classList.remove('visible');
    }
  }

  const UTILITY_PANEL_IDS = ['people_panel', 'notes_panel', 'settings_panel'];

  function isUtilityPanel(itemEl) {
    if (!itemEl) return false;
    for (let i = 0; i < UTILITY_PANEL_IDS.length; i++) {
      if (itemEl.querySelector(`#${UTILITY_PANEL_IDS[i]}, [id*="${UTILITY_PANEL_IDS[i]}"]`)) {
        return true;
      }
    }
    return false;
  }

  function findChatElement(chatId, buttonEl = null) {
    if (!chatId) return null;
    const chatRoot = document.getElementById('chatRoot');
    if (!chatRoot) return null;

    const safeId = escapeSelector(chatId);

    let itemEl = chatRoot.querySelector(`[data-pda-chat-id="${safeId}"]`);
    if (itemEl) return itemEl;

    const box = chatRoot.querySelector(`#${safeId}`);
    if (box) {
      itemEl = box.closest('[class*="item___Db3l9"], [class*="item___"]');
      if (itemEl) return itemEl;
    }

    const btn = buttonEl || chatRoot.querySelector(`#chat_panel_button\\:${safeId}`);
    if (btn) {
      if (!btn.__pdaTitleKey) {
        const btnTitle = btn.getAttribute('title') || btn.getAttribute('aria-label') || btn.textContent;
        btn.__pdaTitleKey = normalizeTitleKey(btnTitle);
      }
      const normalizedBtnKey = btn.__pdaTitleKey;
      if (normalizedBtnKey && normalizedBtnKey !== 'chat_') {
        const safeBtnKey = escapeSelector(normalizedBtnKey);
        itemEl = chatRoot.querySelector(`[data-pda-chat-id="${safeBtnKey}"]`);
        if (itemEl) return itemEl;
      }
    }

    return null;
  }

  function getChatId(itemEl) {
    if (!itemEl || isUtilityPanel(itemEl)) return null;

    const chatRoot = document.getElementById('chatRoot');
    if (!chatRoot || !chatRoot.contains(itemEl)) return null;

    const existing = itemEl.getAttribute('data-pda-chat-id');
    if (existing) return existing;

    const chatBox = getInnerChatBox(itemEl);
    if (chatBox && chatBox.id) {
      const id = chatBox.id.toLowerCase().trim();
      if (UTILITY_PANEL_IDS.includes(id)) return null;
      return id;
    }

    const titleSpan = itemEl.querySelector('[class*="title___"]') || itemEl.querySelector('button[class*="header___"] span[title]');
    if (titleSpan) {
      const titleAttr = titleSpan.getAttribute('title') || titleSpan.textContent;
      if (titleAttr && titleAttr.trim()) {
        return normalizeTitleKey(titleAttr);
      }
    }

    return null;
  }

  function attachPdaController(itemEl) {
    if (!itemEl || itemEl.__pdaAttached || isUtilityPanel(itemEl)) return;

    const chatRoot = document.getElementById('chatRoot');
    if (!chatRoot || !chatRoot.contains(itemEl)) return;

    const chatId = getChatId(itemEl);
    if (!chatId) return;

    const chatBox = getInnerChatBox(itemEl);
    const headerBtn = itemEl.querySelector('button[class*="header___"]');
    if (!chatBox || !headerBtn) return;

    itemEl.__pdaAttached = true;
    itemEl.setAttribute('data-pda-chat-id', chatId);
    chatBox.classList.add('pda-chat-box');

    const state = getChatState(chatId);

    itemEl.addEventListener('pointerdown', () => {
      if (state.isFloating) {
        bringFloatingToFront(itemEl);
      }
    }, { passive: true });

    insertTopLeftResizeHandle(chatBox, chatId, state, itemEl);

    insertHeaderControls(headerBtn, chatId, state, itemEl, chatBox);

    attachHeaderDragging(headerBtn, chatId, state, itemEl, chatBox);

    attachTextareaDragHandle(chatBox);

    if (state.isFloating) {
      applyFloatingState(itemEl, chatBox, state);
      const btn = itemEl.querySelector('.pda-header-btn');
      if (btn) { btn.classList.add('active'); btn.title = 'Dock'; }
      realignDockedSlots(false);
    } else if (state.isCustomResized) {
      applySizeOnly(chatBox, state);
    } else {
      if (!isChatBoxMinimized(chatBox)) {
        if (!chatBox.style.height) {
          chatBox.style.setProperty('height', `${vanillaChatHeight}px`);
        }
        if (!chatBox.style.width) {
          chatBox.style.setProperty('width', `${vanillaChatWidth}px`);
        }
      }
    }
  }

  function buildDockedSlotOrder() {
    const chatRoot = document.getElementById('chatRoot');
    if (!chatRoot) return { ordered: [], utilityOffset: 0 };

    let utilityOffset = 0;
    for (let i = 0; i < UTILITY_PANEL_IDS.length; i++) {
      const panel = chatRoot.querySelector('#' + UTILITY_PANEL_IDS[i]);
      if (!panel) continue;
      const item = panel.closest('[class*="item___Db3l9"], [class*="item___"]');
      if (item && item.offsetParent !== null && !item.classList.contains('pda-floating-window')) {
        const rect = item.getBoundingClientRect();
        const w = (rect && rect.width > 0) ? Math.round(rect.width) : (parseInt(panel.style.width, 10) || vanillaChatWidth);
        utilityOffset += w + 3;
      }
    }

    const allItems = chatRoot.querySelectorAll('[class*="item___Db3l9"], [class*="item___"]');
    const openById = new Map();
    const dockedItems = [];

    for (let i = 0; i < allItems.length; i++) {
      const el = allItems[i];
      if (!chatRoot.contains(el) || isUtilityPanel(el) || el.classList.contains('pda-floating-window')) continue;
      const cid = getChatId(el);
      if (!cid) continue;
      const state = getChatState(cid);
      if (state.isFloating) continue;

      const chatBox = getInnerChatBox(el);
      const entry = { el, cid, state, chatBox };
      openById.set(cid, entry);
      dockedItems.push(entry);
    }

    if (dockedItems.length === 0) return { ordered: [], utilityOffset };

    const ordered = [];
    const positionedItems = new Set();
    const buttons = chatRoot.querySelectorAll('[id*="chat_panel_button:"]');

    if (buttons.length > 0) {
      for (let i = buttons.length - 1; i >= 0; i--) {
        const btn = buttons[i];
        const channelId = btn.id.replace('chat_panel_button:', '').toLowerCase().trim();
        if (!channelId || UTILITY_PANEL_IDS.includes(channelId)) continue;

        let entry = openById.get(channelId);
        if (!entry) {
          if (!btn.__pdaTitleKey) {
            const btnTitle = btn.getAttribute('title') || btn.getAttribute('aria-label') || btn.textContent;
            btn.__pdaTitleKey = normalizeTitleKey(btnTitle);
          }
          if (btn.__pdaTitleKey && btn.__pdaTitleKey !== 'chat_') {
            entry = openById.get(btn.__pdaTitleKey);
          }
        }

        if (!entry || positionedItems.has(entry.el)) continue;
        positionedItems.add(entry.el);
        ordered.push(entry);
      }
    }

    for (let i = 0; i < dockedItems.length; i++) {
      const entry = dockedItems[i];
      if (positionedItems.has(entry.el)) continue;
      positionedItems.add(entry.el);
      ordered.push(entry);
    }

    return { ordered, utilityOffset };
  }

  function applyDockedSlotOrder(ordered, utilityOffset, isLive = false) {
    if (!ordered || ordered.length === 0) return;
    const targetTransition = isLive ? '0s' : '150ms';
    let accumulatedOffset = utilityOffset;

    for (let i = 0; i < ordered.length; i++) {
      const { el, state, chatBox } = ordered[i];
      const targetTransform = `translateX(-${accumulatedOffset}px)`;
      if (el.style.transform !== targetTransform) {
        el.style.setProperty('transform', targetTransform);
      }
      if (el.style.transitionDuration !== targetTransition) {
        el.style.setProperty('transition-duration', targetTransition);
      }
      const itemW = (state.isCustomResized && state.w) ? state.w : (
        (chatBox && parseInt(chatBox.style.width, 10)) ||
        vanillaChatWidth
      );
      accumulatedOffset += itemW + 3;
    }
  }

  function realignDockedSlots(isLive = false) {
    const { ordered, utilityOffset } = buildDockedSlotOrder();
    applyDockedSlotOrder(ordered, utilityOffset, isLive === true);
  }

  function applySizeOnly(chatBox, state) {
    if (!chatBox) return;
    const targetW = (state.isCustomResized && state.w) ? state.w : vanillaChatWidth;
    const expectedW = `${targetW}px`;
    if (chatBox.style.width !== expectedW) {
      if (state.isCustomResized) {
        chatBox.style.setProperty('width', expectedW, 'important');
      } else {
        chatBox.style.setProperty('width', expectedW);
      }
    }

    if (!isChatBoxMinimized(chatBox)) {
      const targetH = (state.isCustomResized && state.h) ? state.h : vanillaChatHeight;
      const expectedH = `${targetH}px`;
      if (chatBox.style.height !== expectedH) {
        if (state.isCustomResized) {
          chatBox.style.setProperty('height', expectedH, 'important');
        } else {
          chatBox.style.setProperty('height', expectedH);
        }
      }
    } else if (chatBox.style.height) {
      chatBox.style.removeProperty('height');
    }
  }

  function applyFloatingState(itemEl, chatBox, state) {
    itemEl.classList.add('pda-floating-window');

    const vpW = window.innerWidth;
    const vpH = window.innerHeight;

    const currentW = (state.isCustomResized && state.w) ? state.w : (state.w || vanillaChatWidth);
    const currentH = (state.isCustomResized && state.h) ? state.h : (state.h || vanillaChatHeight);

    let x = state.x != null ? state.x : Math.max(20, vpW - currentW - 40);
    let y = state.y != null ? state.y : Math.max(40, vpH - currentH - 60);

    const minVisibleWidth = Math.round(currentW * (1 - FLOATING_TUCK_RATIO));
    const maxAllowedX = Math.max(0, vpW - minVisibleWidth);
    x = Math.max(0, Math.min(x, maxAllowedX));
    y = Math.max(0, Math.min(y, vpH - FLOATING_MIN_VISIBLE_BOTTOM));

    state.x = x;
    state.y = y;

    itemEl.style.setProperty('left', `${x}px`, 'important');
    itemEl.style.setProperty('top', `${y}px`, 'important');
    itemEl.style.setProperty('right', 'auto', 'important');
    itemEl.style.setProperty('bottom', 'auto', 'important');
    itemEl.style.setProperty('transform', 'none', 'important');

    bringFloatingToFront(itemEl);

    applySizeOnly(chatBox, state);
  }

  function dockWindow(itemEl, chatBox, state, skipBroadcast = false) {
    state.isFloating = false;
    state.isCustomResized = false;
    if (frontFloatingEl === itemEl) {
      frontFloatingEl = null;
    }
    itemEl.classList.remove('pda-floating-window', 'pda-primed-to-dock');

    ['position', 'left', 'top', 'right', 'bottom', 'transform', 'margin', 'transition'].forEach((p) => itemEl.style.removeProperty(p));
    itemEl.style.setProperty('z-index', 'auto');
    if (chatBox) {
      ['transition'].forEach((p) => chatBox.style.removeProperty(p));
      chatBox.style.setProperty('width', `${vanillaChatWidth}px`);
      chatBox.style.setProperty('height', `${vanillaChatHeight}px`);
    }

    state.w = null;
    state.h = null;
    state.x = null;
    state.y = null;

    const floatBtn = itemEl.querySelector('.pda-header-btn');
    if (floatBtn) {
      floatBtn.classList.remove('active');
      floatBtn.title = 'Float';
    }

    const chatId = itemEl.getAttribute('data-pda-chat-id') || getChatId(itemEl);
    if (!skipBroadcast && chatId) {
      broadcast({ type: 'DOCK', chatId });
    }

    savePersistedSessionStates();

    realignDockedSlots();
    window.dispatchEvent(new Event('resize'));
  }

  function insertHeaderControls(headerBtn, chatId, state, itemEl, chatBox) {
    if (headerBtn.querySelector('.pda-header-btn')) return;

    const floatBtn = document.createElement('button');
    floatBtn.type = 'button';
    floatBtn.className = `pda-header-btn ${state.isFloating ? 'active' : ''}`;
    floatBtn.title = state.isFloating ? 'Dock' : 'Float';
    floatBtn.innerHTML = `
      <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round">
        <rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect>
        <line x1="12" y1="18" x2="12.01" y2="18"></line>
      </svg>
    `;

    floatBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    floatBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();

      if (state.isFloating) {
        dockWindow(itemEl, chatBox, state);
      } else {
        const rect = itemEl.getBoundingClientRect();
        state.x = Math.round(rect.left);
        if (state.h == null) {
          state.h = parseInt(chatBox.style.height, 10) || chatBox.offsetHeight || vanillaChatHeight;
        }
        if (state.w == null) {
          state.w = parseInt(chatBox.style.width, 10) || chatBox.offsetWidth || vanillaChatWidth;
        }
        state.y = Math.round(rect.bottom - state.h);
        state.isFloating = true;

        applyFloatingState(itemEl, chatBox, state);
        floatBtn.classList.add('active');
        floatBtn.title = 'Dock';
        realignDockedSlots();

        savePersistedSessionStates();

        broadcast({
          type: 'FLOAT',
          chatId,
          state: { x: state.x, y: state.y, w: state.w, h: state.h, isCustomResized: state.isCustomResized }
        });
      }
    });

    const minimizeIcon = headerBtn.querySelector('[class*="minimizeIcon___"]');
    if (minimizeIcon) {
      headerBtn.insertBefore(floatBtn, minimizeIcon);
    } else {
      headerBtn.appendChild(floatBtn);
    }
  }

  let chatObserver = null;
  const CHAT_OBSERVER_OPTIONS = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'id', 'style']
  };

  function pauseChatObserver() {
    if (chatObserver) {
      chatObserver.disconnect();
    }
  }

  function resumeChatObserver() {
    const chatRoot = document.getElementById('chatRoot');
    if (chatObserver && chatRoot) {
      chatObserver.observe(chatRoot, CHAT_OBSERVER_OPTIONS);
    }
  }

  function beginPointerTracking({ onMove, onEnd, captureElement, pointerId, cursorClass, lazyCapture = false }) {
    if (cursorClass) document.body.classList.add(cursorClass);
    document.body.classList.add('pda-is-interacting');
    pauseChatObserver();

    let ended = false;

    function handleMove(e) {
      if (pointerId != null && e.pointerId !== pointerId) return;
      if (typeof onMove === 'function') onMove(e);
    }

    function handleEnd(e) {
      if (pointerId != null && e.pointerId !== pointerId) return;
      if (ended) return;
      ended = true;
      try { captureElement?.releasePointerCapture?.(e.pointerId); } catch (_) {}
      window.removeEventListener('pointermove', handleMove, { capture: true });
      window.removeEventListener('pointerup', handleEnd, { capture: true });
      window.removeEventListener('pointercancel', handleEnd, { capture: true });
      if (cursorClass) document.body.classList.remove(cursorClass);
      document.body.classList.remove('pda-is-interacting');
      if (typeof onEnd === 'function') onEnd(e);
      resumeChatObserver();
    }

    if (!lazyCapture) {
      try { captureElement?.setPointerCapture?.(pointerId); } catch (_) {}
    }
    window.addEventListener('pointermove', handleMove, { capture: true, passive: false });
    window.addEventListener('pointerup', handleEnd, { capture: true, passive: false });
    window.addEventListener('pointercancel', handleEnd, { capture: true, passive: false });
  }

  function insertTopLeftResizeHandle(chatBox, chatId, state, itemEl) {
    chatBox.classList.add('pda-chat-box');
    if (chatBox.querySelector('.pda-resize-handle-tl')) return;

    const handle = document.createElement('div');
    handle.className = 'pda-resize-handle-tl';
    handle.title = 'Resize';

    handle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();

      const startPointerX = e.clientX;
      const startPointerY = e.clientY;
      const rectBox = chatBox.getBoundingClientRect();
      const rectItem = itemEl.getBoundingClientRect();
      const startW = Math.round(rectBox.width);
      const startH = Math.round(rectBox.height);
      const startLeft = Math.round(rectItem.left);
      const startTop = Math.round(rectItem.top);
      const vpW = window.innerWidth;
      const vpH = window.innerHeight;

      const cachedDockedLayout = state.isFloating ? null : buildDockedSlotOrder();

      itemEl.classList.add('pda-no-transition');
      let rafId = null;
      let latestClientX = startPointerX;
      let latestClientY = startPointerY;

      beginPointerTracking({
        pointerId: e.pointerId,
        cursorClass: 'pda-cursor-resize',
        captureElement: handle,
        onMove: (moveEvent) => {
          latestClientX = moveEvent.clientX;
          latestClientY = moveEvent.clientY;
          if (rafId) return;
          rafId = requestAnimationFrame(() => {
            rafId = null;
            const deltaX = latestClientX - startPointerX;
            const deltaY = latestClientY - startPointerY;

            const newW = Math.max(MIN_WIDTH, Math.min(vpW - 20, Math.round(startW - deltaX)));
            const newH = Math.max(MIN_HEIGHT, Math.min(vpH - 40, Math.round(startH - deltaY)));

            if (state.isCustomResized && state.w === newW && state.h === newH) return;

            state.isCustomResized = true;
            state.w = newW;
            state.h = newH;

            chatBox.style.setProperty('width', `${newW}px`, 'important');
            chatBox.style.setProperty('height', `${newH}px`, 'important');

            if (state.isFloating) {
              const deltaW = newW - startW;
              const deltaH = newH - startH;
              const minVisibleWidth = Math.round(newW * (1 - FLOATING_TUCK_RATIO));
              const maxAllowedLeft = Math.max(0, vpW - minVisibleWidth);
              const newLeft = Math.max(0, Math.min(Math.round(startLeft - deltaW), maxAllowedLeft));
              const newTop = Math.max(0, Math.min(Math.round(startTop - deltaH), vpH - FLOATING_MIN_VISIBLE_BOTTOM));

              state.x = newLeft;
              state.y = newTop;
              itemEl.style.setProperty('left', `${newLeft}px`, 'important');
              itemEl.style.setProperty('top', `${newTop}px`, 'important');
              itemEl.style.setProperty('right', 'auto', 'important');
              itemEl.style.setProperty('bottom', 'auto', 'important');
              itemEl.style.setProperty('transform', 'none', 'important');
            } else if (cachedDockedLayout) {
              applyDockedSlotOrder(cachedDockedLayout.ordered, cachedDockedLayout.utilityOffset, true);
            }
          });
        },
        onEnd: () => {
          if (rafId) cancelAnimationFrame(rafId);
          itemEl.classList.remove('pda-no-transition');

          if (!state.isFloating) {
            realignDockedSlots(false);
          }

          window.dispatchEvent(new Event('resize'));
          savePersistedSessionStates();

          broadcast({
            type: 'MOVE_RESIZE',
            chatId,
            state: { x: state.x, y: state.y, w: state.w, h: state.h, isCustomResized: state.isCustomResized }
          });
        }
      });
    });

    chatBox.appendChild(handle);
  }

  function attachHeaderDragging(headerBtn, chatId, state, itemEl, chatBox) {
    headerBtn.addEventListener('pointerdown', (e) => {
      if (!state.isFloating) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.target.closest('.pda-header-btn, [class*="minimizeIcon___"], [class*="closeButton___"], [class*="closeIcon___"], [class*="optionsContainer___"], .pda-resize-handle-tl')) return;

      const isTitleOrAvatar = !!e.target.closest('[class*="actionButton___"]');
      if (!isTitleOrAvatar) {
        e.preventDefault();
        e.stopPropagation();
      }

      const rect = itemEl.getBoundingClientRect();
      const initialLeft = Math.round(rect.left);
      const initialTop = Math.round(rect.top);
      const dragStartX = e.clientX;
      const dragStartY = e.clientY;
      const pointerId = e.pointerId;
      const dockAnchorLeft = getDockAnchorLeft();

      let isNearDockZone = false;
      let hasDragged = false;

      beginPointerTracking({
        pointerId,
        cursorClass: 'pda-cursor-grab',
        captureElement: headerBtn,
        lazyCapture: true,
        onMove: (moveEvent) => {
          const dx = moveEvent.clientX - dragStartX;
          const dy = moveEvent.clientY - dragStartY;

          if (!hasDragged) {
            if (Math.hypot(dx, dy) < 5) return;
            hasDragged = true;
            try { headerBtn.setPointerCapture?.(pointerId); } catch (_) {}
            itemEl.classList.add('pda-no-transition');
            bringFloatingToFront(itemEl);
          }

          const nowNearDock = (moveEvent.clientY > window.innerHeight - 280) && (moveEvent.clientX >= dockAnchorLeft);
          if (nowNearDock !== isNearDockZone) {
            isNearDockZone = nowNearDock;
            setDockIndicatorVisible(isNearDockZone);
            itemEl.classList.toggle('pda-primed-to-dock', isNearDockZone);
          }

          const vpW = window.innerWidth;
          const vpH = window.innerHeight;
          const currentW = (state.isCustomResized && state.w) ? state.w : (state.w || vanillaChatWidth);
          const minVisibleWidth = Math.round(currentW * (1 - FLOATING_TUCK_RATIO));
          const maxAllowedX = Math.max(0, vpW - minVisibleWidth);

          let nextX = Math.max(0, Math.min(initialLeft + dx, maxAllowedX));
          let nextY = Math.max(0, Math.min(initialTop + dy, vpH - FLOATING_MIN_VISIBLE_BOTTOM));

          state.x = Math.round(nextX);
          state.y = Math.round(nextY);

          itemEl.style.setProperty('left', `${state.x}px`, 'important');
          itemEl.style.setProperty('top', `${state.y}px`, 'important');
          itemEl.style.setProperty('right', 'auto', 'important');
          itemEl.style.setProperty('bottom', 'auto', 'important');
          itemEl.style.setProperty('transform', 'none', 'important');
        },
        onEnd: () => {
          setDockIndicatorVisible(false);
          itemEl.classList.remove('pda-no-transition', 'pda-primed-to-dock');

          if (hasDragged) {
            const preventClick = (ev) => {
              ev.stopPropagation();
              ev.preventDefault();
              ev.stopImmediatePropagation?.();
            };
            window.addEventListener('click', preventClick, { capture: true, once: true });
            setTimeout(() => {
              window.removeEventListener('click', preventClick, { capture: true });
            }, 150);

            if (isNearDockZone) {
              dockWindow(itemEl, chatBox, state);
            } else {
              savePersistedSessionStates();
              broadcast({
                type: 'MOVE_RESIZE',
                chatId,
                state: { x: state.x, y: state.y, w: state.w, h: state.h }
              });
            }
          }
        }
      });
    }, { capture: true });

    headerBtn.addEventListener('click', (e) => {
      if (!state.isFloating) return;
      if (e.target.closest('.pda-header-btn, [class*="minimizeIcon___"], [class*="closeButton___"], [class*="closeIcon___"], [class*="actionButton___"], [class*="optionsContainer___"]')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    }, { capture: true });

    headerBtn.addEventListener('mousedown', (e) => {
      if (!state.isFloating) return;
      if (e.target.closest('.pda-header-btn, [class*="minimizeIcon___"], [class*="closeButton___"], [class*="closeIcon___"], [class*="actionButton___"], [class*="optionsContainer___"], .pda-resize-handle-tl')) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }, { capture: true });
  }

  function scrollChatToBottom(chatBox) {
    if (!chatBox) return;
    const scroller = chatBox.querySelector('[class*="scrollWrapper___"]');
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }

  function getTextareaContentHeight(ta) {
    let probe = document.getElementById('pda-textarea-probe');
    if (!probe) {
      probe = document.createElement('div');
      probe.id = 'pda-textarea-probe';
      probe.style.cssText = 'position: fixed; top: -9999px; left: -9999px; visibility: hidden; pointer-events: none; white-space: pre-wrap; word-break: break-word; box-sizing: border-box;';
      document.body.appendChild(probe);
    }
    const cs = window.getComputedStyle(ta);
    probe.style.width = `${ta.clientWidth || 250}px`;
    probe.style.font = cs.font;
    probe.style.fontSize = cs.fontSize;
    probe.style.fontFamily = cs.fontFamily;
    probe.style.lineHeight = cs.lineHeight;
    probe.style.padding = cs.padding;
    probe.textContent = (ta.value || '') + '\u200B';
    return probe.offsetHeight;
  }

  function autoResizeTextarea(ta) {
    if (!ta) return;
    const itemEl = ta.closest('[class*="item___Db3l9"], [class*="item___"]');
    const chatBox = getInnerChatBox(itemEl) || ta.closest('[class*="root___Ex8tg"]');
    const manualH = parseInt(ta.dataset.pdaManualHeight, 10) || 0;

    if (!ta.value || !ta.value.trim()) {
      const targetEmptyH = Math.max(TEXTAREA_MIN_HEIGHT, manualH);
      if (ta.style.height !== `${targetEmptyH}px`) {
        ta.style.setProperty('height', `${targetEmptyH}px`, 'important');
        scrollChatToBottom(chatBox);
      }
      return;
    }

    const measuredH = getTextareaContentHeight(ta);
    const autoH = Math.min(TEXTAREA_AUTOGROW_MAX_HEIGHT, Math.max(TEXTAREA_MIN_HEIGHT, measuredH));
    const finalH = Math.min(TEXTAREA_MAX_HEIGHT, Math.max(TEXTAREA_MIN_HEIGHT, manualH, autoH));

    if (ta.style.height !== `${finalH}px`) {
      ta.style.setProperty('height', `${finalH}px`, 'important');
      scrollChatToBottom(chatBox);
    }
  }

  function attachTextareaDragHandle(chatBox) {
    if (!chatBox) return;
    const initialTextarea = chatBox.querySelector('textarea');
    if (!initialTextarea) return;

    const initManualH = parseInt(initialTextarea.dataset.pdaManualHeight, 10) || TEXTAREA_MIN_HEIGHT;
    if (!initialTextarea.style.height || parseInt(initialTextarea.style.height, 10) < TEXTAREA_MIN_HEIGHT) {
      initialTextarea.style.setProperty('height', `${initManualH}px`, 'important');
    }

    const inputContainer = initialTextarea.closest('[class*="root___aBCjE"]') || initialTextarea.parentElement;
    if (!inputContainer || !inputContainer.parentElement) return;

    const existingHandle = chatBox.querySelector('.pda-input-drag-handle');
    if (existingHandle) {
      if (existingHandle.nextElementSibling !== inputContainer) {
        inputContainer.parentElement.insertBefore(existingHandle, inputContainer);
      }
      return;
    }

    const dragHandle = document.createElement('div');
    dragHandle.className = 'pda-input-drag-handle';
    dragHandle.title = 'Resize Input (Double-click to reset)';

    dragHandle.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const liveTa = chatBox.querySelector('textarea');
      if (!liveTa) return;
      delete liveTa.dataset.pdaManualHeight;
      liveTa.style.setProperty('height', `${TEXTAREA_MIN_HEIGHT}px`, 'important');
      scrollChatToBottom(chatBox);
    });

    dragHandle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();

      const liveTa = chatBox.querySelector('textarea');
      if (!liveTa) return;

      const startPointerY = e.clientY;
      const startH = liveTa.offsetHeight || TEXTAREA_MIN_HEIGHT;
      const scroller = chatBox.querySelector('[class*="scrollWrapper___"]');
      let prevH = startH;
      let latestClientY = startPointerY;
      let rafId = null;

      beginPointerTracking({
        pointerId: e.pointerId,
        cursorClass: 'pda-cursor-resize',
        captureElement: dragHandle,
        onMove: (moveEvent) => {
          latestClientY = moveEvent.clientY;
          if (rafId) return;
          rafId = requestAnimationFrame(() => {
            rafId = null;
            const currentTa = chatBox.querySelector('textarea') || liveTa;
            const deltaY = startPointerY - latestClientY;
            const newH = Math.max(TEXTAREA_MIN_HEIGHT, Math.min(TEXTAREA_MAX_HEIGHT, Math.round(startH + deltaY)));
            if (newH !== prevH) {
              const stepDelta = newH - prevH;
              prevH = newH;
              currentTa.dataset.pdaManualHeight = `${newH}`;
              currentTa.style.setProperty('height', `${newH}px`, 'important');
              if (scroller && stepDelta > 0) {
                scroller.scrollTop += stepDelta;
              }
            }
          });
        },
        onEnd: () => {
          if (rafId) cancelAnimationFrame(rafId);
          scrollChatToBottom(chatBox);
        }
      });
    });

    inputContainer.parentElement.insertBefore(dragHandle, inputContainer);
  }

  function setNativeTextareaValue(ta, value) {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(ta, value);
    else ta.value = value;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function attachTranslateButton(chatBox) {
    if (!chatBox) return;
    const ta = chatBox.querySelector('textarea');
    if (!ta || ta.dataset.ttTranslateBound === '1') return;
    const host = ta.parentElement;
    if (!host) return;

    if (window.getComputedStyle(host).position === 'static') {
      host.style.setProperty('position', 'relative', 'important');
    }
    host.classList.add('tt-input-translate-host');

    const hostRect = host.getBoundingClientRect();
    const taRect = ta.getBoundingClientRect();
    const btnLeft = Math.max(0, Math.round(taRect.right - hostRect.left - 28));
    const btnTop = Math.max(0, Math.round(taRect.top - hostRect.top + 5));

    const langName = () => {
      const lang = languages.find(l => l.code === targetLang);
      return lang ? lang.name : targetLang;
    };

    const btn = markOwn(document.createElement('button'));
    btn.type = 'button';
    btn.className = 'tt-input-translate-btn';
    btn.textContent = '\u8bd1';
    btn.dataset.state = 'idle';
    btn.dataset.ttTranslateBtn = '1';
    btn.title = `Translate input to ${langName()} (configured target language)`;
    btn.style.left = `${btnLeft}px`;
    btn.style.top = `${btnTop}px`;
    btn.style.right = 'auto';

    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.dataset.state === 'loading') return;

      const before = ta.value;
      if (!before.trim()) {
        ta.focus();
        return;
      }

      const resetIdle = () => {
        btn.dataset.state = 'idle';
        btn.textContent = '\u8bd1';
        btn.title = `Translate input to ${langName()}`;
      };

      btn.dataset.state = 'loading';
      btn.textContent = '\u23f3';
      btn.title = 'Translating...';
      try {
        const result = await translateText(before, 'auto', targetLang);
        if (ta.value !== before) {
          btn.dataset.state = 'error';
          btn.textContent = '!';
          btn.title = '输入内容已变化，译文未写回，请重新点翻译';
          setTimeout(() => {
            if (btn.dataset.state === 'error') resetIdle();
          }, 1800);
          return;
        }
        setNativeTextareaValue(ta, result.text);
        autoResizeTextarea(ta);
        ta.focus();
        try { ta.setSelectionRange(result.text.length, result.text.length); } catch (_) {}
        btn.dataset.state = 'idle';
        btn.textContent = '\u8bd1';
        btn.title = `Translated by ${result.provider}${result.cached ? ' (cached)' : ''} to ${langName()}`;
      } catch (err) {
        const reason = (err && err.message) || String(err);
        btn.dataset.state = 'error';
        btn.textContent = '!';
        btn.title = '翻译失败：' + reason + '（原文已保留，点击按钮重试）';
        setTimeout(() => {
          if (btn.dataset.state === 'error') resetIdle();
        }, 4000);
      }
    });

    ta.addEventListener('input', () => {
      if (btn.dataset.state !== 'error') return;
      btn.dataset.state = 'idle';
      btn.textContent = '\u8bd1';
      btn.title = `Translate input to ${langName()}`;
    });

    ta.dataset.ttTranslateBound = '1';
    host.appendChild(btn);
  }

  function scanAndAttach() {
    isScanningScheduled = false;

    if (document.body.classList.contains('pda-is-interacting')) return;

    const chatRoot = document.getElementById('chatRoot');
    if (!chatRoot) return;

    updateVanillaDimensions();

    const items = chatRoot.querySelectorAll('[class*="item___Db3l9"], [class*="item___"]');
    for (let i = 0; i < items.length; i++) {
      attachPdaController(items[i]);
      const box = getInnerChatBox(items[i]);
      if (box && !isUtilityPanel(items[i])) {
        attachTextareaDragHandle(box);
        attachTranslateButton(box);
      }
    }

    const filters = chatRoot.querySelectorAll('.tt-chat-filter, .tt-chat-filter input');
    for (let i = 0; i < filters.length; i++) {
      if (filters[i].getAttribute('data-prevent-flyout-swipe') !== 'true') {
        filters[i].setAttribute('data-prevent-flyout-swipe', 'true');
      }
    }

    realignDockedSlots();
  }

  function scheduleScan() {
    if (isScanningScheduled || document.body.classList.contains('pda-is-interacting')) return;
    isScanningScheduled = true;
    requestAnimationFrame(scanAndAttach);
  }

  function onMutation(mutations) {
    if (document.body.classList.contains('pda-is-interacting')) return;
    let hasStructuralChange = false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      const el = m.target instanceof Element ? m.target : m.target?.parentElement;
      if (!el) continue;
      if (
        el.tagName === 'TEXTAREA' ||
        el.closest?.('[class*="scrollWrapper___"], [class*="virtualItem___"], .pda-resize-handle-tl, .pda-input-drag-handle, .pda-header-btn, .torn-translated-text, [data-torn-own]')
      ) {
        continue;
      }
      hasStructuralChange = true;
      break;
    }
    if (hasStructuralChange) scheduleScan();
  }

  function onRootReady() {
    const chatRoot = document.getElementById('chatRoot');
    if (chatRoot) scheduleScan();
  }

  function init() {
    injectStyles();

    window.addEventListener('input', (e) => {
      if (e.target && e.target.closest && e.target.closest('#chatRoot')) {
        if (e.target.matches('input[type="range"]')) {
          updateVanillaDimensions();
          realignDockedSlots(false);
        } else if (e.target.matches('textarea')) {
          autoResizeTextarea(e.target);
        }
      }
    }, { capture: true, passive: true });

    window.addEventListener('keydown', (e) => {
      if (e.target && e.target.matches && e.target.matches('#chatRoot textarea') && e.key === 'Enter' && !e.shiftKey) {
        setTimeout(() => autoResizeTextarea(e.target), 30);
      }
    }, { capture: true, passive: true });

    window.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('#chatRoot [class*="root___aBCjE"] button')) {
        const btn = e.target.closest('button');
        const ta = btn?.closest('[class*="root___aBCjE"]')?.querySelector('textarea') || btn?.parentElement?.querySelector('textarea');
        if (ta) setTimeout(() => autoResizeTextarea(ta), 30);
      }
    }, { capture: true, passive: true });

    window.addEventListener('pointerup', (e) => {
      if (e.target && e.target.closest && e.target.closest('#chatRoot')) {
        requestAnimationFrame(() => realignDockedSlots(false));
      }
    }, { capture: false, passive: true });

    let lastVpWidth = window.innerWidth;
    let lastVpHeight = window.innerHeight;

    window.addEventListener('resize', () => {
      const vpW = window.innerWidth;
      const vpH = window.innerHeight;

      const widthChanged = Math.abs(vpW - lastVpWidth) > 2;
      const heightDelta = Math.abs(vpH - lastVpHeight);

      const activeEl = document.activeElement;
      const isInputFocused = activeEl && (
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'INPUT' ||
        activeEl.isContentEditable
      );
      if (!widthChanged && isInputFocused) {
        return;
      }

      if (!widthChanged && heightDelta <= 120) {
        return;
      }

      lastVpWidth = vpW;
      lastVpHeight = vpH;

      let hasClamped = false;
      for (const [cid, state] of activeChatStates.entries()) {
        if (state.isFloating) {
          const itemEl = findChatElement(cid);
          if (itemEl) {
            const currentW = (state.isCustomResized && state.w) ? state.w : (state.w || vanillaChatWidth);
            const minVisibleWidth = Math.round(currentW * (1 - FLOATING_TUCK_RATIO));
            const maxAllowedX = Math.max(0, vpW - minVisibleWidth);
            const clampedX = Math.max(0, Math.min(state.x, maxAllowedX));
            const clampedY = Math.max(0, Math.min(state.y, vpH - FLOATING_MIN_VISIBLE_BOTTOM));
            if (clampedX !== state.x || clampedY !== state.y) {
              state.x = clampedX;
              state.y = clampedY;
              hasClamped = true;
            }
            itemEl.style.setProperty('left', `${state.x}px`, 'important');
            itemEl.style.setProperty('top', `${state.y}px`, 'important');
          }
        }
      }
      if (hasClamped) {
        savePersistedSessionStates();
      }
      realignDockedSlots(false);
    }, { capture: false, passive: true });

    if (syncChannel) {
      window.addEventListener('pagehide', () => {
        try { syncChannel.close(); } catch (_) {}
      }, { capture: false, passive: true });
    }
  }

      return {
        init,
        onMutation,
        onRootReady,
        get isScanningScheduled() { return isScanningScheduled; }
      };
    }

    function init() {
        normalizeProvider();
        injectLanguageSelector();
        layoutModule = createChatLayout();
        layoutModule.init();
        observeChatRoot();
        setInterval(observeChatRoot, 3000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
