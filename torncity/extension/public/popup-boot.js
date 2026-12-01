// popup 启动前的最小环境层（必须在任何 CSS/JS 之前同步执行）
//
// 两件事：
// 1) action popup 尺寸钳制 —— MV3 扩展页默认 CSP 是 script-src 'self'，**内联脚本一律被拦截**
//    （实测 Edge/Chrome 控制台报 "Executing inline script violates ... script-src 'self'"）。
//    popup 窗口尺寸取自文档「首次布局那一刻」，脚本没跑只有 0×0 → 点图标弹出一个纯白窗口。
//    外部脚本同样在 <head> 里同步执行（阻塞解析），首帧前就生效，且不受 CSP 限制。
// 2) 启动失败自诊断 —— 应用模块（Vite 产物 / dev server）没加载成功时，页面停在「正在加载工作台…」
//    会让人以为卡死。这里把真实原因（脚本 404 / CSP 拦截 / dev server 未运行 / 挂载超时）写到占位上，
//    用户截图即可定位，不用开控制台。
//
// 判定规则不用 chrome.extension.getViews（MV3 里对 popup 不一定返回自身，且依赖弃用 API）：
// 全屏页一律带 ?mode=full（App.vue 的「全屏」按钮与内容脚本的看板入口都这样开），
// 因此「没有 mode=full」= 弹窗（预览页同样适用）。数值与 style/index.css 的 html.is-popup 契约一致，
// 改动 780×600 时两处需同步；App.vue 的运行时判定保留作兜底（幂等）。
(function () {
  try {
    if (new URLSearchParams(location.search).get('mode') !== 'full') {
      document.documentElement.classList.add('is-popup');
      document.documentElement.style.cssText =
        'width:780px;height:600px;min-width:780px;min-height:600px;max-width:780px;max-height:600px;overflow:hidden;';
    }
  } catch (e) { /* 极老环境无 URLSearchParams：交给 App.vue 兜底 */ }

  var failures = [];

  function boot() {
    return document.getElementById('boot');
  }

  function show(text) {
    var el = boot();
    if (!el) return;
    el.innerHTML = '';
    el.style.cssText += ';flex-direction:column;gap:10px;text-align:center;padding:0 24px';
    var t = document.createElement('div');
    t.textContent = text;
    t.style.cssText = 'color:#d9534f;font-weight:600';
    var d = document.createElement('div');
    d.style.cssText = 'font-size:12px;color:#8a8f98;max-width:620px;white-space:pre-wrap;word-break:break-all';
    d.textContent = failures.join('\n');
    var hint = document.createElement('div');
    hint.style.cssText = 'font-size:12px;color:#8a8f98;max-width:620px';
    hint.textContent = '若提示脚本 404 / 连接失败：dev 模式下先启动 npm run dev 再重开弹窗；'
      + '改了源码后到 chrome://extensions 点扩展卡片上的「重新加载 ⟳」。';
    el.appendChild(t); el.appendChild(d); el.appendChild(hint);
  }

  window.addEventListener('error', function (ev) {
    // 资源加载失败（<script> 404）在捕获阶段才拿得到 target
    var t = ev.target;
    if (t && t.tagName === 'SCRIPT') {
      failures.push('脚本加载失败：' + (t.src || '(inline)'));
    } else if (ev.message) {
      failures.push('运行时错误：' + ev.message + (ev.filename ? ' @ ' + ev.filename + ':' + ev.lineno : ''));
    }
    show('工作台启动失败');
  }, true);

  window.addEventListener('unhandledrejection', function (ev) {
    var r = ev.reason;
    failures.push('未处理的 Promise 拒绝：' + ((r && (r.message || r)) || String(r)));
    show('工作台启动失败');
  });

  // 挂载超时：模块压根没跑（dev server 未启动 / 构建产物与 HTML 不匹配）
  setTimeout(function () {
    if (!boot()) return;                       // 已挂载成功（Vue 换掉了 #app 内容）
    failures.push('6 秒内未见应用挂载，当前脚本：' +
      Array.prototype.map.call(document.querySelectorAll('script[src]'), function (s) { return s.getAttribute('src'); }).join('、'));
    show('工作台启动超时');
  }, 6000);
})();
