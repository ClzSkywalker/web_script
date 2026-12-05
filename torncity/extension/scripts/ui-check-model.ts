// 界面核对工具的纯逻辑层：seed 的「假凭据」检查。
// 浏览器、进程、命令行都在 scripts/ui-check.mjs；这里不做 IO，便于单测（tests/ui-check-model.test.ts）。
// 依据：根目录 AGENTS.md「种进去的 key 一律是假的，不要往 seed / mock 里写真 key」——此前只靠自觉，这里用机器兜一道。

/** Torn API key 的形态：恰好 16 位字母数字 */
const TORN_KEY = /^[A-Za-z0-9]{16}$/;
/** 应用认 token 的形态，与 lib/stores/settings.ts 的 validateFFKey、lib/travel/api.ts 的清洗是同一条 */
const ORACLE_TOKEN = /orc_[A-Za-z0-9_-]{20,}/;
/** 一眼是占位词的字样（TOKEN 是单测夹具的写法）。真 token 是随机串，实际上不会带这些 */
const PLACEHOLDER = /FAKE|TEST|DEMO|DUMMY|EXAMPLE|TOKEN/i;
/** 凭据位的字段名 */
const CRED_FIELD = /key|token|secret/i;

/** `kind` 是哪种凭据；`where` 是它在 seed 里的位置，如 `seed.storageLocal.apiKey`、`seed.idb.settings.0.value` */
export interface SecretHit {
  where: string;
  kind: 'tornKey' | 'oracleToken';
}

/**
 * 找出 seed 里像真凭据的值；空数组 = 通过。写入前调用方据此拒绝。
 * - Torn key 的形态只查凭据位：字段名含 key / token / secret，或 IndexedDB `settings` 表里 `cred.` 开头的行（值在 `value` 字段）。
 *   不按值全量扫——16 位字母数字太普通，行名、ID 都可能撞上
 * - token 的形态哪里都查，`orc_` 开头带 20 位的串没有别的含义。应用正是靠这个形态认 token，
 *   所以要测「有 token 的界面」时假值也得长这样：带 FAKE / TEST / DEMO 等占位词的才算假（如 `orc_FAKE_0123456789abcdefghijklmn`）
 */
export function realSecretsIn(seed: unknown): SecretHit[] {
  const hits: SecretHit[] = [];
  const scan = (value: unknown, where: string, credSlot: boolean): void => {
    if (typeof value === 'string') {
      if (ORACLE_TOKEN.test(value) && !PLACEHOLDER.test(value)) hits.push({ where, kind: 'oracleToken' });
      else if (credSlot && TORN_KEY.test(value)) hits.push({ where, kind: 'tornKey' });
      return;
    }
    if (!value || typeof value !== 'object') return;
    // `settings` 表的行是 { key: 'cred.xxx', value }：key 存的是行名，不是凭据；是凭据行时值在 value 字段
    const keyName = (value as { key?: unknown }).key;
    const isRow = typeof keyName === 'string' && 'value' in value;
    const credRow = isRow && keyName.startsWith('cred.');
    for (const [name, v] of Object.entries(value)) {
      const slot = credRow ? name === 'value' : !(isRow && name === 'key') && CRED_FIELD.test(name);
      scan(v, `${where}.${name}`, slot);
    }
  };
  scan(seed, 'seed', false);
  return hits;
}
