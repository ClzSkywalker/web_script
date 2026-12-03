// 官方日志分类与类型标题的中文映射（纯常量 + 纯函数，Node 可测）
//
// 两个层级都来自官方，不是我们编的：
//   一级 官方类别 = 每条日志 details.category（官方 /torn/logcategories 的标签名，实测 53 种在用，全表 229 个）
//   二级 官方类型 = 每条日志 details.title（官方 /torn/{id}/logtypes 的标题，全表 1174 种）
// 官方没有第三层，更细的信息在 data 里（物品 id / 数量 / 玩家 / 金额），由明细行的展开区呈现。
//
// 「说明」列只翻译级别之外的部分：类别名已经在「官方类别」列里，标题去掉标签前缀后的动作词才是有信息量的
// 那一截（"Casino lottery bet" → 彩票下注）。未知词原样保留英文——宁可露出英文，也不要瞎猜中文。
import { itemName } from './names';

/** 官方标签 / 类别 → 中文（全表 229 条，顺序同官方 /torn/logcategories） */
export const CATEGORY_ZH: Record<string, string> = {
  'Account creation': '账号创建',
  'Authentication': '登录验证',
  'Refills': '补充',
  'Refills incoming': '补充获得',
  'Preferences': '设置',
  'Points': '点数',
  'Points outgoing': '点数支出',
  'Gallery': '画廊',
  'Newsletters': '报刊',
  'Captcha': '验证码',
  'Item market': '物品市场',
  'Items': '物品',
  'Money': '现金',
  'Money outgoing': '现金支出',
  'Items incoming': '物品流入',
  'Items outgoing': '物品流出',
  'Money incoming': '现金流入',
  'Bazaars': '集市',
  'Display case': '展示柜',
  'Dump': '垃圾场',
  'Energy': '能量',
  'Energy outgoing': '能量消耗',
  'Item use': '使用物品',
  'Item use electronic': '使用电子类',
  'Happy': '快乐',
  'Happy incoming': '快乐获得',
  'Item use candy': '使用糖果',
  'Item use alcohol': '使用酒精',
  'Nerve': '神经',
  'Nerve incoming': '神经获得',
  'Item use energy drink': '使用能量饮料',
  'Energy incoming': '能量获得',
  'Books': '书籍',
  'Item use book': '使用书籍',
  'Item use medical': '使用医疗物品',
  'Life': '生命',
  'Life incoming': '生命恢复',
  'Hospital': '医院',
  'Hospital outgoing': '进入医院',
  'Life outgoing': '生命损失',
  'Hospital incoming': '离开医院',
  'Radiation': '辐射',
  'Radiation incoming': '辐射获得',
  'Item use booster': '使用增益剂',
  'Jail': '监狱',
  'Jail outgoing': '入狱',
  'Item use stat enhancer': '使用属性增强剂',
  'Stats': '属性',
  'Stats incoming': '属性提升',
  'Dexterity': '敏捷',
  'Dexterity incoming': '敏捷提升',
  'Speed': '速度',
  'Speed incoming': '速度提升',
  'Defense': '防御',
  'Defense incoming': '防御提升',
  'Strength': '力量',
  'Strength incoming': '力量提升',
  'Education': '教育',
  'Bank': '银行',
  'Bank time outgoing': '银行定期存出',
  'Drugs': '药物',
  'Item use drug': '使用药物',
  'Nerve outgoing': '神经消耗',
  'Happy outgoing': '快乐消耗',
  'Stats outgoing': '属性下降',
  'Speed outgoing': '速度下降',
  'Strength outgoing': '力量下降',
  'Defense outgoing': '防御下降',
  'Item use special': '使用特殊物品',
  'Item target': '物品目标',
  'Jail incoming': '出狱',
  'Donator': '捐赠者',
  'Donator incoming': '获得捐赠者',
  'Points incoming': '点数获得',
  'Item use supply pack': '使用补给包',
  'Piggy bank': '存钱罐',
  'Item use other': '使用其他物品',
  'Casino tokens': '赌场代币',
  'Casino tokens incoming': '赌场代币获得',
  'Faction': '帮派',
  'Respect': '声望',
  'Dirty bomb': '脏弹',
  'Halloween basket': '万圣节篮子',
  'Parcels': '包裹',
  'Item sending': '赠送物品',
  'Shops': '商店',
  'Travel': '旅行',
  'Auctions': '拍卖',
  'Property': '资产',
  'Property outgoing': '资产支出',
  'Checks': '支票',
  'Checks incoming': '支票兑现',
  'Property incoming': '资产获得',
  'Trades': '玩家交易',
  'Stocks': '股票',
  'NAPs': '互不侵犯条约',
  'NAPs outgoing': '条约支出',
  'Peace treaties': '和平条约',
  'Peace treaties outgoing': '条约支出',
  'Faction outgoing': '帮派支出',
  'Faction incoming': '帮派获得',
  'Company': '公司',
  'Company outgoing': '公司支出',
  'Company incoming': '公司获得',
  'Ammo': '弹药',
  'Ammo incoming': '弹药获得',
  'Ammo outgoing': '弹药消耗',
  'Mods': '改装件',
  'Equipping': '装备',
  'Money sending': '转账',
  'Points building': '点数建设',
  'Friends list': '好友列表',
  'Enemies list': '敌对列表',
  'Racing': '赛车',
  'Merits': '功劳点',
  'Merits incoming': '功劳点获得',
  'Points market': '积分市场',
  'Awards': '成就',
  'Honors': '荣誉',
  'Medals': '勋章',
  'Level up': '升级',
  'Referrals': '推荐',
  'Gym': '健身房',
  'Addiction': '药瘾',
  'Jail escape': '越狱',
  'Bust': '保释他人',
  'Bail': '保释',
  'Revive': '复活',
  'Stocks incoming': '股票获得',
  'Stocks outgoing': '股票支出',
  'Stock specials': '股票特殊收益',
  'Seasonal gift': '节庆礼物',
  'Crimes': '犯罪',
  'Viruses': '病毒',
  'Vault': '保险库',
  'Upkeep': '维护费',
  'Estate agents': '房产中介',
  'Property rental': '房产出租',
  'Working stats': '工作属性',
  'Church': '教堂',
  'Marriage': '婚姻',
  'Offshore bank': '离岸银行',
  'Loan': '贷款',
  'Job': '打工',
  'Job points': '工作点数',
  'Job points outgoing': '工作点数消耗',
  'Job points incoming': '工作点数获得',
  'Application': '求职',
  'Job special': '打工特殊',
  'Company special': '公司特殊',
  'Racing points': '赛车点数',
  'Racing points incoming': '赛车点数获得',
  'Bounties': '悬赏',
  'Missions': '任务',
  'Tree': '许愿树',
  'Organized crimes': '组织犯罪',
  'Museum': '博物馆',
  'City finds': '城市拾遗',
  'Adverts': '广告',
  'Staff': '员工',
  'Ignore list': '屏蔽列表',
  'Messages': '消息',
  'Events': '事件',
  'Forums': '论坛',
  'Forum post': '论坛发帖',
  'Forum edit': '论坛编辑',
  'Karma': '因果',
  'Credits': '信用点',
  'Credits incoming': '信用点获得',
  'Mission rewards': '任务奖励',
  'Credits outgoing': '信用点支出',
  'Mod incoming': '改装件获得',
  'Account closure': '注销账号',
  'Account recovery': '找回账号',
  'Attacking': '攻击',
  'Attacks outgoing': '主动攻击',
  'Attacks incoming': '被攻击',
  'Casino': '赌场',
  'Slots': '老虎机',
  'Casino tokens outgoing': '赌场代币消耗',
  'Roulette': '轮盘',
  'High-low': '高低',
  'Keno': '基诺',
  'Craps': '双骰',
  'Lottery': '彩票',
  'Blackjack': '21 点',
  'Spin the wheel': '转盘',
  'Russian roulette': '俄罗斯轮盘',
  'Poker': '扑克',
  'Bookie': '赌盘',
  'Racing points outgoing': '赛车点数消耗',
  'Token shop': '代币商店',
  'Tokens': '代币',
  'Tokens outgoing': '代币消耗',
  'Reporting': '举报',
  'Competitions': '比赛',
  'Mr & Ms Torn': '托恩先生小姐',
  'Tokens incoming': '代币获得',
  'Comics': '漫画',
  'Positions': '职位',
  'Articles': '文章',
  'Elimination': '淘汰赛',
  'Headlines': '头条',
  'Dog tags': '狗牌',
  'Christmas town': '圣诞镇',
  'Personals': '交友广告',
  'Easter egg hunt': '复活节找蛋',
  'Donator outgoing': '捐赠者支出',
  "Big Al's bunker": '大艾尔地堡',
  'Bunker bucks incoming': '地堡币获得',
  'Bunker bucks outgoing': '地堡币消耗',
  'Crime success': '犯罪成功',
  'Crime failure': '犯罪失败',
  'Crime critical failure': '犯罪大失败',
  'Territory war': '领地战',
  'API key': 'API 密钥',
  'Skills': '技能',
  'Relics': '遗物',
  'Item use enhancer': '使用强化剂',
  'Keepsakes': '纪念品',
  'Item use consumable': '使用消耗品',
  'Targets list': '目标列表',
  'Faction payout': '帮派分红',
  'Organized crime success': '组织犯罪成功',
  'Organized crime failure': '组织犯罪失败',
  'Lists': '列表',
  'Hunting': '狩猎',
  'Newspaper': '报纸',
  'Choose your prize': '选择奖品',
};

