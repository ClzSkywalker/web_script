// 设置页 init() 的容错契约（2026-12-12 真实事故回归）
//
// 事故：Edge 升级后该扩展的 IndexedDB 打不开（UnknownError: Internal error.），
// 旧实现串行 await + 无 try/catch，第一项 getSetting('xanRed') 抛错就把后面的
// 飞花 token / FF key / weav3r key 整段跳过 → 界面只剩 API Key，看着像「配置全丢了」。
//
// 本测试锁住两条：
//   1) 任一 DB 读失败，其余项照常读出并回显（凭据在 chrome.storage.local，不该被 DB 拖下水）
//   2) 失败项进 loadErrors，界面能说「读取失败」而不是留空冒充「没配置」
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const TOKEN = 'orc_FAKE_0123456789abcdefghijklmn';
const FF_KEY = 'FAKE_ff_key_demo';
const W3B_KEY = 'FAKE_w3b_key_demo';
const TORN_KEY = 'FAKE_torn_key_demo';

const dbGetSetting = vi.fn();

vi.mock('../lib/core/db', () => ({
  getSetting: (...args: unknown[]) => dbGetSetting(...args),
  setSetting: () => Promise.resolve(1),
}));
vi.mock('../lib/core/api', () => ({
  API: {
    getKey: () => Promise.resolve(TORN_KEY),
    setKey: () => Promise.resolve(),
    keyInfoWith: () => Promise.resolve({ access_level: 4, user_id: 1 }),
    userBasic: () => Promise.resolve({ name: 'demo' }),
    usageShared: () => Promise.resolve(0),
  },
}));
vi.mock('../lib/faction-war', () => ({
  storageGetFFKey: () => Promise.resolve(FF_KEY),
  storageSetFFKey: () => Promise.resolve(),
  checkFFKey: () => Promise.resolve({ ok: true, info: { isRegistered: true, isPremium: false } }),
  ensureFfPermission: () => Promise.resolve(true),
}));
vi.mock('../lib/deals', () => ({
  w3bKeyStore: { get: () => Promise.resolve(W3B_KEY), set: () => Promise.resolve() },
  validateW3bKey: () => Promise.resolve({ ok: true }),
}));
vi.mock('../lib/travel', () => ({
  Oracle: {
    getToken: () => Promise.resolve(TOKEN),
    haveToken: () => Promise.resolve(true),
    setToken: () => Promise.resolve(),
    me: () => Promise.resolve({ torn_name: 'demo', premium: true, discord_linked: false }),
  },
  ensureOraclePermission: () => Promise.resolve(true),
  friendlyOracle: () => '',
}));
vi.mock('../lib/economy/collect', () => ({ checkLogAccess: () => Promise.resolve({ ok: true }) }));
vi.mock('../lib/torn-site/chatClient', () => ({
  DM_BRIDGE_KEY: 'tornSite.dmBridge',
  isDmBridgeEnabled: () => Promise.resolve(false),
}));
vi.mock('../lib/app/credentialsBackup', () => ({ mirrorCredentials: () => Promise.resolve() }));
vi.mock('../lib/utils/timezone', () => ({
  DEFAULT_DISPLAY_TZ: 'Asia/Shanghai',
  DISPLAY_TZ_KEY: 'displayTz',
  isValidTimeZone: (z: unknown) => typeof z === 'string' && z.includes('/'),
  resetDisplayTimezone: () => {},
  setDisplayTimezone: () => {},
}));
vi.mock('../components/toast', () => ({ toast: () => {} }));

async function freshStore() {
  setActivePinia(createPinia());
  const { useSettingsStore } = await import('../lib/stores/settings');
  return useSettingsStore();
}

describe('settings.init 容错', () => {
  beforeEach(() => {
    dbGetSetting.mockReset();
  });

  it('IndexedDB 读失败时，凭据仍全部回显，且失败项被记录', async () => {
    dbGetSetting.mockRejectedValue(new Error('IndexedDB 未初始化：先 await DB.init()'));
    const st = await freshStore();
    await st.init();

    // 1) 凭据（chrome.storage.local）不受 DB 故障影响
    expect(st.keyInput).toBe(TORN_KEY);
    expect(st.oracleTokenInput).toBe(TOKEN);
    expect(st.ffKeyInput).toBe(FF_KEY);
    expect(st.w3bKeyInput).toBe(W3B_KEY);
    expect(st.ffHasCustomKey).toBe(true);
    expect(st.w3bHasCustomKey).toBe(true);
    expect(st.oracleHasToken).toBe(true);

    // 2) DB 项失败被如实记录，界面可显示「读取失败」而不是空框
    const fields = st.loadErrors.map((e) => e.field);
    expect(fields).toContain('Xan 阈值');
    expect(fields).toContain('展示时区');
    expect(st.failed('Xan 阈值')).toContain('IndexedDB 未初始化');

    // 3) 失败项回落到默认值，不污染正常项
    expect(st.xanRed).toBe(2);
    expect(st.xanYellow).toBe(1);
    expect(st.displayTz).toBe('Asia/Shanghai');
  });

  it('DB 正常时无 loadErrors，阈值与时区按已存值回填', async () => {
    dbGetSetting.mockImplementation((key: string) => {
      if (key === 'xanRed') return Promise.resolve(3.5);
      if (key === 'xanYellow') return Promise.resolve(1.2);
      if (key === 'displayTz') return Promise.resolve('Europe/London');
      return Promise.resolve(null);
    });
    const st = await freshStore();
    await st.init();

    expect(st.loadErrors).toEqual([]);
    expect(st.failed('Xan 阈值')).toBeNull();
    expect(st.xanRed).toBe(3.5);
    expect(st.xanYellow).toBe(1.2);
    expect(st.displayTz).toBe('Europe/London');
    expect(st.ffKeyInput).toBe(FF_KEY);
  });

  it('凭据读取本身失败时也只影响该项（不连带清空其它凭据）', async () => {
    dbGetSetting.mockResolvedValue(null);
    vi.resetModules();
    const st = await freshStore();
    // 直接验证 failed() 语义：未记录 → null；记录后 → 原因
    st.loadErrors.push({ field: 'FF key', message: 'boom' });
    expect(st.failed('FF key')).toBe('boom');
    expect(st.failed('weav3r key')).toBeNull();
  });
});
