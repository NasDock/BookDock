/**
 * TtsStreamGateway — `/ws/tts` WebSocket gateway for real-time TTS.
 *
 * Responsibilities:
 *  - Authenticate the browser/mobile/HM client via JWT (`?token=` query or
 *    `Authorization: Bearer`).
 *  - Maintain one upstream WebSocket connection to the Python tts-service
 *    (`{TTS_SERVICE_URL}/ws/tts`) per client connection.
 *  - Forward JSON control messages and binary audio frames in both
 *    directions (PCM s16le mono 24kHz, or self-contained MP3 segments).
 *  - Record streaming TTS usage per user when a job ends.
 *
 * The gateway is intentionally transport-only; synthesis/caching live in
 * the Python service, while the existing REST `/api/tts/synthesize` path is
 * kept intact for fallback / offline paragraph caching.
 */
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server as HttpServer } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { TtsService } from './tts.service';

const MAX_TEXT_LENGTH = 10000;
const WS_PATH = '/ws/tts';

interface StreamJobState {
  id: string;
  format: 'pcm' | 'mp3-segments';
  bytes: number;
}

@Injectable()
export class TtsStreamGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TtsStreamGateway.name);
  private wss: WebSocketServer | null = null;
  private httpServer: HttpServer | null = null;
  private upgradeHandler: ((req: IncomingMessage, socket: Duplex, head: Buffer) => void) | null = null;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly ttsService: TtsService,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.adapterHost.httpAdapter?.getHttpServer?.() as HttpServer | undefined;
    if (!server) {
      this.logger.warn('HTTP server not available; WebSocket TTS gateway disabled');
      return;
    }
    this.httpServer = server;
    this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 256 * 1024 });

    this.upgradeHandler = (req, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(req.url || '/', 'http://localhost').pathname;
      } catch {
        return;
      }
      if (pathname !== WS_PATH && pathname !== `/api${WS_PATH}`) {
        return;
      }
      this.handleUpgrade(req, socket, head).catch((err) => {
        this.logger.warn(`WS upgrade failed: ${(err as Error).message}`);
        this.rejectUpgrade(socket, 500, 'Internal Server Error');
      });
    };
    server.on('upgrade', this.upgradeHandler);
    this.logger.log(`TTS WebSocket gateway listening on ${WS_PATH}`);
  }

  onModuleDestroy(): void {
    if (this.httpServer && this.upgradeHandler) {
      this.httpServer.off('upgrade', this.upgradeHandler);
    }
    this.wss?.close();
    this.wss = null;
    this.httpServer = null;
    this.upgradeHandler = null;
  }

  private rejectUpgrade(socket: Duplex, status: number, statusText: string): void {
    try {
      socket.write(
        `HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
    } catch {
      /* ignore */
    }
    socket.destroy();
  }

  private async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const url = new URL(req.url || '/', 'http://localhost');
    let token = url.searchParams.get('token') || '';
    const authHeader = req.headers.authorization;
    if (!token && authHeader?.startsWith('Bearer ')) {
      token = authHeader.slice('Bearer '.length).trim();
    }
    if (!token) {
      this.rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    let userId: string | undefined;
    try {
      const payload = await this.jwtService.verifyAsync<{ sub?: string; id?: string }>(token, {
        secret: this.configService.get<string>('app.jwtSecret'),
      });
      userId = payload.sub || payload.id;
    } catch {
      userId = undefined;
    }
    if (!userId) {
      this.rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    this.wss?.handleUpgrade(req, socket, head, (client) => {
      this.handleConnection(client, userId as string);
    });
  }

  private backendUrl(): string {
    const raw =
      this.configService.get<string>('app.ttsServiceUrl') ||
      process.env.TTS_SERVICE_URL ||
      'http://localhost:5001';
    const base = raw.replace(/\/+$/, '').replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    return `${base}/ws/tts`;
  }

  private handleConnection(client: WebSocket, userId: string): void {
    const backendUrl = this.backendUrl();
    const backend = new WebSocket(backendUrl);
    let backendOpen = false;
    let closed = false;
    let job: StreamJobState | null = null;
    const pendingFromClient: string[] = [];

    const closeBoth = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      try {
        if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
          client.close(code, reason.slice(0, 120));
        }
      } catch {
        /* ignore */
      }
      try {
        if (backend.readyState === WebSocket.OPEN || backend.readyState === WebSocket.CONNECTING) {
          backend.close(1000, 'client closed');
        }
      } catch {
        /* ignore */
      }
    };

    const sendToClient = (payload: string) => {
      if (closed || client.readyState !== WebSocket.OPEN) return;
      try {
        client.send(payload);
      } catch {
        /* ignore */
      }
    };

    const sendError = (id: string | undefined, message: string) => {
      sendToClient(JSON.stringify({ type: 'error', id, message }));
    };

    const forwardToBackend = (payload: string) => {
      if (closed) return;
      if (backend.readyState === WebSocket.OPEN) {
        backend.send(payload);
      } else if (backend.readyState === WebSocket.CONNECTING) {
        pendingFromClient.push(payload);
      } else {
        sendError(job?.id, 'TTS service unavailable');
      }
    };

    client.on('message', (raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      if (isBinary) return; // clients only send JSON control messages
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        sendError(undefined, 'invalid JSON message');
        return;
      }
      if (msg.type === 'start') {
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        const id = String(msg.id || 'job');
        if (!text) {
          sendError(id, 'text is empty');
          return;
        }
        if (text.length > MAX_TEXT_LENGTH) {
          sendError(id, `text too long (${text.length} > ${MAX_TEXT_LENGTH})`);
          return;
        }
        job = {
          id,
          format: msg.format === 'mp3-segments' ? 'mp3-segments' : 'pcm',
          bytes: 0,
        };
        forwardToBackend(JSON.stringify({ ...msg, type: 'start', id, text }));
        return;
      }
      if (msg.type === 'cancel') {
        forwardToBackend(JSON.stringify(msg));
        return;
      }
      // Pass through any other control messages for forward compatibility.
      forwardToBackend(raw.toString());
    });

    backend.on('open', () => {
      backendOpen = true;
      while (pendingFromClient.length > 0 && backend.readyState === WebSocket.OPEN) {
        const payload = pendingFromClient.shift() as string;
        backend.send(payload);
      }
    });

    backend.on('message', (data: Buffer, isBinary: boolean) => {
      if (closed) return;
      if (isBinary) {
        if (job) job.bytes += data.byteLength;
        if (client.readyState === WebSocket.OPEN) {
          try {
            client.send(data, { binary: true });
          } catch {
            /* ignore */
          }
        }
        return;
      }
      const text = data.toString();
      let parsed: any = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* forward raw text */
      }
      if (parsed?.type === 'end') {
        const bytes = typeof parsed.bytes === 'number' ? parsed.bytes : (job?.bytes ?? 0);
        if (job) {
          const fmt = parsed.format === 'mp3-segments' ? 'mp3-segments' : job.format;
          this.recordUsage(userId, job.id, fmt, bytes);
        }
        job = null;
      } else if (parsed?.type === 'cancelled' || parsed?.type === 'error') {
        if (!parsed?.id || parsed.id === job?.id) job = null;
      }
      sendToClient(text);
    });

    backend.on('error', (err) => {
      this.logger.warn(`TTS backend WS error (${backendUrl}): ${err.message}`);
      sendError(job?.id, 'TTS service unavailable');
      closeBoth(1011, 'backend error');
    });

    backend.on('close', (code, reason) => {
      if (closed) return;
      backendOpen = false;
      this.logger.debug(`TTS backend closed: ${code} ${reason.toString()}`);
      closeBoth(1000, 'backend closed');
    });

    client.on('error', () => {
      closeBoth(1011, 'client error');
    });

    client.on('close', () => {
      closed = true;
      try {
        if (backend.readyState === WebSocket.OPEN || backend.readyState === WebSocket.CONNECTING) {
          backend.close(1000, 'client closed');
        }
      } catch {
        /* ignore */
      }
      job = null;
    });

    // If the backend never opens, fail fast so clients can fall back.
    const openTimer = setTimeout(() => {
      if (!backendOpen && !closed) {
        sendError(job?.id, 'TTS service unavailable');
        closeBoth(1011, 'backend connect timeout');
      }
    }, 10000);
    backend.once('open', () => clearTimeout(openTimer));
    backend.once('close', () => clearTimeout(openTimer));
  }

  private recordUsage(userId: string, jobId: string, format: 'pcm' | 'mp3-segments', bytes: number): void {
    if (bytes <= 0) return;
    // PCM: s16le mono 24kHz → 48000 bytes/sec.
    // MP3 segments (Edge 48kbps CBR) → 6000 bytes/sec.
    const seconds = format === 'pcm' ? bytes / 48000 : bytes / 6000;
    void this.ttsService
      .recordStreamingUsage(userId, seconds)
      .catch((err) => this.logger.warn(`record usage failed (${jobId}): ${(err as Error).message}`));
  }
}
