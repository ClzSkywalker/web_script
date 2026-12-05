// 界面核对工具的纯逻辑层（scripts/ui-check-model.ts）：seed 的「假凭据」检查。
// 根目录 AGENTS.md 要求种进去的 key 一律是假的，这条检查是它的机器兜底——这里锁住「拦什么、放过什么」。
import { describe, expect, it } from 'vitest';
import { realSecretsIn } from '../scripts/ui-check-model';

// 真 key / token 的形态用拼接造出来：不往源码里放一串能被密钥扫描误报的字面量
const KEY_SHAPED = ['Ab3d', 'Ef6h', 'Ij9l', 'Mn2p'].join('');                      // 16 位字母数字
const TOKEN_SHAPED = `orc_${['aB3dEf6h', 'Ij9lMn2p', 'Qr5t', 'Uv8w'].join('')}`;    // orc_ + 24 位，不带占位词

describe('realSecretsIn：拦真凭据的形态', () => {
  it('storageLocal 里 16 位字母数字的 key', () => {
    expect(realSecretsIn({ storageLocal: { apiKey: KEY_SHAPED } })).toEqual([{ where: 'seed.storageLocal.apiKey', kind: 'tornKey' }]);
  });

  it('settings 表里 cred. 开头的行看 value', () => {
    expect(realSecretsIn({ idb: { settings: [{ key: 'cred.tornKey', value: KEY_SHAPED }] } }))
      .toEqual([{ where: 'seed.idb.settings.0.value', kind: 'tornKey' }]);
  });

  it('token 的形态哪里都查，不看字段名', () => {
    expect(realSecretsIn({ idb: { settings: [{ key: 'cred.oracleToken', value: TOKEN_SHAPED }] } }))
      .toEqual([{ where: 'seed.idb.settings.0.value', kind: 'oracleToken' }]);
    expect(realSecretsIn({ localStorage: { note: `贴一下 ${TOKEN_SHAPED} 备用` } }))
      .toEqual([{ where: 'seed.localStorage.note', kind: 'oracleToken' }]);
  });
});

describe('realSecretsIn：放过假值与普通数据', () => {
  it('明显的假值', () => {
    const fake = {
      storageLocal: { apiKey: 'FAKE' },
      idb: { settings: [{ key: 'cred.oracleToken', value: 'orc_FAKE_0123456789abcdefghijklmn' }] },
    };
    expect(realSecretsIn(fake)).toEqual([]);
    expect(realSecretsIn({ idb: { settings: [{ key: 'cred.oracleToken', value: 'orc_TOKEN_0123456789abcdefghijklmn' }] } })).toEqual([]);
  });

  it('16 位字母数字只查凭据位：行名、ID 不受影响', () => {
    const rows = { idb: { settings: [{ key: KEY_SHAPED, value: 1 }], companies: [{ id: KEY_SHAPED, name: 'x' }] } };
    expect(realSecretsIn(rows)).toEqual([]);
  });

  it('空 seed 与空值', () => {
    expect(realSecretsIn({})).toEqual([]);
    expect(realSecretsIn({ storageLocal: { apiKey: '' }, idb: { settings: [{ key: 'cred.tornKey', value: null }] } })).toEqual([]);
  });
});
