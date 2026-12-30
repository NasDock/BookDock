/**
 * 轻量 mock API，用于离线验证 desktop mini 播放器封面展示。
 * 仅实现 mini 播放器验证所需的接口，其余 /api/* 请求返回空成功响应。
 */
import http from 'node:http';
import { URL } from 'node:url';

const PORT = Number(process.env.MOCK_PORT || 18088);

const USER = {
  id: 'u1',
  username: 'tester',
  nickname: '测试用户',
  isAdmin: false,
  membership: 'free',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const BOOKS = [
  {
    id: 'b1',
    title: '三体',
    author: '刘慈欣',
    coverUrl: '/covers/santi.svg',
    format: 'epub',
    fileType: 'epub',
    fileSize: 1234567,
    addedAt: '2026-12-01T08:00:00.000Z',
    readingProgress: 0,
  },
  {
    id: 'b2',
    title: '没有封面的书',
    author: '佚名',
    format: 'epub',
    fileType: 'epub',
    fileSize: 765432,
    addedAt: '2026-12-02T08:00:00.000Z',
    readingProgress: 0,
  },
  {
    id: 'b3',
    title: '封面加载失败的书',
    author: '测试作者',
    coverUrl: '/covers/missing.jpg',
    format: 'epub',
    fileType: 'epub',
    fileSize: 555555,
    addedAt: '2026-12-03T08:00:00.000Z',
    readingProgress: 0,
  },
  {
    id: 'b4',
    title: '球状闪电',
    author: '刘慈欣',
    coverUrl: '/covers/other.svg',
    format: 'epub',
    fileType: 'epub',
    fileSize: 888888,
    addedAt: '2026-12-04T08:00:00.000Z',
    readingProgress: 0,
  },
];

const CHAPTERS = [
  { title: '第一章 科学边界', index: 0 },
  { title: '第二章 台球', index: 1 },
];

const PARAGRAPHS = [
  { id: 'p1', index: 0, text: '汪淼觉得，来找他的这四个人是一个奇怪的组合：警察、军官、物理学家。', charStart: 0, charEnd: 29 },
  { id: 'p2', index: 1, text: '“你是一个物理学家，你应该知道，物理学发展的历史，就是一部人类探索世界的历史。”', charStart: 29, charEnd: 68 },
  { id: 'p3', index: 2, text: '会议一直开到深夜，台灯的光晕在每个人的脸上投下深深的阴影。', charStart: 68, charEnd: 95 },
];

/** 生成 30 秒 8kHz 单声道 16bit 静音 WAV，足够长的播放时间供截图。 */
function buildWav(seconds = 30, sampleRate = 8000) {
  const numSamples = seconds * sampleRate;
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}
const WAV = buildWav();

const COVER_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="300" height="420" viewBox="0 0 300 420">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="55%" stop-color="#1e3a8a"/>
      <stop offset="100%" stop-color="#7dd3fc"/>
    </linearGradient>
  </defs>
  <rect width="300" height="420" fill="url(#g)"/>
  <circle cx="150" cy="170" r="78" fill="none" stroke="#bae6fd" stroke-width="3" opacity="0.85"/>
  <circle cx="150" cy="170" r="52" fill="none" stroke="#e0f2fe" stroke-width="2" opacity="0.7"/>
  <circle cx="150" cy="170" r="15" fill="#f8fafc"/>
  <text x="150" y="322" text-anchor="middle" font-family="PingFang SC, Helvetica, Arial, sans-serif" font-size="46" font-weight="700" fill="#ffffff" letter-spacing="14">三体</text>
  <text x="150" y="358" text-anchor="middle" font-family="PingFang SC, Helvetica, Arial, sans-serif" font-size="18" fill="#bae6fd" letter-spacing="6">刘慈欣</text>
</svg>`;

// 标准 2:3 书封（400×600），顶部和底部均有文字，便于观察缩略图裁切
const OTHER_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs>
    <linearGradient id="g2" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#7f1d1d"/>
      <stop offset="100%" stop-color="#f59e0b"/>
    </linearGradient>
  </defs>
  <rect width="400" height="600" fill="url(#g2)"/>
  <rect x="24" y="24" width="352" height="552" fill="none" stroke="#fde68a" stroke-width="3"/>
  <text x="200" y="76" text-anchor="middle" font-family="PingFang SC, Helvetica, Arial, sans-serif" font-size="22" fill="#fde68a">刘慈欣科幻作品</text>
  <circle cx="200" cy="280" r="92" fill="none" stroke="#fff7ed" stroke-width="4"/>
  <path d="M200 190 L224 256 L294 256 L238 298 L258 366 L200 324 L142 366 L162 298 L106 256 L176 256 Z" fill="#fff7ed"/>
  <text x="200" y="470" text-anchor="middle" font-family="PingFang SC, Helvetica, Arial, sans-serif" font-size="56" font-weight="700" fill="#ffffff" letter-spacing="8">球状闪电</text>
  <text x="200" y="540" text-anchor="middle" font-family="PingFang SC, Helvetica, Arial, sans-serif" font-size="20" fill="#fde68a">北京十月文艺出版社</text>
</svg>`;

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function ok(res, data) {
  json(res, 200, { success: true, data });
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  console.log(`[mock] ${req.method} ${p}${url.search}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    });
    return res.end();
  }

  // 静态资源
  if (p === '/covers/santi.svg') {
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    return res.end(COVER_SVG);
  }
  if (p === '/covers/other.svg') {
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    return res.end(OTHER_SVG);
  }
  if (p.startsWith('/covers/')) {
    res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
    return res.end('not found');
  }
  if (p.startsWith('/tts/audio/')) {
    res.writeHead(200, {
      'Content-Type': 'audio/wav',
      'Content-Length': WAV.length,
      'Access-Control-Allow-Origin': '*',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    return res.end(WAV);
  }

  if (!p.startsWith('/api')) {
    res.writeHead(404);
    return res.end('not found');
  }
  const api = p.slice(4); // 去掉 /api

  if (api === '/auth/me' && req.method === 'GET') return ok(res, USER);
  if (api === '/auth/login' && req.method === 'POST') {
    await readBody(req);
    return ok(res, { token: 'mock-token', user: USER });
  }

  if (api === '/books' && req.method === 'GET') {
    return ok(res, {
      books: BOOKS,
      total: BOOKS.length,
      page: 1,
      limit: 200,
      totalPages: 1,
      stats: { total: BOOKS.length, unread: BOOKS.length, reading: 0, completed: 0 },
    });
  }

  let m = api.match(/^\/books\/([^/]+)$/);
  if (m && req.method === 'GET') {
    const book = BOOKS.find((b) => b.id === decodeURIComponent(m[1]));
    return book ? ok(res, book) : json(res, 404, { success: false, error: 'not found' });
  }

  m = api.match(/^\/books\/([^/]+)\/chapters$/);
  if (m && req.method === 'GET') return ok(res, CHAPTERS);

  m = api.match(/^\/books\/([^/]+)\/paragraphs$/);
  if (m && req.method === 'GET') {
    return ok(res, { title: CHAPTERS[0].title, paragraphs: PARAGRAPHS });
  }

  m = api.match(/^\/books\/([^/]+)\/last-read$/);
  if (m && req.method === 'GET') return ok(res, null);
  if (m && req.method === 'POST') {
    const body = await readBody(req);
    return ok(res, { ...body, updatedAt: new Date().toISOString() });
  }

  if (api === '/tts/providers') {
    return ok(res, {
      providers: [{ name: 'edge', enabled: true, status: 'ok', configured: true }],
      default: 'edge',
    });
  }
  if (api === '/tts/voices') {
    return ok(res, [
      { id: 'zh-CN-YunyangNeural', name: '云扬', language: 'zh-CN', gender: 'Male' },
      { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', language: 'zh-CN', gender: 'Female' },
    ]);
  }
  if (api === '/tts/synthesize' && req.method === 'POST') {
    await readBody(req);
    return ok(res, {
      url: '/tts/audio/sample.wav',
      contentHash: 'mockhash',
      provider: 'edge',
      voice: 'zh-CN-YunyangNeural',
      bytes: WAV.length,
      cached: false,
    });
  }
  if (api === '/tts/progress') {
    if (req.method === 'POST') {
      const body = await readBody(req);
      return ok(res, { ...body, updatedAt: new Date().toISOString() });
    }
    return ok(res, null);
  }

  // 其它接口兜底：空成功，避免页面因未 mock 的辅助请求报错
  if (req.method === 'POST' || req.method === 'PUT') await readBody(req);
  return ok(res, null);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock] listening on http://localhost:${PORT}`);
});
