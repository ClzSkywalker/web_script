// bazaar 侧栏卖家档案单测：坏比指数公式 / 分级边界 / v1 响应归一化 / 在线状态中文
import { describe, expect, it } from 'vitest';
import { evilScore, evilTier, onlineZh, ownerIdFromBazaarUrl, parseOwnerProfile } from '../lib/deals';

describe('evilScore（坏比指数，照搬冰蛙宝鉴）', () => {
  it('敌人/10 - 好友/20 + mug额/2e8 + 收到悬赏/50，parseInt 截断取整', () => {
    expect(evilScore(0, 0, 0, 0)).toBe(0);
    expect(evilScore(15, 0, 0, 0)).toBe(1);
    expect(evilScore(0, 20, 0, 0)).toBe(-1);
    expect(evilScore(0, 30, 0, 0)).toBe(-1);       // parseInt(-1.5) = -1（向零截断）
    expect(evilScore(100, 100, 200_000_000, 50)).toBe(7); // 10 - 5 + 1 + 1
    expect(evilScore(1000, 0, 0, 0)).toBe(100);
  });
});

describe('evilTier（分级边界）', () => {
  it('<=0 大善人 / 1-10 好人 / 11-100 坏人 / >100 大恶人（100 整归坏人）', () => {
    expect(evilTier(-5)).toBe('大善人');
    expect(evilTier(0)).toBe('大善人');
    expect(evilTier(1)).toBe('好人');
    expect(evilTier(10)).toBe('好人');
    expect(evilTier(11)).toBe('坏人');
    expect(evilTier(100)).toBe('坏人');
    expect(evilTier(101)).toBe('大恶人');
  });
});

describe('parseOwnerProfile（v1 profile,personalstats）', () => {
  const full = {
    player_id: 123,
    name: 'TestOwner',
    level: 42,
    status: { state: 'Okay', description: '', color: 'green' },
    last_action: { status: 'Online', timestamp: 1796737000, relative: '1 min ago' },
    enemies: 150,
    friends: 40,
    personalstats: { moneymugged: 400_000_000, bountiesreceived: 100 },
  };

  it('完整响应归一化并算出分数与分级', () => {
    const p = parseOwnerProfile(full, 123);
    expect(p).not.toBeNull();
    expect(p).toMatchObject({
      ownerId: 123, name: 'TestOwner', level: 42,
      online: 'Online', onlineTs: 1796737000, state: 'Okay',
      enemies: 150, friends: 40, mugged: 400_000_000, bountiesReceived: 100,
      score: 15 - 2 + 2 + 2, tier: '坏人',
    });
  });

  it('错误体 / 非对象 / 缺失 enemy 数据 → null 或不可算分', () => {
    expect(parseOwnerProfile({ error: { code: 5, error: 'Incorrect key' } }, 123)).toBeNull();
    expect(parseOwnerProfile(null, 123)).toBeNull();
    expect(parseOwnerProfile('oops', 123)).toBeNull();
    const noStats = parseOwnerProfile({ name: 'X' }, 7);
    expect(noStats).toMatchObject({ name: 'X', level: null, online: '', enemies: null, score: null, tier: null });
    const noEnemies = parseOwnerProfile({ name: 'X', friends: 5, personalstats: {} }, 7);
    expect(noEnemies?.score).toBeNull();
    expect(noEnemies?.tier).toBeNull();
  });

  it('缺 personalstats 字段按 0 参与计算', () => {
    const p = parseOwnerProfile({ name: 'Y', enemies: 25, friends: 0 }, 9);
    expect(p).toMatchObject({ enemies: 25, friends: 0, mugged: null, bountiesReceived: null, score: 2, tier: '好人' });
  });
});

describe('ownerIdFromBazaarUrl', () => {
  it('取 bazaar URL 的 userId；缺失 / 非法返回 null', () => {
    expect(ownerIdFromBazaarUrl('https://www.torn.com/bazaar.php?userId=4429820#/')).toBe(4429820);
    expect(ownerIdFromBazaarUrl('https://www.torn.com/bazaar.php?userId=4429820&itemId=2068&v=1&highlight=1#/')).toBe(4429820);
    expect(ownerIdFromBazaarUrl('https://www.torn.com/bazaar.php')).toBeNull();
    expect(ownerIdFromBazaarUrl('https://www.torn.com/bazaar.php?userId=0')).toBeNull();
    expect(ownerIdFromBazaarUrl('https://www.torn.com/bazaar.php?userId=abc')).toBeNull();
    expect(ownerIdFromBazaarUrl('not a url')).toBeNull();
  });
});

describe('onlineZh', () => {
  it('Online/Idle/Offline → 中文，其余未知', () => {
    expect(onlineZh('Online')).toBe('在线');
    expect(onlineZh('Idle')).toBe('闲置');
    expect(onlineZh('Offline')).toBe('离线');
    expect(onlineZh('')).toBe('未知');
    expect(onlineZh('Other')).toBe('未知');
  });
});
