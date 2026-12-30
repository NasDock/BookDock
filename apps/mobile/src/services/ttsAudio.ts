/**
 * TTS Audio Service — Shared audio synthesis logic for TTSScreen and MiniPlayer.
 */

import { getApiClient, Paragraph } from "@bookdock/api-client";
import { DEFAULT_TTS_VOICE_ID } from "@bookdock/tts";
import TrackPlayer from "react-native-track-player";
import * as FileSystem from 'expo-file-system';

const TTS_CHUNK_MAX = 2500;

function splitForTts(text: string, maxLen: number): string[] {
  if (!text) return [];
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxLen, text.length);
    if (end < text.length) {
      const breakChars = ["，", "。", "！", "？", "；", "、", " ", "\n"];
      let found = false;
      for (let i = end - 1; i > start; i--) {
        if (breakChars.includes(text[i])) {
          end = i + 1;
          found = true;
          break;
        }
      }
      if (!found) {
        for (let i = end - 1; i > start; i--) {
          if (/[a-zA-Z0-9]/.test(text[i])) {
            end = i + 1;
            found = true;
            break;
          }
        }
      }
      if (!found) end = start + maxLen;
    }
    chunks.push(text.slice(start, end).trim());
    start = end;
  }
  return chunks;
}

function resolveAudioUrl(
  url: string,
  apiClient: ReturnType<typeof getApiClient>,
) {
  if (url.startsWith("http")) return url;
  return `${apiClient.serverBaseURL}${url}`;
}

const prefetchedCache = new Map<string, string>();

/** 音色为空时回退到默认音色（云扬），避免服务端兜底成其他音色。 */
function normalizeVoiceId(voiceId?: string) {
  return (voiceId || "").trim() || DEFAULT_TTS_VOICE_ID;
}

/** 预取缓存按 provider + 音色 + 段落分块隔离，切换音色后不会误用旧音色音频。 */
function prefetchKey(provider: string, voiceId: string, chunkParaId: string) {
  return `${provider}|${voiceId}|${chunkParaId}`;
}

export function clearPrefetchCache() {
  prefetchedCache.clear();
}

export async function prefetchParagraph(
  bookId: string,
  paragraph: Paragraph,
  provider: string,
  voiceId: string,
) {
  const voice = normalizeVoiceId(voiceId);
  const chunks = splitForTts(paragraph.text, TTS_CHUNK_MAX);
  const apiClient = getApiClient();
  try {
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const chunkParaId = chunks.length > 1 ? `${paragraph.id}#${i}` : paragraph.id;
      const key = prefetchKey(provider, voice, chunkParaId);
      if (prefetchedCache.has(key)) continue;
      const r = await apiClient.synthesizeParagraph({
        bookId,
        paragraphId: chunkParaId,
        text: chunk,
        provider,
        voice,
      });
      if (r.success && r.data) {
        prefetchedCache.set(
          key,
          resolveAudioUrl(r.data.url, apiClient),
        );
      }
    }
  } catch {
    /* ignore prefetch errors */
  }
}

export async function synthesizeParagraphAudio(
  bookId: string,
  paragraph: Paragraph,
  provider: string,
  voiceId: string,
): Promise<string[]> {
  const voice = normalizeVoiceId(voiceId);
  const chunks = splitForTts(paragraph.text, TTS_CHUNK_MAX);
  const apiClient = getApiClient();
  const uris: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const chunkParaId = chunks.length > 1 ? `${paragraph.id}#${i}` : paragraph.id;
    const key = prefetchKey(provider, voice, chunkParaId);
    let uri = prefetchedCache.get(key);
    if (!uri) {
      const r = await apiClient.synthesizeParagraph({
        bookId,
        paragraphId: chunkParaId,
        text: chunk,
        provider,
        voice,
      });
      if (!r.success || !r.data)
        throw new Error(r.error || "synthesize failed");
      uri = resolveAudioUrl(r.data.url, apiClient);
      prefetchedCache.set(key, uri);
    }
    uris.push(uri);
  }
  return uris;
}

