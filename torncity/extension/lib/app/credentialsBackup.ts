// 凭据随备份走（应用层：唯一允许同时碰各个域的位置）
//
// 用户 2026-12-04 明确要求：Torn API key、FF Scouter key、飞花 token **必须**进 WebDAV 备份，
// 不再有「默认不备份」这条规则。实现方式是把三者镜像进 IndexedDB `settings` 表（备份域 settings 会一起导出），
// 恢复时若本机缺少对应凭据则自动采纳。
// v0.17.0 增加 weav3r key（扫货数据源，lib/deals/client.ts w3bKeyStore；需求 D3/技术文档 A4）。
//
// 注意：备份文件是明文 JSON（含凭据），只应放在你自己可控的网盘；本函数不打印、不记录任何凭据值。
// WebDAV 密码本身不进备份——它是够到备份的钥匙，写进备份等于把钥匙锁进箱子。
import { storageGetKey, storageSetKey } from '../core/keyStorage';
import { storageGetFFKey, storageSetFFKey } from '../faction-war';
import { Oracle } from '../travel';
import { w3bKeyStore } from '../deals';
import { getSetting, setSetting } from '../core/db';

export const CRED_KEYS = { torn: 'cred.tornKey', ff: 'cred.ffKey', oracle: 'cred.oracleToken', w3b: 'cred.w3bKey' } as const;

/** 把当前凭据写进 settings 表（= 随备份导出）；没有的凭据写空串，避免备份里残留旧值 */
export async function mirrorCredentials(): Promise<void> {
  const torn = (await storageGetKey()) || '';
  const ff = (await storageGetFFKey()) || '';
  const oracle = (await Oracle.getToken()) || '';
  const w3b = (await w3bKeyStore.get()) || '';
  await setSetting(CRED_KEYS.torn, torn);
  await setSetting(CRED_KEYS.ff, ff);
  await setSetting(CRED_KEYS.oracle, oracle);
  await setSetting(CRED_KEYS.w3b, w3b);
}

/** 本机缺哪个就从备份里补哪个（不覆盖已有的本机值） */
export async function adoptCredentials(): Promise<void> {
  if (!(await storageGetKey())) {
    const torn = (await getSetting<string>(CRED_KEYS.torn, '')) || '';
    if (torn) await storageSetKey(torn);
  }
  const haveFF = (await storageGetFFKey()) || '';
  if (!haveFF) {
    const ff = (await getSetting<string>(CRED_KEYS.ff, '')) || '';
    if (ff) await storageSetFFKey(ff);
  }
  if (!(await Oracle.haveToken())) {
    const oracle = (await getSetting<string>(CRED_KEYS.oracle, '')) || '';
    if (oracle) await Oracle.setToken(oracle);
  }
  if (!(await w3bKeyStore.get())) {
    const w3b = (await getSetting<string>(CRED_KEYS.w3b, '')) || '';
    if (w3b) await w3bKeyStore.set(w3b);
  }
}
