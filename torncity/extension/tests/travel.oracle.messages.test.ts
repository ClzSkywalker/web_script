// 飞花 · Torn Oracle 连接失败的口径（D29，2026-12-04 定）
// 用户实测：torn-oracle.duckdns.org 在国内直连会被 TLS 重置，必须开代理（魔法）；
// api.torn.com 直连正常。所以「连不上」的文案必须自己说清要开代理、官方接口不受影响——
// 否则用户会去查账号、查 key、以为扩展坏了。
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { friendlyOracle } from '../lib/travel';

describe('Torn Oracle 失败文案（D29）', () => {
  it('连不上 / 超时都要点名「代理 / 魔法」，并说明官方接口不受影响', () => {
    for (const code of ['network', 'timeout']) {
      const text = friendlyOracle(code);
      expect(text).toMatch(/代理|魔法/);
      expect(text.length).toBeGreaterThan(12);
    }
    expect(friendlyOracle('network')).toMatch(/Torn 官方接口不受影响/);
    expect(friendlyOracle('timeout')).toMatch(/魔法/);
  });

  it('账号类的失败不掺代理提示（那是 key 的事，开代理也没用）', () => {
    for (const code of ['no_token', 'bad_token', 'premium_required']) {
      expect(friendlyOracle(code)).not.toMatch(/代理|魔法/);
    }
  });

  it('限速 / 忙 / 参数错的文案各归各的，别串成「开代理」', () => {
    expect(friendlyOracle('rate_limited')).toMatch(/限速/);
    expect(friendlyOracle('busy')).toMatch(/忙/);
    expect(friendlyOracle('bad_land_at')).toMatch(/落地时刻/);
    expect(friendlyOracle('unknown_country')).toMatch(/国家/);
    expect(friendlyOracle('rate_limited')).not.toMatch(/代理|魔法/);
    expect(friendlyOracle('busy')).not.toMatch(/代理|魔法/);
  });

  it('不认识的码不抛，退回一句兜底', () => {
    expect(friendlyOracle('')).toBe('Torn Oracle 没能回答这个请求。');
    expect(friendlyOracle('something_new')).toBe('Torn Oracle 没能回答这个请求。');
  });
});