/** 官方类别英文 → 中文；表里没有的原样返回（新分类会在明细里露出英文，提醒补表） */
export const catZh = (en: string | null | undefined): string => (en ? CATEGORY_ZH[en] ?? en : '');

/**
 * 动作词表：翻译标题里「标签前缀之外」的那一截。
 * 只收官方标题里真正出现过的词，按词数从多到少匹配，所以 'money gain' 先于 'money'。
 */
const WORDS: Record<string, string> = {
  // 钱 / 物
  'money gain': '获得现金', 'money gain (new)': '获得现金（新版）', 'item gain': '获得物品',
  'money': '现金', 'cash': '现金', 'gain': '获得', 'gained': '获得', 'item': '物品', 'items': '物品', 'points': '点数',
  'tokens': '代币', 'casino tokens': '赌场代币', 'racing points': '赛车点数', 'job points': '工作点数',
  'trade items': '交易物品', 'item shop': '商店', 'item market': '物品市场', 'item abroad': '海外',
  'item sending': '赠送物品', 'item use': '使用物品', 'ammo': '弹药', 'energy': '能量', 'nerve': '神经', 'happy': '快乐',
  'life': '生命', 'stats': '属性', 'respect': '声望', 'merits': '功劳点', 'credits': '信用点',
  'bunker bucks': '地堡币', 'stock': '股票', 'savings': '存款', 'funds': '资金',
  // 买卖 / 流动
  'buy': '买入', 'bought': '买入', 'sell': '卖出', 'sold': '卖出', 'purchase': '买入',
  'send': '送出', 'sent': '送出', 'receive': '收到', 'received': '收到', 'give': '给予', 'given': '给予',
  'add': '添加', 'added': '添加', 'remove': '移除', 'removed': '移除', 'edit': '修改', 'edited': '修改',
  'deposit': '存入', 'withdraw': '取出', 'withdrawal': '取出', 'transfer': '转移',
  'incoming': '流入', 'outgoing': '流出', 'refund': '退款', 'rebate': '返还', 'fee': '费用',
  'pay': '支付', 'paid': '已付', 'payment': '付款', 'cost': '花费', 'price': '价格', 'pricing': '定价',
  'balance change': '余额变动', 'change': '变动',
  'money add': '加钱', 'money remove': '撤钱', 'initiate': '发起', 'expire': '过期', 'cancel': '取消',
  'for': '用于', 'inquire': '询问', 'refill': '补充', 'ready': '就绪', 'the': '', 'treat': '糖果', 'halloween': '万圣节',
  'join fee': '报名费', 'pay join fee': '报名费', 'item add component': '添加部件', 'item remove component': '移除部件', 'withdrawal ready': '取出就绪', 'interest': '利息', 'invest': '投资',
  'invested': '投资', 'loan': '贷款', 'repay': '还款',
  // 赌
  'bet': '下注', 'bets': '下注', 'win': '赢得', 'winnings': '彩金', 'lose': '输掉', 'lost': '输掉',
  'start': '开局', 'spin': '转动', 'free spin': '免费转动', 'join': '加入', 'leave': '离开',
  'spin the wheel': '转盘', 'lottery': '彩票', 'slots': '老虎机', 'roulette': '轮盘', 'craps': '双骰', 'keno': '基诺',
  'blackjack': '21 点', 'poker': '扑克', 'wheel': '转盘', 'high-low': '高低',
  'russian roulette': '俄罗斯轮盘', 'bookie': '赌盘', 'token shop': '代币商店',
  'pot': '底池', 'payout': '派彩', 'jackpot': '头奖', 'tournament': '锦标赛', 'table': '牌桌',
  'hand': '牌局', 'big blind': '大盲注', 'small blind': '小盲注', 'call': '跟注', 'raise': '加注',
  'check': '过牌', 'fold': '弃牌', 'timeout': '超时', 'eliminated': '被淘汰', 'register': '报名',
  'unregister': '取消报名', 'result': '结果', 'opponent': '对手',
  // 犯罪 / 攻击
  'crime': '犯罪', 'success': '成功', 'fail': '失败', 'failed': '失败', 'critical': '严重',
  'injury': '受伤', 'jail': '入狱', 'hospital': '进医院', 'arrest': '被捕', 'unlock': '解锁',
  'retrieve': '取回', 'component': '部件', 'forgery': '伪造', 'arson': '纵火', 'disposal': '销赃',
  'skimming': '盗刷', 'scamming': '诈骗', 'email': '邮件', 'emails': '邮件', 'read': '阅读',
  'farm': '农场', 'collect': '收集', 'card': '卡', 'details': '详情', 'copy': '复制', 'dvds': '影碟',
  'bootlegging': '盗版', 'burglary': '入室盗窃', 'scout': '踩点', 'password': '密码',
  'cracking': '破解', 'brute': '暴力', 'forcing': '破解', 'printing': '印刷', 'works': '厂',
  'mug': '抢劫', 'mugged': '被抢', 'hospitalize': '打进医院', 'hospitalized': '被打进医院',
  'assist': '协助', 'assisted': '协助', 'attack': '攻击', 'attacked': '被攻击', 'defend': '防守',
  'stealth': '潜行', 'leave receive': '撤离所得', 'gas': '燃油',
  // 物品 / 医疗
  'use': '使用', 'used': '使用', 'empty': '空', 'blood': '血', 'bag': '袋', 'wrong type': '血型不符',
  'first aid kit': '急救包', 'small first aid kit': '小急救包', 'medical': '医疗', 'alcohol': '酒精',
  'candy': '糖果', 'energy drink': '能量饮料', 'drug': '药物', 'drug pack': '药物包',
  'supply pack': '补给包', 'donator pack': '捐赠礼包', 'booster': '增益剂', 'enhancer': '强化剂',
  'consumable': '消耗品', 'stat enhancer': '属性增强剂', 'xanax': '赞安诺', 'overdose': '用药过量',
  'ipecac syrup': '吐根糖浆', 'morphine': '吗啡', 'neumune tablet': '纽蒙药片', 'felovax': '费洛瓦',
  'zylkene': '泽肯', 'blood bag': '血袋', 'equip': '装备', 'unequip': '卸下', 'equipped': '已装备',
  'mod': '改装件', 'weapon': '武器', 'armor': '护甲',
  // 训练 / 属性
  'train': '训练', 'training': '训练', 'strength': '力量', 'speed': '速度', 'defense': '防御',
  'dexterity': '敏捷', 'gym': '健身房', 'course': '课程', 'course completed': '课程完成',
  // 旅行
  'travel': '旅行', 'depart': '出发', 'arrive': '抵达', 'abroad': '海外', 'ticket': '机票',
  'business class ticket': '商务舱机票', 'offshore bank': '离岸银行', 'flight': '航班',
  // 工作 / 公司 / 帮派
  'employee pay': '员工工资', 'director pay': '董事长提取', 'rank change': '职位变动',
  'wage change': '工资调整', 'fire': '解雇', 'application accept': '录用', 'stock pricing': '股权定价',
  'company special': '公司特殊', 'job special': '打工特殊', 'promote': '晋升', 'quit': '离职',
  'deposit money': '存入资金', 'give money': '给予资金', 'loan item': '借出物品',
  'organized crimes': '组织犯罪', 'organized crime': '组织犯罪', 'territory': '领地',
  // 任务 / 悬赏 / 赛事
  'mission': '任务', 'missions': '任务', 'complete': '完成', 'completed': '已完成', 'accept': '接受',
  'decline': '拒绝', 'bounty': '悬赏', 'claim': '领取', 'place': '登记', 'target': '目标',
  'lister': '委托人', 'racing': '赛车', 'race': '比赛', 'official race': '官方赛', 'custom race': '自定义赛',
  'upgrade car': '改装车辆', 'personal best': '个人最佳', 'finish': '完赛',
  // 资产 / 股票
  'property': '资产', 'rental': '出租', 'market': '市场', 'auction': '拍卖', 'parcel': '包裹',
  'create': '创建', 'wrap': '打包', 'open': '打开', 'close': '关闭', 'special': '特殊',
  'special withdrawal ready': '特殊取出就绪', 'dividend': '分红',
  // 杂项
  'new': '新版', 'legacy': '旧版', 'deprecated': '已弃用', 'other user': '对方', 'to': '至',
  'from': '来自', 'level': '等级', 'up': '提升', 'down': '下降', 'skill': '技能',
  'city': '城市', 'find': '拾得', 'egg': '蛋', 'pickup': '捡起', 'gift': '礼物', 'seasonal': '节庆',
  'rehab': '戒毒', 'education': '教育', 'bank': '银行',
};

