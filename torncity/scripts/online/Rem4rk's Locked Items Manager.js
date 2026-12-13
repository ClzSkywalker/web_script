// ==UserScript==
// @name         Rem4rk's Locked Items Manager
// @namespace    https://www.torn.com/
// @version      3.5.6
// @description  Hides Select All, prevents page jumping, and nukes market padlocks. Optimized for PDA stability.
// @author       rem4rk
// @match        https://www.torn.com/item.php*
// @match        https://www.torn.com/bazaar.php*
// @match        https://www.torn.com/trade.php*
// @match        https://www.torn.com/page.php?sid=ItemMarket*
// @match        https://www.torn.com/factions.php*
// @match        https://www.torn.com/shops.php*
// @match        https://www.torn.com/bigalgunshop.php*
// @run-at       document-idle
// @grant        none
// @downloadURL https://update.greasyfork.org/scripts/563066/Rem4rk%27s%20Locked%20Items%20Manager.user.js
// @updateURL https://update.greasyfork.org/scripts/563066/Rem4rk%27s%20Locked%20Items%20Manager.meta.js
// ==/UserScript==
 
(function () {
    'use strict';
 
    const STORAGE_KEY = 'torn_locked_items';
    const NAME_LOCK_KEY = 'torn_locked_names';
    const SETTINGS_KEY = 'torn_locked_settings';
 
    const getLocked = () => JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    const setLocked = (v) => localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
    const getNameLocks = () => JSON.parse(localStorage.getItem(NAME_LOCK_KEY) || '{}');
    const setNameLocks = (v) => localStorage.setItem(NAME_LOCK_KEY, JSON.stringify(v));
 
    const getSettings = () => {
        const defaults = { padlockTransparent: true, showActionToasts: true, showInfoToasts: true, showUnlockButton: true };
        try { return Object.assign(defaults, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch(e) { return defaults; }
    };
 
    /* ================= STYLES ================= */
    const style = document.createElement('style');
    style.textContent = `
        .torn-force-hide { display:none!important; }
        .torn-padlock { cursor: pointer; margin-right: 8px; font-size: 16px; transition: opacity 0.2s; z-index: 99; position: relative; }
        .setting-trans-on .torn-padlock:not(.is-locked) { opacity: 0.3; }
        .setting-trans-on .torn-padlock.is-locked { opacity: 1; }
        [class*="ItemMarket"] [class*="lock-icon"], [class*="ItemMarket"] .lock-icon, [class*="ItemMarket"] [aria-label*="locked"], [class*="ItemMarket"] .selectAllCheckbox___FjkHt, [class*="ItemMarket"] [class*="selectAllCheckbox"] { display: none !important; opacity: 0 !important; pointer-events: none !important; }
        .item-locked-actions li.send, .item-locked-actions li.sell, .item-locked-actions li.donate, .item-locked-actions li.dump, .item-locked-actions li.return { opacity: 0.1 !important; pointer-events: none !important; filter: grayscale(1) brightness(0.5) !important; }
        #torn-lock-gear { position: fixed; top: 15px; left: 15px; width: 34px; height: 34px; background: #1a1a1a; color: #fff; border-radius: 4px; cursor: pointer; z-index: 1000001; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 10px rgba(0,0,0,0.5); border: 1px solid #cf4444; }
        #torn-lock-modal { display: none; position: fixed; top: 60px; left: 15px; width: 220px; background: #1a1a1a; color: #fff; border: 1px solid #333; z-index: 1000002; padding: 12px; border-radius: 4px; font-family: sans-serif; }
        #torn-unlock-all-btn { position: fixed; left: 20px; top: 50%; background: #222; color: #fff; padding: 12px 16px; border-radius: 4px; border: 1px solid #cf4444; z-index: 99999; cursor: pointer; font-weight: bold; font-size: 11px; transition: all 0.2s; box-shadow: 0 0 10px rgba(0,0,0,0.5); display: none; }
        #torn-toast-container { position: fixed; top: 20px; right: 20px; z-index: 999999; display: flex; flex-direction: column; gap: 10px; }
        .torn-toast { padding: 12px 20px; background: #1a1a1a; color: #fff; border-right: 5px solid #cf4444; transform: translateX(150%); transition: transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275); font-size: 12px; min-width: 180px; }
        .torn-toast.show { transform: translateX(0); }
    `;
    document.head.appendChild(style);
 
    /* ================= HELPERS ================= */
    let topScrollActive = false;
    let lastHiddenCount = -1;
    let isProcessing = false;
 
    function startTopScroll() {
        topScrollActive = true;
        const scrollInterval = setInterval(() => { if (topScrollActive) window.scrollTo(0, 0); }, 50);
        setTimeout(() => { topScrollActive = false; clearInterval(scrollInterval); }, 3000);
    }
 
    function showToast(msg, type = 'info') {
        const s = getSettings();
        if ((type === 'reminder' || type === 'info') && !s.showInfoToasts) return;
        if ((type === 'action' || type === 'error') && !s.showActionToasts) return;
        let container = document.getElementById('torn-toast-container') || (function() {
            const c = document.createElement('div'); c.id = 'torn-toast-container';
            document.body.appendChild(c); return c;
        })();
        const toast = document.createElement('div');
        toast.className = 'torn-toast';
        toast.style.borderRightColor = (type === 'error' || type === 'reminder') ? '#cf4444' : '#6f9e00';
        toast.innerHTML = msg;
        container.appendChild(toast);
        setTimeout(() => toast.classList.add('show'), 10);
        setTimeout(() => { toast.classList.remove('show'); setTimeout(() => toast.remove(), 400); }, 4500);
    }
 
    function getItemData(el) {
        const img = el.querySelector('img[alt]');
        const nameEl = el.querySelector('.name-wrap, .name, [class*="name"]');
        let name = "Unknown Item";
        if (img) { name = img.getAttribute('alt'); }
        else if (nameEl) { name = nameEl.textContent.trim().split('\n')[0]; }
        const armory = el.getAttribute('data-armoryid') || el.getAttribute('data-armory');
        const base = el.getAttribute('data-id') || el.getAttribute('data-item');
        return { id: armory || base, name: name };
    }
 
    /* ================= CORE LOGIC ================= */
    function masterRun() {
        if (isProcessing) return;
        isProcessing = true;
 
        const url = location.href;
        const hash = location.hash;
        const isInventory = url.includes('item.php');
        const isMarket = url.includes('ItemMarket');
        const isMarketAdd = isMarket && url.includes('addListing');
 
        if (isMarket) {
            document.querySelectorAll('[class*="lock-icon"], .lock-icon, [class*="selectAllCheckbox"]').forEach(n => n.remove());
        }
 
        const isTrade = url.includes('trade.php');
        const isBazaar = url.includes('bazaar.php');
        const isShops = (url.includes('shops.php') || url.includes('bigalgunshop.php'));
        const isFactionArmouryTab = url.includes('factions.php') && (hash.includes('tab=armoury') || url.includes('type=1'));
        const isFactionDonate = isFactionArmouryTab && hash.includes('sub=donate');
        const isFactionManage = isFactionArmouryTab && (hash.includes('faction-armoury') || !hash.includes('sub='));
        const shouldHide = isTrade || isMarketAdd || isBazaar || isShops || isFactionDonate || isFactionManage;
 
        const lockedIDs = getLocked();
        const lockedNames = getNameLocks();
        const settings = getSettings();
        let currentHiddenCount = 0;
 
        if (isInventory) {
            document.body.classList.toggle('setting-trans-on', settings.padlockTransparent);
            document.querySelectorAll('li[data-id], li[data-item]').forEach(li => {
                const data = getItemData(li);
                if (!data.id || li.getAttribute('data-group') === 'parent') return;
                li.classList.toggle('item-locked-actions', !!lockedIDs[data.id]);
                let lock = li.querySelector('.torn-padlock');
                if (!lock) {
                    lock = document.createElement('span');
                    lock.className = 'torn-padlock';
                    // Unified Event for PDA/Desktop
                    lock.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const cID = getLocked(), cName = getNameLocks();
                        if (cID[data.id]) {
                            delete cID[data.id]; delete cName[data.name];
                            showToast(`Unlocked ${data.name}`, 'action');
                        } else {
                            cID[data.id] = true; cName[data.name] = true;
                            showToast(`Locked ${data.name}`, 'error');
                        }
                        setLocked(cID); setNameLocks(cName);
                        isProcessing = false; // Manually unlock for this refresh
                        masterRun();
                    });
                    li.querySelector('.name-wrap, .name')?.prepend(lock);
                }
                lock.textContent = lockedIDs[data.id] ? '🔒' : '🔓';
                lock.classList.toggle('is-locked', !!lockedIDs[data.id]);
            });
        }
 
        document.querySelectorAll('li, div[class*="itemRow"], .virtualListing___jl0JE, ul.items-cont li').forEach(el => {
            if (isShops && !el.closest('.sell-items-list')) return;
            if (!shouldHide) { el.classList.remove('torn-force-hide'); return; }
            const data = getItemData(el);
            if (lockedIDs[data.id] || lockedNames[data.name]) {
                el.classList.add('torn-force-hide');
                currentHiddenCount++;
            } else {
                el.classList.remove('torn-force-hide');
            }
        });
 
        if (currentHiddenCount > 0 && currentHiddenCount !== lastHiddenCount && !isInventory) {
            showToast(`<b>Hidden ${currentHiddenCount} Items</b>`, 'reminder');
            lastHiddenCount = currentHiddenCount;
        }
 
        const uBtn = document.getElementById('torn-unlock-all-btn');
        if (uBtn) {
            uBtn.textContent = `Unlock All (${Object.keys(lockedIDs).length})`;
            uBtn.style.display = (settings.showUnlockButton && isInventory) ? 'block' : 'none';
        }
 
        isProcessing = false;
    }
 
    /* ================= SETUP ================= */
    function initUI() {
        if (!document.getElementById('torn-lock-gear')) {
            const gear = document.createElement('div'); gear.id = 'torn-lock-gear'; gear.innerHTML = '⚙';
            gear.onclick = () => { const m = document.getElementById('torn-lock-modal'); m.style.display = (m.style.display === 'block') ? 'none' : 'block'; };
            document.body.appendChild(gear);
 
            const modal = document.createElement('div'); modal.id = 'torn-lock-modal'; document.body.appendChild(modal);
            const updateModal = () => {
                const s = getSettings();
                modal.innerHTML = `<div style="font-weight:bold;margin-bottom:10px;color:#cf4444;border-bottom:1px solid #333;font-size:12px;">SETTINGS</div>
                    <div style="display:flex;justify-content:space-between;margin-bottom:8px;font-size:11px;"><span>TRANSPARENT</span><input type="checkbox" id="c-trans" ${s.padlockTransparent ? 'checked' : ''}></div>
                    <div style="display:flex;justify-content:space-between;margin-bottom:8px;font-size:11px;"><span>ACTION TOASTS</span><input type="checkbox" id="c-toast" ${s.showActionToasts ? 'checked' : ''}></div>
                    <div style="display:flex;justify-content:space-between;margin-bottom:8px;font-size:11px;"><span>INFO TOASTS</span><input type="checkbox" id="c-info" ${s.showInfoToasts ? 'checked' : ''}></div>
                    <div style="display:flex;justify-content:space-between;margin-bottom:12px;font-size:11px;"><span>UNLOCK ALL BTN</span><input type="checkbox" id="c-btn" ${s.showUnlockButton ? 'checked' : ''}></div>
                    <button id="torn-force-refresh" style="width:100%;font-size:10px;cursor:pointer;background:#333;color:#fff;border:1px solid #444;padding:4px;">FORCE REFRESH</button>`;
 
                modal.querySelector('#torn-force-refresh').onclick = () => { startTopScroll(); masterRun(); };
                modal.querySelectorAll('input').forEach(i => i.onchange = () => {
                    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
                        padlockTransparent: document.getElementById('c-trans').checked,
                        showActionToasts: document.getElementById('c-toast').checked,
                        showInfoToasts: document.getElementById('c-info').checked,
                        showUnlockButton: document.getElementById('c-btn').checked
                    }));
                    masterRun();
                });
            };
            updateModal();
        }
 
        if (!document.getElementById('torn-unlock-all-btn')) {
            const btn = document.createElement('button'); btn.id = 'torn-unlock-all-btn';
            btn.onclick = () => { if (confirm('Unlock everything?')) { setLocked({}); setNameLocks({}); masterRun(); } };
            document.body.appendChild(btn);
        }
    }
 
    // Delayed Start for PDA Stability
    setTimeout(() => {
        initUI();
        masterRun();
 
        // Efficient Observer with Debounce
        let debounceTimer;
        const observer = new MutationObserver(() => {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(masterRun, 250);
        });
        observer.observe(document.body, { childList: true, subtree: true });
 
        if (location.href.includes('ItemMarket') && location.href.includes('addListing')) {
            startTopScroll();
        }
    }, 500);
 
})();