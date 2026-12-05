// 安装提示条 · 纯逻辑断言（lib/ui/pwaInstall.ts + scripts/pwa-model.ts 的捕获脚本；依据见 docs/common/PWA-技术文档.md §4.6）
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  CERT_CHANNEL_PORT, INSTALLED_EVENT, INSTALLABLE_EVENT, PWA_INSTALL_WAIT_MS,
  classifyPwaInstall, pwaInstallHint, readAppInstalled, readInstallPrompt,
  type PwaInstallEnv,
} from '../lib/ui/pwaInstall';
import {
  INSTALLED_EVENT as SCRIPT_INSTALLED_EVENT, INSTALLED_FLAG as SCRIPT_INSTALLED_FLAG, INSTALL_CAPTURE_SCRIPT,
  INSTALLABLE_EVENT as SCRIPT_INSTALLABLE_EVENT, INSTALL_PROMPT_GLOBAL as SCRIPT_PROMPT_GLOBAL, REGISTER_SCRIPT,
} from '../scripts/pwa-model';

const env = (overrides: Partial<PwaInstallEnv> = {}): PwaInstallEnv => ({ standalone: false, appInstalled: false, promptCaptured: false, elapsedMs: 0, ...overrides });

/** 在假的 window 上跑捕获脚本：记下它注册的监听与派发的事件，返回一个可以手动触发事件的句柄 */
function runCaptureScript() {
  const listeners = new Map<string, EventListener[]>();
  const dispatched: string[] = [];
  const win: Record<string, unknown> = {
    addEventListener(type: string, fn: EventListener) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    dispatchEvent(ev: { type: string }) { dispatched.push(ev.type); return true; },
  };
  class CustomEvent { constructor(readonly type: string) {} }
  runInNewContext(INSTALL_CAPTURE_SCRIPT, { window: win, CustomEvent });
  const fire = (type: string, event?: unknown) => { for (const fn of listeners.get(type) ?? []) fn(event as Event); };
  return { win, listeners, dispatched, fire };
}
const fakePromptEvent = () => ({ prompt: () => Promise.resolve(), userChoice: Promise.resolve({ outcome: 'dismissed' }) });

describe('安装状态判定', () => {
  it('已以独立窗口运行、或刚装完 → installed（优先级最高：这时不该再提示）', () => {
    expect(classifyPwaInstall(env({ standalone: true, promptCaptured: true, elapsedMs: 60_000 }))).toBe('installed');
    expect(classifyPwaInstall(env({ appInstalled: true, elapsedMs: 60_000 }))).toBe('installed');
  });

  it('捕获到安装提示事件 → ready；没捕获到时先等，超过等待期才判为装不了', () => {
    expect(classifyPwaInstall(env({ promptCaptured: true, elapsedMs: 100 }))).toBe('ready');
    expect(classifyPwaInstall(env({ elapsedMs: 0 }))).toBe('pending');
    expect(classifyPwaInstall(env({ elapsedMs: PWA_INSTALL_WAIT_MS - 1 }))).toBe('pending');
    expect(classifyPwaInstall(env({ elapsedMs: PWA_INSTALL_WAIT_MS }))).toBe('blocked');
  });
});

