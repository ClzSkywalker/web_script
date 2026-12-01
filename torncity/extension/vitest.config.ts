import { defineConfig } from 'vitest/config';

// 纯逻辑单测（node 环境）；含合规 URL 白名单扫描
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // 固定信息表（物品/股票/商店）全局装载一次：名字解析与运行时同源，测试不必各自打桩
    setupFiles: ['tests/setup.catalog.ts'],
  },
});