/**
 * 前缀标签：官方标签名 + 它在标题里的单数形态（标题写 'Bazaar buy' / 'Attack mug' / 'Crime success'，
 * 标签表里却是 Bazaars / Attacking / Crimes），长词优先匹配。
 */
/** 标题里的前缀和标签名不一致的几个（官方标题用动词原形 / 单数，标签表用 -ing / -ies） */
const PREFIX_ALIAS: Record<string, string> = { Attacking: 'Attack', Bounties: 'Bounty', 'Easter egg hunt': 'Easter egg' };

/** 标题前缀里标签表没有的几个（官方标题用 'Item shop buy' / 'Item abroad buy' 这种写法） */
const EXTRA_PREFIXES = ['Item shop'];

const PREFIXES = [...EXTRA_PREFIXES, ...Object.keys(CATEGORY_ZH)]
  .filter((k) => !/ incoming$| outgoing$/.test(k))
  .flatMap((k) => [k, PREFIX_ALIAS[k], k.replace(/ies$/, 'y'), k.replace(/s$/, '')])
  .filter((v, i, all) => v && all.indexOf(v) === i)
  .sort((a, b) => b.length - a.length);

const stripPrefix = (title: string): { tag: string; tail: string } => {
  const lower = title.toLowerCase();
  for (const tag of PREFIXES) {
    const t = tag.toLowerCase();
    if (lower === t) return { tag, tail: '' };
    if (lower.startsWith(`${t} `)) return { tag, tail: title.slice(tag.length + 1) };
  }
  return { tag: '', tail: title };
};

