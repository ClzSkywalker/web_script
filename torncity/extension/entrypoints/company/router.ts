// 独立标签页「公司查询」的迷你路由：只有查询页 + 公司详情；www 工作台的旧路径在此降级回查询页。
import { createRouter, createWebHashHistory } from 'vue-router';

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'companyLookup', component: () => import('../../views/company/CompanyLookupView.vue') },
    { path: '/company/:id', name: 'companyDetail', component: () => import('../../views/CompanyDetailView.vue') },
    // 详情页里「回行业分析 / 去员工管理」的兜底：独立页没有那些模块，回查询页
    { path: '/industry', redirect: '/' },
    { path: '/industry/:typeId', redirect: '/' },
  ],
});
