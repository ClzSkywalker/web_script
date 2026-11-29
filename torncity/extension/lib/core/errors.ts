// ApiError → 用户文案映射（自 factionWar store 的 errText 上移，v0.5.6 统一各页错误口径：
// settings/employees 此前各自拼错误文案，容易漂移；新增展示方一律复用本函数）
import { ApiError } from './api';

const KIND_TEXT: Record<string, string> = {
  NO_KEY: '未配置 API key（请到设置页配置）',
  BAD_KEY: 'API key 无效',
  NO_ACCESS: 'key 权限不足',
  RATE: '官方 API 限速：重试次数用尽',
  API: '官方 API 错误',
  HTTP: 'HTTP 错误',
  NETWORK: '网络错误',
};

/** 统一错误文案：官方 ApiError 按 kind 映射中文 + 透传原始 message；其他异常透传 message */
export function apiErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    return `${KIND_TEXT[e.kind] ?? '加载失败'}：${e.message}`;
  }
  return (e as Error)?.message ?? String(e);
}