/** 动作词表：多词优先，最长匹配最多 4 个词 */
const MAX_WORDS = 4;

/**
 * 官方类型标题 → 中文说明（精确表）。只收「动作词表拼出来会含糊」的那批：
 * `Trade money incoming` 拼起来是「现金流入」，说不清是交易还是转账，这里直接写「收到交易款」。
 * 表里没有的标题仍旧走下面的标签前缀 + 动作词组合，未知词保留英文。
 */
const EXACT_ZH: Record<string, string> = {
  'Bazaar buy': '集市买入',
  'Bazaar sell': '集市卖出',
  'Item market buy': '物品市场买入',
  'Item market sell': '物品市场卖出',
  'Item shop buy': '从商店买入',
  'Item shop sell': '卖给商店',
  'Item abroad buy': '海外买入',
  'Item abroad sell': '海外卖出',
  'Ammo buy': '购买弹药',
  'Auction house item win': '拍卖中标',
  'Stock buy': '买入股票',
  'Stock sell': '卖出股票',
  'Stock special money': '股票特殊收益到账',
  'Stock special withdrawal ready': '股票特殊取出就绪',
  'Points market buy': '买入点数',
  'Points market sell': '卖出点数',
  'Property sell': '卖出资产',
  'Trade money incoming': '收到交易款',
  'Trade money outgoing': '付出交易款',
  'Trade accepted': '交易成交',
  'Trade completed': '交易完成',
  'Money receive': '收到转账',
  'Money send': '转出转账',
  'Job pay': '打工发薪',
  'Company employee pay': '公司发薪',
  'Company director pay': '公司提取',
  'Missions complete': '完成任务',
  'Mission rewards': '任务奖励',
  'Bounty claim': '领取悬赏',
  'Bounty place': '挂出悬赏',
  'Attack mug': '抢劫得手',
  'Attack mug receive': '被抢走现金',
  'Casino lottery bet': '彩票下注',
  'Crime success money gain': '犯罪成功获得现金',
  'Crime success money gain (new)': '犯罪成功获得现金',
  'Education start': '开始课程',
  'Gym purchase': '购买健身房',
  'Rehab': '戒毒所',
  'Travel fee': '旅行费用',
  'Travel business class ticket': '商务舱机票',
  'Offshore bank interest': '离岸利息',
  'Loan fees pay': '贷款还款',
  'Racing upgrade car': '改装车辆',
  'Racing pay join fee': '报名费',
  'Racing receive refund': '收到退款',
  'Racing receive winnings': '收到奖金',
};

