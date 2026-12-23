'use strict';

/**
 * 回归测试：/tts/synthesize 未传音色或传空字符串时，回退到默认普通话音色云扬，
 * 而不是英文女声 en-US-AriaNeural（曾导致移动端听书跨段落音色混乱）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { TtsService } = require('../dist/modules/tts/tts.service.js');

function startMockTts(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => handler(req, res, Buffer.concat(chunks)));
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function createService(url) {
  const config = {
    get: (key) => {
      if (key === 'app.ttsServiceUrl') return url;
      if (key === 'app.ttsAudioCacheDir') return `/tmp/bookdock-tts-default-voice-${process.pid}`;
      return undefined;
    },
  };
  const svc = new TtsService({}, config);
  svc.logger.debug = () => {};
  svc.logger.warn = () => {};
  svc.logger.error = () => {};
  return svc;
}

test('空音色请求回退为 zh-CN-YunyangNeural 并透传给 tts-service', async () => {
  const received = [];
  const mock = await startMockTts((req, res, body) => {
    if (req.url === '/synthesize') {
      received.push(JSON.parse(body.toString('utf8')));
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      res.end(Buffer.from([0x49, 0x44, 0x33, 0x01]));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const svc = createService(mock.url);
    const r1 = await svc.synthesizeParagraph('u1', {
      text: `空音色测试-${Date.now()}-a`,
      provider: 'edge',
    });
    assert.equal(r1.voice, 'zh-CN-YunyangNeural');
    assert.equal(received[0].voice, 'zh-CN-YunyangNeural');

    const r2 = await svc.synthesizeParagraph('u1', {
      text: `空白音色测试-${Date.now()}-b`,
      provider: 'edge',
      voice: '   ',
    });
    assert.equal(r2.voice, 'zh-CN-YunyangNeural');
    assert.equal(received[1].voice, 'zh-CN-YunyangNeural');
  } finally {
    await mock.close();
  }
});

test('显式指定音色时保持原音色不被默认值覆盖', async () => {
  const received = [];
  const mock = await startMockTts((req, res, body) => {
    if (req.url === '/synthesize') {
      received.push(JSON.parse(body.toString('utf8')));
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      res.end(Buffer.from([0x49, 0x44, 0x33, 0x02]));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const svc = createService(mock.url);
    const r = await svc.synthesizeParagraph('u1', {
      text: `指定音色测试-${Date.now()}`,
      provider: 'edge',
      voice: 'zh-CN-XiaoxiaoNeural',
    });
    assert.equal(r.voice, 'zh-CN-XiaoxiaoNeural');
    assert.equal(received[0].voice, 'zh-CN-XiaoxiaoNeural');
  } finally {
    await mock.close();
  }
});