export async function playParagraphAudio(
  uris: string[],
  trackMeta: { id: string; title: string; artist: string; artwork?: string },
  startOffsetMs = 0,
) {
  const tracks = uris.map((uri, i) => ({
    id: `${trackMeta.id}-${i}`,
    url: uri,
    title: trackMeta.title,
    artist: trackMeta.artist,
    artwork: trackMeta.artwork,
    duration: 0,
  }));

  await TrackPlayer.reset();
  await TrackPlayer.add(tracks);
  if (startOffsetMs > 0) {
    await TrackPlayer.seekTo(startOffsetMs / 1000);
  }
  await TrackPlayer.play();
}

// ─── Real-time WebSocket streaming (mp3-segments mode) ─────────────────────
// React Native has no Web Audio API for raw PCM playback, so mobile uses the
// same `/ws/tts` WebSocket gateway with `format: "mp3-segments"`: the server
// synthesizes sentence-sized segments and pushes each as a complete MP3, which
// we persist to cache and append to the TrackPlayer queue immediately.

const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += BASE64_CHARS[b0 >> 2];
    out += BASE64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? BASE64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? BASE64_CHARS[b2 & 63] : "=";
  }
  return out;
}

let activeStream: { stop: () => void } | null = null;

/** 中止当前正在接收的流式段落（切段/停止/换音色前调用）。 */
export function stopActiveTtsStream(): void {
  const s = activeStream;
  activeStream = null;
  try {
    s?.stop();
  } catch {
    /* ignore */
  }
}

export function isTtsStreamCancelled(err: unknown): boolean {
  return (err as Error)?.message === "TTS_STREAM_CANCELLED";
}

export interface StreamTrackMeta {
  id: string;
  title: string;
  artist: string;
  artwork?: string;
}

/**
 * 通过 WebSocket 流式播放一个段落：首段 MP3 到达即开始播放，后续分段
 * 在后台继续写入缓存并追加到 TrackPlayer 队列。
 * Promise 在首段开始播放时 resolve。
 */
