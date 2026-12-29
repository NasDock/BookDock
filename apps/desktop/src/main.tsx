import { initApiClient } from '@bookdock/api-client';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initTauriBridge } from './desktop/tauriBridge';
import { getDefaultApiBaseUrl, getSavedApiBaseUrl } from './utils/network';
import { ensurePlayEventRecorder } from './utils/playEvents';

// Initialize API Client for both Web and Desktop
initApiClient({
  baseURL: getSavedApiBaseUrl(
    import.meta.env.VITE_API_BASE_URL || getDefaultApiBaseUrl(),
  ),
  getAuthToken: () => localStorage.getItem('bookdock_auth_token'),
});

// 年度报告埋点采集器（App 内单例队列 + 草稿恢复）
ensurePlayEventRecorder();

/**
 * 初始化 Tauri 桌面桥，必须在 React 渲染前完成：
 * - App.tsx 在 render 时同步读取 window.desktopBridge.platform 判断窗口样式
 * - 浏览器预览环境会返回 null，前端继续走原有 fallback
 */
initTauriBridge().finally(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
});