describe('提示条文案', () => {
  it('能装：一键安装的说明', () => {
    const hint = pwaInstallHint('ready', { secureContext: true, hostname: '192.168.0.60' });
    expect(hint.title).toContain('装到桌面');
    expect(hint.body).toContain('离线');
  });

  it('明文 http（非安全上下文）：直说装不了，指向 https 地址', () => {
    const hint = pwaInstallHint('blocked', { secureContext: false, hostname: '192.168.0.60' });
    expect(hint.title).toContain('无法安装');
    expect(hint.body).toContain('https');
    expect(hint.body).not.toContain('根证书');
  });

  it('localhost：证书不参与安装判定，只提示装过了 / 内置浏览器', () => {
    for (const hostname of ['localhost', '127.0.0.1', '[::1]']) {
      const hint = pwaInstallHint('blocked', { secureContext: true, hostname });
      expect(hint.body, hostname).not.toContain('根证书');
      expect(hint.body, hostname).toContain('桌面图标');
    }
  });

  it('局域网地址：第一条就是根证书没被信任，并给出证书下载通道的默认地址', () => {
    const hint = pwaInstallHint('blocked', { secureContext: true, hostname: '192.168.0.60' });
    expect(hint.title).toContain('没有提供');
    expect(hint.body).toContain('根证书没有被这台设备信任');
    expect(hint.body).toContain(`192.168.0.60:${CERT_CHANNEL_PORT}`);
    expect(hint.body).not.toMatch(/https?:\/\//);                                    // 提示文案不是请求面：不写带协议头的地址
    expect(hint.body.indexOf('根证书')).toBeLessThan(hint.body.indexOf('桌面图标'));   // 排查顺序：最可能的原因排最前
  });
});

describe('window 上的安装事件', () => {
  it('readInstallPrompt：有可用的 prompt() 才算；其它值（没有 / 已清空 / 乱写的）都是 null', () => {
    const event = fakePromptEvent();
    expect(readInstallPrompt({ __TCM_INSTALL_PROMPT__: event } as never)).toBe(event);
    expect(readInstallPrompt({} as never)).toBeNull();
    expect(readInstallPrompt({ __TCM_INSTALL_PROMPT__: null } as never)).toBeNull();
    expect(readInstallPrompt({ __TCM_INSTALL_PROMPT__: { prompt: 'not a function' } } as never)).toBeNull();
    expect(readAppInstalled({ __TCM_INSTALLED__: true } as never)).toBe(true);
    expect(readAppInstalled({ __TCM_INSTALLED__: 'yes' } as never)).toBe(false);
  });

  it('捕获脚本：beforeinstallprompt 存到 window 并广播；再次派发用新的覆盖（旧的调过 prompt() 已作废）', () => {
    const { win, dispatched, fire } = runCaptureScript();
    expect(win[SCRIPT_PROMPT_GLOBAL]).toBeUndefined();
    const first = fakePromptEvent();
    fire('beforeinstallprompt', first);
    expect(win[SCRIPT_PROMPT_GLOBAL]).toBe(first);
    expect(dispatched).toEqual([SCRIPT_INSTALLABLE_EVENT]);
    const second = fakePromptEvent();
    fire('beforeinstallprompt', second);
    expect(win[SCRIPT_PROMPT_GLOBAL]).toBe(second);
    expect(dispatched).toEqual([SCRIPT_INSTALLABLE_EVENT, SCRIPT_INSTALLABLE_EVENT]);
    expect(win[SCRIPT_INSTALLED_FLAG]).toBeUndefined();
  });

  it('捕获脚本：appinstalled 清掉事件、立「已安装」标记并广播', () => {
    const { win, dispatched, fire } = runCaptureScript();
    fire('beforeinstallprompt', fakePromptEvent());
    fire('appinstalled');
    expect(win[SCRIPT_PROMPT_GLOBAL]).toBeNull();
    expect(win[SCRIPT_INSTALLED_FLAG]).toBe(true);
    expect(dispatched).toEqual([SCRIPT_INSTALLABLE_EVENT, SCRIPT_INSTALLED_EVENT]);
  });

  it('没有 addEventListener 的环境里直接跳过，不抛错', () => {
    const win: Record<string, unknown> = {};
    expect(() => runInNewContext(INSTALL_CAPTURE_SCRIPT, { window: win, CustomEvent: class {} })).not.toThrow();
    expect(Object.keys(win)).toEqual([]);
  });
});

describe('构建脚本与运行时对账', () => {
  it('事件名 / window 属性名两处一致；捕获脚本在注册脚本的最前面（要先于应用启动接住事件）', () => {
    expect(SCRIPT_PROMPT_GLOBAL).toBe('__TCM_INSTALL_PROMPT__');
    expect(SCRIPT_INSTALLED_FLAG).toBe('__TCM_INSTALLED__');
    expect(SCRIPT_INSTALLABLE_EVENT).toBe(INSTALLABLE_EVENT);
    expect(SCRIPT_INSTALLED_EVENT).toBe(INSTALLED_EVENT);
    expect(REGISTER_SCRIPT).toContain(INSTALL_CAPTURE_SCRIPT);
    expect(REGISTER_SCRIPT.indexOf(INSTALL_CAPTURE_SCRIPT)).toBeLessThan(REGISTER_SCRIPT.indexOf("navigator.serviceWorker.register('/sw.js'"));
  });
});