export function playParagraphStreaming(
  bookId: string,
  paragraph: Paragraph,
  provider: string,
  voiceId: string,
  trackMeta: StreamTrackMeta,
  startOffsetMs = 0,
): Promise<void> {
  stopActiveTtsStream();
  const apiClient = getApiClient();
  const base = apiClient.serverBaseURL
    .replace(/\/+$/, "")
    .replace(/^http:/i, "ws:")
    .replace(/^https:/i, "wss:");
  const token = apiClient.getToken?.() || "";
  const url = `${base}/ws/tts?token=${encodeURIComponent(token)}`;
  const voice = normalizeVoiceId(voiceId);
  const paraId = paragraph.id || `m-${Date.now()}`;
  const dir = `${FileSystem.cacheDirectory || ""}tts-stream/`;

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let stopped = false;
    let firstPlayed = false;
    let skippedMs = 0;
    const wantOffsetMs = Math.max(0, startOffsetMs);
    let pendingMeta: { seq: number; total?: number } | null = null;
    let fileChain: Promise<void> = Promise.resolve();
    let dirReady: Promise<void> | null = null;
    let ws: WebSocket;

    const ensureDir = () => {
      if (!dirReady) {
        dirReady = (async () => {
          const info = await FileSystem.getInfoAsync(dir);
          if (!info.exists) {
            await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
          }
        })();
      }
      return dirReady;
    };

    const cleanup = () => {
      try {
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.onopen = null;
        ws.close();
      } catch {
        /* ignore */
      }
      if (activeStream === handle) activeStream = null;
    };
    const handle = {
      stop: () => {
        if (stopped) return;
        stopped = true;
        cleanup();
        if (!settled) {
          settled = true;
          reject(new Error("TTS_STREAM_CANCELLED"));
        }
      },
    };
    const failBeforeStart = (err: Error) => {
      if (settled || stopped) return;
      settled = true;
      cleanup();
      reject(err);
    };

    try {
      ws = new WebSocket(url);
    } catch (e) {
      reject(new Error(`无法连接实时语音服务: ${(e as Error).message}`));
      return;
    }
    activeStream = handle;
    ws.binaryType = "arraybuffer";

    ws.onopen = () => {
      try {
        ws.send(
          JSON.stringify({
            type: "start",
            id: `m${Date.now()}`,
            text: paragraph.text,
            provider: provider || "edge",
            voice,
            rate: 1,
            pitch: 1,
            volume: 1,
            format: "mp3-segments",
          }),
        );
      } catch (e) {
        failBeforeStart(e as Error);
      }
    };

    ws.onerror = () => {
      if (!settled) failBeforeStart(new Error("实时语音连接失败"));
    };
    ws.onclose = () => {
      if (!settled) failBeforeStart(new Error("实时语音连接已关闭"));
      else if (activeStream === handle) activeStream = null;
    };
    ws.onmessage = (ev: any) => {
      if (stopped) return;
      const data = ev?.data;
      if (typeof data === "string") {
        let msg: any;
        try {
          msg = JSON.parse(data);
        } catch {
          return;
        }
        if (msg.type === "segment") {
          pendingMeta = msg;
          return;
        }
        if (msg.type === "end" || msg.type === "cancelled") {
          cleanup();
          return;
        }
        if (msg.type === "error") {
          const err = new Error(msg.message || "实时语音合成失败");
          if (!settled) failBeforeStart(err);
          else console.warn("[ttsAudio] stream error:", err.message);
        }
        return;
      }
      const meta = pendingMeta;
      pendingMeta = null;
      if (!meta) return;
      const rawData = data;
      fileChain = fileChain
        .then(async () => {
          if (stopped) return;
          const buf: ArrayBuffer =
            rawData instanceof ArrayBuffer
              ? rawData
              : await (rawData as Blob).arrayBuffer();
          // Edge TTS 为 48kbps CBR MP3：6000 bytes/秒，用于把续播偏移映射到分段。
          const segMs = buf.byteLength / 6;
          let startAtSec = 0;
          if (!firstPlayed && wantOffsetMs > 0) {
            if (skippedMs + segMs <= wantOffsetMs) {
              skippedMs += segMs;
              return; // 该分段完全位于续播位置之前，跳过
            }
            startAtSec = Math.max(0, (wantOffsetMs - skippedMs) / 1000);
          }
          await ensureDir();
          const file = `${dir}${paraId}-${meta.seq}.mp3`;
          await FileSystem.writeAsStringAsync(file, arrayBufferToBase64(buf), {
            encoding: FileSystem.EncodingType.Base64,
          });
          const uri = file.startsWith("file://") ? file : `file://${file}`;
          await TrackPlayer.add({
            id: `${paraId}-seg-${meta.seq}`,
            url: uri,
            title: trackMeta.title,
            artist: trackMeta.artist,
            artwork: trackMeta.artwork,
            duration: 0,
          });
          if (!firstPlayed && !stopped) {
            firstPlayed = true;
            if (startAtSec > 0) {
              try {
                await TrackPlayer.seekTo(startAtSec);
              } catch {
                /* ignore seek errors */
              }
            }
            await TrackPlayer.play();
            if (!settled) {
              settled = true;
              resolve();
            }
          }
        })
        .catch((err) => {
          if (!settled) failBeforeStart(err as Error);
          else console.warn("[ttsAudio] append segment failed:", err);
        });
    };
  });
}

/** 流式播放段落；WebSocket 不可用/失败时自动回退到 REST 整段合成。 */
export async function playParagraphStreamingWithFallback(
  bookId: string,
  paragraph: Paragraph,
  provider: string,
  voiceId: string,
  trackMeta: StreamTrackMeta,
  startOffsetMs = 0,
): Promise<void> {
  try {
    await TrackPlayer.reset();
    await playParagraphStreaming(
      bookId,
      paragraph,
      provider,
      voiceId,
      trackMeta,
      startOffsetMs,
    );
  } catch (err) {
    if (isTtsStreamCancelled(err)) throw err;
    console.warn(
      "[ttsAudio] realtime stream failed, falling back to REST:",
      (err as Error)?.message,
    );
    const uris = await synthesizeParagraphAudio(
      bookId,
      paragraph,
      provider,
      voiceId,
    );
    await playParagraphAudio(uris, trackMeta, startOffsetMs);
  }
}