const VERSION_SUFFIX: Record<string, string> = { new: '（新版）', legacy: '（旧版）', deprecated: '（已弃用）' };

const translateTail = (tail: string): string => {
  // 版本后缀先摘掉再分词，否则 'money gain (new)' 会被切成 'gain（新版）' 而匹配不上词组
  const ver = /\s*\((new|legacy|deprecated)\)$/i.exec(tail);
  const body = ver ? tail.slice(0, ver.index) : tail;
  const words = body.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length;) {
    let hit = '';
    for (let n = Math.min(MAX_WORDS, words.length - i); n >= 1; n -= 1) {
      const phrase = words.slice(i, i + n).join(' ').toLowerCase();
      if (WORDS[phrase]) { hit = WORDS[phrase]; i += n; break; }
    }
    if (hit) out.push(hit);
    else { out.push(words[i]); i += 1; }
  }
  // 中文之间不留空格，英文词之间保留
  const zh = out.join(' ').replace(/([\u4e00-\u9fa5）】]) (?=[\u4e00-\u9fa5（【])/g, '$1');
  return ver ? zh + VERSION_SUFFIX[ver[1].toLowerCase()] : zh;
};

/**
 * 官方类型标题 → 中文说明（去掉已在「官方类别」列展示的前缀标签）。
 * 未知词保留英文：宁可露出英文，也不猜一个错的中文。
 */
export function titleZh(title: string, data?: Record<string, unknown>, category?: string): string {
  if (!title) return catZh(category);
  const exact = EXACT_ZH[title];
  if (exact) return exact;
  const { tag, tail } = stripPrefix(title);
  // 使用物品：官方标题里的物品是英文小写名，直接用物品 id 查中文名（data.item）
  if (/^Item use\b/i.test(title) && data && Number(data.item) > 0) {
    const zh = CATEGORY_ZH[title] ?? null;
    if (zh) return zh;
    return `使用 ${itemName(Number(data.item))}`;
  }
  const body = tail ? translateTail(tail) : '';
  if (!body) return catZh(tag || category);
  return body;
}
