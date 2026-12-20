/**
 * 回归测试：桌面/Web 端服务器地址解析与连通性探测。
 *
 * 跑法：`pnpm --filter @bookdock/desktop test`（Node 22 原生支持剥离 TS 类型后直接导入源码）。
 * 背景：
 * - Web/PWA 同源托管时默认 API 地址应为 `${location.origin}/api`，不能把用户本机
 *   localhost 当作 NAS 后端；桌面壳（Tauri）与本地 loopback 开发才回退 localhost。
 * - 探测 GET /hello 前必须去掉配置里保存的 `/api` 后缀，与移动/鸿蒙端保持一致。
 */
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as net from '../src/utils/network.ts';

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

function setWindow(win) {
  Object.defineProperty(globalThis, 'window', {
    value: win,
    configurable: true,
    writable: true,
  });
}

function setNavigator(value) {
  Object.defineProperty(globalThis, 'navigator', {
    value,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.fetch;
  if (originalNavigator) {
    Object.defineProperty(globalThis, 'navigator', originalNavigator);
  } else {
    delete globalThis.navigator;
  }
});

test('toApiBaseUrl 规整尾部斜杠并确保带一次 /api 后缀', () => {
  assert.equal(net.toApiBaseUrl('  http://192.168.1.2:8088/  '), 'http://192.168.1.2:8088/api');
  assert.equal(net.toApiBaseUrl('https://dock.example.com'), 'https://dock.example.com/api');
  assert.equal(net.toApiBaseUrl('https://dock.example.com/api/'), 'https://dock.example.com/api');
  assert.equal(net.toApiBaseUrl('http://nas:8088/api'), 'http://nas:8088/api');
  assert.equal(net.toApiBaseUrl('   '), '');
});

test('getDefaultApiBaseUrl：Web/PWA 走同源 /api，桌面壳与 loopback 回退 localhost', () => {
  // 非浏览器环境
  assert.equal(net.getDefaultApiBaseUrl(), 'http://localhost:8088/api');

  // Web/PWA 部署在远端 NAS：使用当前页面 origin
  setWindow({
    location: {
      protocol: 'https:',
      hostname: 'books.example.com',
      origin: 'https://books.example.com',
    },
  });
  assert.equal(net.getDefaultApiBaseUrl(), 'https://books.example.com/api');

  setWindow({
    location: {
      protocol: 'http:',
      hostname: '192.168.1.20',
      origin: 'http://192.168.1.20:8088',
    },
  });
  assert.equal(net.getDefaultApiBaseUrl(), 'http://192.168.1.20:8088/api');

  // loopback / 本机开发仍回退 localhost
  for (const hostname of ['localhost', '127.0.0.1', '::1', '[::1]']) {
    setWindow({
      location: {
        protocol: 'http:',
        hostname,
        origin: `http://${hostname}:5173`,
      },
    });
    assert.equal(net.getDefaultApiBaseUrl(), 'http://localhost:8088/api', hostname);
  }

  // 非 http(s) 协议（如打包后的 file:）回退 localhost
  setWindow({
    location: {
      protocol: 'file:',
      hostname: '',
      origin: 'file://',
    },
  });
  assert.equal(net.getDefaultApiBaseUrl(), 'http://localhost:8088/api');

  // 桌面壳内（Tauri）即使页面 origin 不是 loopback 也回退 localhost
  const remoteLocation = {
    protocol: 'https:',
    hostname: 'books.example.com',
    origin: 'https://books.example.com',
  };
  setWindow({ location: remoteLocation, __TAURI_INTERNALS__: {} });
  assert.equal(net.getDefaultApiBaseUrl(), 'http://localhost:8088/api');

  setWindow({ location: remoteLocation, desktopBridge: {} });
  assert.equal(net.getDefaultApiBaseUrl(), 'http://localhost:8088/api');
});

test('桌面壳判定：desktopBridge / __TAURI_INTERNALS__ 存在时不算 Web', async () => {
  const { isWeb, isDesktopApp } = await import('../src/utils/platform.ts');

  setWindow({ location: { protocol: 'https:', hostname: 'books.example.com', origin: 'https://books.example.com' } });
  assert.equal(isDesktopApp(), false);
  assert.equal(isWeb(), true);

  setWindow({ desktopBridge: {} });
  assert.equal(isDesktopApp(), true);
  assert.equal(isWeb(), false);

  setWindow({ __TAURI_INTERNALS__: {} });
  assert.equal(isDesktopApp(), true);
  assert.equal(isWeb(), false);
});

test('checkServerConnectivity 探测 /hello 前剥离 /api 后缀与尾部斜杠', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return { status: 200 };
  };

  assert.equal(await net.checkServerConnectivity('http://192.168.1.2:8088/api/'), true);
  assert.equal(calls[0].url, 'http://192.168.1.2:8088/hello');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.mode, 'cors');
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  assert.equal(await net.checkServerConnectivity('https://nas.example.com/api'), true);
  assert.equal(calls[1].url, 'https://nas.example.com/hello');

  assert.equal(await net.checkServerConnectivity('http://192.168.1.3:8088'), true);
  assert.equal(calls[2].url, 'http://192.168.1.3:8088/hello');

  assert.equal(calls.length, 3);
});

