import { defineConfig } from 'vitest/config';

// 纯逻辑单测（node 环境）；含合规 URL 白名单扫描
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
