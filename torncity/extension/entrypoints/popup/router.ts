import { createRouter, createWebHashHistory } from 'vue-router';

// hash 路由（popup 环境无 history API 可用性保障）；默认落地页 = 总仪表盘（docs/总仪表盘/需求文档.md §8，2026-12-06）
// 视图一律按需加载：popup 首屏只需要当前页的代码（此前 7 个视图全打进一个 768KB chunk）
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/overview' },
    { path: '/overview', name: 'overview', component: () => import('../../views/OverviewView.vue') },
    { path: '/dashboard', redirect: '/company-dashboard' }, // 旧路径书签兜底（2026-12-06 迁移）
    { path: '/company-dashboard', name: 'companyDashboard', component: () => import('../../views/DashboardView.vue') },
    { path: '/employees', name: 'employees', component: () => import('../../views/EmployeesView.vue') },
    { path: '/finance', name: 'finance', component: () => import('../../views/FinanceView.vue') },
    { path: '/targets', name: 'targets', component: () => import('../../views/FactionWarView.vue') },
    { path: '/watch', name: 'watch', component: () => import('../../views/WatchView.vue') },
    { path: '/bounties', name: 'bounties', component: () => import('../../views/BountyView.vue') },
    { path: '/npc-loot', name: 'npcLoot', component: () => import('../../views/NpcLootView.vue') },
    { path: '/deals', name: 'deals', component: () => import('../../views/DealsView.vue') },
    { path: '/training', name: 'training', component: () => import('../../views/TrainingView.vue') },
    { path: '/travel', name: 'travel', component: () => import('../../views/TravelView.vue') },
    // 普照助手（docs/普照助手/需求文档.md §4）：/giveaway 列表；/giveaway/:id 任务详情
    { path: '/giveaway/:id?', name: 'giveaway', component: () => import('../../views/GiveawayView.vue') },
    { path: '/economy', name: 'economy', component: () => import('../../views/EconomyView.vue') },
    { path: '/stocks', name: 'stocks', component: () => import('../../views/StocksView.vue') },
    { path: '/items', name: 'itemPrices', component: () => import('../../views/ItemPricesView.vue') },
    { path: '/locked', name: 'locked', component: () => import('../../views/LockedItemsView.vue') },
    { path: '/awards', name: 'awards', component: () => import('../../views/AwardsView.vue') },
    { path: '/headhunt', name: 'headhunt', component: () => import('../../views/HeadhuntView.vue') },
    { path: '/industry', name: 'industry', component: () => import('../../views/IndustryListView.vue') },
    { path: '/industry/:typeId', name: 'industryDetail', component: () => import('../../views/IndustryDetailView.vue') },
    // 公司详情（docs/公司详情/需求文档.md）：只从入口进，不设侧栏项；同行业详情懒加载
    { path: '/company/:id', name: 'companyDetail', component: () => import('../../views/CompanyDetailView.vue') },
    { path: '/settings', name: 'settings', component: () => import('../../views/SettingsView.vue') },
  ],
});
