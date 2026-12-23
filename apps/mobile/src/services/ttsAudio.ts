/**
 * TTS Audio Service — Shared audio synthesis logic for TTSScreen and MiniPlayer.
 */

import { getApiClient, Paragraph } from "@bookdock/api-client";
import { DEFAULT_TTS_VOICE_ID } from "@bookdock/tts";
import TrackPlayer from "react-native-track-player";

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
