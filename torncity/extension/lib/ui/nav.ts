// 侧栏导航定义（分组 + 图标名）。为什么单独成文件：模板只负责渲染，增页/调组只改这里一处。
// 分区口径与视觉规格见 docs/common/UI布局规范.md §5。
export type NavIconName =
  | 'overview' | 'dashboard' | 'employees' | 'headhunt' | 'finance' | 'industry'
  | 'faction' | 'watch' | 'bounty' | 'loot' | 'training' | 'economy' | 'stocks' | 'items' | 'locked' | 'awards' | 'travel' | 'giveaway' | 'settings';

export interface NavItem {
  to: string;
  label: string;
  icon: NavIconName;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/** 业务分组（自上而下）。设置不在业务组内：它沉在侧栏底部，见 NAV_SETTINGS */
export const NAV_GROUPS: readonly NavGroup[] = [
  { title: '概览', items: [{ to: '/overview', label: '总仪表盘', icon: 'overview' }] },
  {
    title: '公司',
    items: [
      { to: '/company-dashboard', label: '公司仪表盘', icon: 'dashboard' },
      { to: '/employees', label: '员工管理', icon: 'employees' },
      { to: '/headhunt', label: '挖人', icon: 'headhunt' },
      { to: '/finance', label: '经营数据', icon: 'finance' },
      { to: '/industry', label: '行业分析', icon: 'industry' },
    ],
  },
  {
    title: '个人',
    items: [
      { to: '/targets', label: '帮派战', icon: 'faction' },
      { to: '/watch', label: '监视', icon: 'watch' },
      { to: '/bounties', label: '悬赏看板', icon: 'bounty' },
      { to: '/npc-loot', label: 'NPC Loot', icon: 'loot' },
      { to: '/deals', label: '扫货', icon: 'watch' },
      { to: '/training', label: '训练规划', icon: 'training' },
      { to: '/economy', label: '经济收益', icon: 'economy' },
      { to: '/stocks', label: '股票', icon: 'stocks' },
      { to: '/items', label: '物品价格', icon: 'items' },
      { to: '/locked', label: '锁定物品', icon: 'locked' },
      { to: '/awards', label: '荣誉奖项', icon: 'awards' },
      { to: '/travel', label: '飞花', icon: 'travel' },
      { to: '/giveaway', label: '普照助手', icon: 'giveaway' },
    ],
  },
];

export const NAV_SETTINGS: NavItem = { to: '/settings', label: '设置', icon: 'settings' };
