import { createRouter, createWebHashHistory } from 'vue-router';
import DashboardView from '../../views/DashboardView.vue';
import EmployeesView from '../../views/EmployeesView.vue';
import FinanceView from '../../views/FinanceView.vue';
import FactionWarView from '../../views/FactionWarView.vue';
import SettingsView from '../../views/SettingsView.vue';

// hash 路由（popup 环境无 history API 可用性保障）；默认落地页 = 仪表盘（决策 D1）
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/dashboard' },
    { path: '/dashboard', name: 'dashboard', component: DashboardView },
    { path: '/employees', name: 'employees', component: EmployeesView },
    { path: '/finance', name: 'finance', component: FinanceView },
    { path: '/targets', name: 'targets', component: FactionWarView },
    { path: '/settings', name: 'settings', component: SettingsView },
  ],
});
