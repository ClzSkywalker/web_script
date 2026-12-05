import { createRouter, createWebHashHistory } from 'vue-router';

// hash 路由（popup 环境无 history API 可用性保障）；默认落地页 = 仪表盘（决策 D1）
// 视图一律按需加载：popup 首屏只需要当前页的代码（此前 7 个视图全打进一个 768KB chunk）
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/dashboard' },
    { path: '/dashboard', name: 'dashboard', component: () => import('../../views/DashboardView.vue') },
    { path: '/employees', name: 'employees', component: () => import('../../views/EmployeesView.vue') },
    { path: '/finance', name: 'finance', component: () => import('../../views/FinanceView.vue') },
    { path: '/targets', name: 'targets', component: () => import('../../views/FactionWarView.vue') },
    { path: '/watch', name: 'watch', component: () => import('../../views/WatchView.vue') },
    { path: '/training', name: 'training', component: () => import('../../views/TrainingView.vue') },
    { path: '/travel', name: 'travel', component: () => import('../../views/TravelView.vue') },
    { path: '/economy', name: 'economy', component: () => import('../../views/EconomyView.vue') },
    { path: '/headhunt', name: 'headhunt', component: () => import('../../views/HeadhuntView.vue') },
    { path: '/industry', name: 'industry', component: () => import('../../views/IndustryListView.vue') },
    { path: '/industry/:typeId', name: 'industryDetail', component: () => import('../../views/IndustryDetailView.vue') },
    { path: '/settings', name: 'settings', component: () => import('../../views/SettingsView.vue') },
  ],
});