test('checkServerConnectivity 校验协议与响应状态', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    if (url.includes('notfound')) return { status: 404 };
    if (url.includes('broken')) return { status: 500 };
    throw new Error('ECONNREFUSED');
  };

  // 非 http(s) 地址不发起请求
  assert.equal(await net.checkServerConnectivity(''), false);
  assert.equal(await net.checkServerConnectivity('192.168.1.2:8088'), false);
  assert.equal(calls.length, 0);

  // 2xx/4xx 视为服务可达（< 500），与移动端一致
  assert.equal(await net.checkServerConnectivity('http://notfound.local:8088/api'), true);
  assert.equal(await net.checkServerConnectivity('http://broken.local:8088/api'), false);
  // 网络错误视为不可达
  assert.equal(await net.checkServerConnectivity('http://down.local:8088/api'), false);
});

test('getSavedApiBaseUrl 优先级：active 地址 > 保存配置 > fallback', () => {
  assert.equal(net.getSavedApiBaseUrl(), 'http://localhost:8088/api');

  net.saveServerConfig({
    internal: 'http://192.168.1.5:8088/',
    external: 'https://dock.example.com',
  });
  const loaded = net.loadServerConfig();
  assert.equal(loaded.internal, 'http://192.168.1.5:8088/api');
  assert.equal(loaded.external, 'https://dock.example.com/api');
  // 未设置 active 时优先取配置的 internal
  assert.equal(net.getSavedApiBaseUrl(), 'http://192.168.1.5:8088/api');

  net.setActiveServerAddress('http://192.168.1.9:8088');
  assert.equal(net.getActiveServerAddress(), 'http://192.168.1.9:8088/api');
  assert.equal(net.getSavedApiBaseUrl(), 'http://192.168.1.9:8088/api');
  assert.equal(net.getServerBaseUrl(), 'http://192.168.1.9:8088');
});

test('getCoverImageUrl 基于当前服务器根地址拼接相对封面', () => {
  net.setActiveServerAddress('http://192.168.1.9:8088/api');
  assert.equal(net.getCoverImageUrl('/covers/a.jpg'), 'http://192.168.1.9:8088/covers/a.jpg');
  assert.equal(net.getCoverImageUrl('https://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
  assert.equal(net.getCoverImageUrl(undefined), undefined);
  assert.equal(net.getCoverImageUrl(''), undefined);
});

test('selectBestServer 按网络类型选择候选并保持优先级', async () => {
  const seen = [];
  setNavigator({ connection: { type: 'wifi' } });
  globalThis.fetch = async (url) => {
    seen.push(url);
    // internal 不可达，external 可达
    return url.startsWith('http://192.168.1.2')
      ? Promise.reject(new Error('timeout'))
      : { status: 200 };
  };

  const selected = await net.selectBestServer(
    'http://192.168.1.2:8088/api',
    'https://dock.example.com/api',
  );
  assert.equal(selected, 'https://dock.example.com/api');
  assert.deepEqual(seen, [
    'http://192.168.1.2:8088/hello',
    'https://dock.example.com/hello',
  ]);

  // WiFi 下 internal 可用则不再探测 external
  seen.length = 0;
  globalThis.fetch = async (url) => {
    seen.push(url);
    return { status: 200 };
  };
  assert.equal(
    await net.selectBestServer('http://192.168.1.2:8088/api', 'https://dock.example.com/api'),
    'http://192.168.1.2:8088/api',
  );
  assert.deepEqual(seen, ['http://192.168.1.2:8088/hello']);

  // 蜂窝网络只用 external
  seen.length = 0;
  setNavigator({ connection: { type: 'cellular' } });
  globalThis.fetch = async (url) => {
    seen.push(url);
    return { status: 200 };
  };
  assert.equal(
    await net.selectBestServer('http://192.168.1.2:8088/api', 'https://dock.example.com/api'),
    'https://dock.example.com/api',
  );
  assert.deepEqual(seen, ['https://dock.example.com/hello']);

  // 全部不可达返回 null
  globalThis.fetch = async () => {
    throw new Error('ECONNREFUSED');
  };
  assert.equal(
    await net.selectBestServer('http://192.168.1.2:8088/api', 'https://dock.example.com/api'),
    null,
  );
});

test('autoSelectServer 选中可达地址并持久化 active 地址', async () => {
  assert.equal(await net.autoSelectServer(), null);

  net.saveServerConfig({
    internal: 'http://192.168.1.5:8088',
    external: 'https://dock.example.com',
  });
  globalThis.fetch = async () => ({ status: 200 });
  setNavigator({ connection: { type: 'ethernet' } });

  const selected = await net.autoSelectServer();
  assert.equal(selected, 'http://192.168.1.5:8088/api');
  assert.equal(net.getActiveServerAddress(), 'http://192.168.1.5:8088/api');
});

test('getNetworkType 将 wifi/ethernet 归为 WiFi，2g-5g/cellular 归为蜂窝', () => {
  setNavigator({ connection: { type: 'wifi' } });
  assert.deepEqual(net.getNetworkType(), { isWifi: true, isCellular: false, type: 'wifi' });

  setNavigator({ connection: { type: 'ethernet' } });
  assert.equal(net.getNetworkType().isWifi, true);

  setNavigator({ connection: { type: '4g' } });
  assert.deepEqual(net.getNetworkType(), { isWifi: false, isCellular: true, type: '4g' });

  setNavigator({});
  assert.deepEqual(net.getNetworkType(), { isWifi: false, isCellular: false, type: 'unknown' });
});
