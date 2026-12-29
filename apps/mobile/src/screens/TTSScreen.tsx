/**
 * TTSScreen — Mobile TTS audiobook reader with background playback.
 *
 *  - Paragraph-by-paragraph audio reading via react-native-track-player
 *  - Two view modes: "controls" (cover + playback controls) and "content" (paragraph list)
 *  - Tap cover to toggle between modes (like music player cover/lyrics switch)
 *  - Background playback with notification controls
 *  - Mini player mode triggered by down-arrow in header
 */

import {
  getApiClient,
  Paragraph,
  TTSProvider,
  TTSVoice,
  TtsProgressRecord,
} from "@bookdock/api-client";
import { DEFAULT_TTS_VOICE_ID, pickDefaultVoiceId } from "@bookdock/tts";
import { Ionicons } from "@expo/vector-icons";
import { RouteProp, useIsFocused, useNavigation, useRoute } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Dimensions,
  FlatList,
  Image,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import TrackPlayer, {
  Capability,
  Event,
  State,
  usePlaybackState,
  useProgress,
} from "react-native-track-player";
import type { RootStackParamList } from "../navigation/types";
import { getCoverImageUrl } from "../services/api";
import { clearPrefetchCache } from "../services/ttsAudio";
import { useTtsPlayEvent } from "../hooks/usePlayEventTracking";
import { useTTSStore, useThemeStore } from "../stores";
import {
  borderRadius,
  fontSizes,
  getTtsOnPrimary,
  getTtsTheme,
  spacing,
} from "../utils/theme";

type TTSScreenRouteProp = RouteProp<RootStackParamList, "TTSScreen">;

const providerLabel = (name: string) => {
  if (name === "edge") return "Edge";
  if (name === "mi") return "小米";
  return name;
};

/**
 * Format voice name for display.
 *
 * The TTS backend (tts-service) already converts verbose Edge TTS
 * FriendlyName strings like
 *   "Microsoft Server Speech Text to Speech Voice (zh-CN, XiaoxiaoNeural)"
 * into short labels like "晓晓·陆" before returning the voice list.
 * So in the common case we just return `voice.name` as-is.
 *
 * This helper only handles the fallback (e.g. cached older responses,
 * or non-Edge providers that don't pre-translate): truncate overly
 * long names so the picker stays readable.
 */
function formatVoiceName(voice: TTSVoice, _providerName: string): string {
  const name = voice.name || "";
  if (!name) return "默认";
  if (name.length > 20) {
    return name.slice(0, 18) + "...";
  }
  return name;
}

const TTS_CHUNK_MAX = 2500;

function splitForTts(text: string, maxLen: number): string[] {
  if (!text) return [];
  if (text.length <= maxLen) return [text];
  const sentenceEnd = /(?<=[.!?。！？；;])\s*/g;
  const sentences = text.split(sentenceEnd).filter(Boolean);
  const out: string[] = [];
  let buf = "";
  for (const s of sentences) {
    if (s.length > maxLen) {
      if (buf) {
        out.push(buf);
        buf = "";
      }
      let rest = s;
      while (rest.length > maxLen) {
        let cutAt = rest.lastIndexOf(" ", maxLen);
        if (cutAt <= 0) cutAt = maxLen;
        out.push(rest.slice(0, cutAt));
        rest = rest.slice(cutAt).trimStart();
      }
      if (rest) buf = rest;
      continue;
    }
    if ((buf + " " + s).trim().length > maxLen) {
      if (buf) out.push(buf);
      buf = s;
    } else {
      buf = buf ? buf + " " + s : s;
    }
  }
  if (buf) out.push(buf);
  return out;
}

/**
 * 取「上次听书位置」：全书所有章节里 updatedAt 最新的一条进度。
 * 后端 GET /tts/progress?bookId=xxx（不带 chapterIndex）返回该书全部章节记录。
 */
async function fetchLastTtsProgress(
  apiClient: ReturnType<typeof getApiClient>,
  bookId: string,
): Promise<TtsProgressRecord | null> {
  try {
    const prog = await apiClient.getTtsProgress(bookId);
    if (!prog.success || !prog.data) return null;
    const list = Array.isArray(prog.data) ? prog.data : [prog.data];
    let latest: TtsProgressRecord | null = null;
    let latestMs = -1;
    for (const rec of list) {
      const parsed = rec.updatedAt ? Date.parse(rec.updatedAt) : 0;
      const ms = Number.isNaN(parsed) ? 0 : parsed;
      if (ms >= latestMs) {
        latestMs = ms;
        latest = rec;
      }
    }
    return latest;
  } catch {
    return null;
  }
}

/** 当前音色是否在可用列表内；列表为空（接口失败/未加载）时保留当前音色。 */
function resolveVoiceId(current: string, voices: TTSVoice[]): string {
  if (current && (voices.length === 0 || voices.some((v) => v.id === current))) {
    return current;
  }
  return pickDefaultVoiceId(voices);
}

function toVoiceObject(voiceId: string, voices: TTSVoice[]): TTSVoice | null {
  if (!voiceId) return null;
  return (
    voices.find((v) => v.id === voiceId) || {
      id: voiceId,
      name: voiceId,
      language: "zh-CN",
      gender: "",
    }
  );
}

function prefetchCacheKey(provider: string, voiceId: string, chunkParaId: string) {
  return `${provider}|${voiceId}|${chunkParaId}`;
}

export function TTSScreen() {
  const navigation = useNavigation();
  const route = useRoute<TTSScreenRouteProp>();
  const { book, source, currentChapter } = route.params;

  // 听书播放器明暗跟随全局「外观」主题（浅色 / 深色 / 跟随系统）
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTtsTheme(actualTheme === "dark");
  const onPrimary = getTtsOnPrimary(theme);
  const ttsStore = useTTSStore();

  // Derived state from store (single source of truth)
  const paragraphs = ttsStore.paragraphs;
  const chapterTitle = ttsStore.chapterTitle;
  const chapterIndex = ttsStore.chapterIndex;
  const currentParagraph = ttsStore.currentParagraph;

  // Local setters for chapter data (since these come from API, not store)
  const setParagraphs = useCallback(
    (p: Paragraph[]) => ttsStore.setParagraphs(p),
    [ttsStore],
  );
  const setChapterTitle = useCallback(
    (t: string) => ttsStore.setChapterTitle(t),
    [ttsStore],
  );
  const setChapterIndex = useCallback(
    (i: number) => ttsStore.setChapterIndex(i),
    [ttsStore],
  );

  // ── Local UI state ──────────────────────────────────────────────────
  const [chapters, setChapters] = useState<{ title: string; index: number }[]>(
    [],
  );
  const chaptersRef = useRef<{ title: string; index: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // ── TTS state ────────────────────────────────────────────────────────
  const [providers, setProviders] = useState<TTSProvider[]>([]);
  const [voices, setVoices] = useState<TTSVoice[]>([]);
  const [provider, setProvider] = useState<string>(
    ttsStore.selectedProvider || "edge",
  );
  const [voiceId, setVoiceId] = useState<string>(
    ttsStore.selectedVoice?.id || "",
  );
  const [showSettings, setShowSettings] = useState(false);
  const [showTTSConfig, setShowTTSConfig] = useState(false);
  const [showChapterPicker, setShowChapterPicker] = useState(false);
  const [showSpeedPicker, setShowSpeedPicker] = useState(false);
  const [showTimerPicker, setShowTimerPicker] = useState(false);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepRemaining, setSleepRemaining] = useState(0);

  // View mode: 'controls' = cover + controls, 'content' = paragraph list
  const [viewMode, setViewMode] = useState<"controls" | "content">("controls");

  // Screen width for responsive layout
  const [screenWidth, setScreenWidth] = useState(
    Dimensions.get("window").width,
  );
  const isWideScreen = screenWidth > 600;

  useEffect(() => {
    const subscription = Dimensions.addEventListener("change", ({ window }) => {
      setScreenWidth(window.width);
    });
    return () => subscription?.remove();
  }, []);

  // RNTP progress
  const playbackState = usePlaybackState();
  const progress = useProgress();

  // Use ttsStore state for UI to avoid flicker during paragraph transitions
  const isPlaying = ttsStore.state === "playing";
  const isPaused = ttsStore.state === "paused";
  const annualProgressPct = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        ((chapterIndex +
          (ttsStore.totalParagraphs > 0
            ? (currentParagraph + 1) / ttsStore.totalParagraphs
            : 0)) /
          Math.max(1, chapters.length)) *
          100,
      ),
    ),
  );
  useTtsPlayEvent(book, isPlaying, isPaused, annualProgressPct);
  const isLoadingAudio =
    ttsStore.state === "loading" ||
    playbackState === State.Connecting ||
    playbackState === State.Buffering;

  const [paragraphProgress, setParagraphProgress] = useState(0);
  const [resumeOffsetMs, setResumeOffsetMs] = useState(0);

  const prefetchedRef = useRef<Map<string, string>>(new Map());
  // 音色 / 服务商以 ttsStore 为单一数据源，同时用 ref 保证异步回调总能读到最新值
  const providerRef = useRef(provider);
  const voiceIdRef = useRef(voiceId);
  const voicesRef = useRef<TTSVoice[]>([]);

  const applyVoicesList = useCallback((vs: TTSVoice[]) => {
    voicesRef.current = vs;
    setVoices(vs);
    useTTSStore.getState().setAvailableVoices(vs);
  }, []);

  /** 统一写入页面 state、ref 与全局 store，避免局部音色与 store 音色分叉。 */
  const applyTtsSelection = useCallback(
    (nextProvider: string, nextVoiceId: string, voiceList?: TTSVoice[]) => {
      const list = voiceList ?? voicesRef.current;
      const safeProvider = nextProvider || "edge";
      const safeVoiceId = resolveVoiceId(nextVoiceId, list);
      providerRef.current = safeProvider;
      voiceIdRef.current = safeVoiceId;
      setProvider(safeProvider);
      setVoiceId(safeVoiceId);
      const store = useTTSStore.getState();
      store.setSelectedProvider(safeProvider);
      const voiceObj = toVoiceObject(safeVoiceId, list);
      if (voiceObj) store.setSelectedVoice(voiceObj);
    },
    [],
  );
  const cancelledRef = useRef(false);
  const sleepTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const flatListRef = useRef<FlatList>(null);
  const paragraphRefs = useRef<Map<number, View>>(new Map());

  const styles = useMemo(() => createStyles(theme), [theme]);

  // 当前听书页是否处于聚焦状态：只有聚焦时才处理播放事件，
  // 避免与全局 mini 播放器的监听同时触发导致跳段重复/竞态。
  const isFocused = useIsFocused();
  const isFocusedRef = useRef(isFocused);
  useEffect(() => {
    isFocusedRef.current = isFocused;
  }, [isFocused]);

  // ── Setup TrackPlayer on mount ───────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    const initial = useTTSStore.getState();
    const sameActive =
      initial.currentBookId === book.id &&
      initial.paragraphs.length > 0 &&
      (initial.state === "playing" ||
        initial.state === "paused" ||
        initial.state === "loading");
    // 切到另一本书时先清空旧书播放状态（同步执行，避免和加载流程竞态）
    if (
      !sameActive &&
      initial.currentBookId &&
      initial.currentBookId !== book.id
    ) {
      initial.reset();
    }

    (async () => {
      try {
        await TrackPlayer.setupPlayer({
          autoHandleInterruptions: true,
        });
      } catch {
        // Player may already be set up
      }
      try {
        await TrackPlayer.updateOptions({
          capabilities: [
            Capability.Play,
            Capability.Pause,
            Capability.SkipToNext,
            Capability.SkipToPrevious,
            Capability.SeekTo,
            Capability.JumpForward,
            Capability.JumpBackward,
          ],
          compactCapabilities: [
            Capability.Play,
            Capability.Pause,
            Capability.SkipToNext,
            Capability.SkipToPrevious,
          ],
          progressUpdateEventInterval: 1,
        });
      } catch {
        // ignore option update errors
      }
      if (cancelled) return;
      // 同书正在播放/暂停时（从 mini 播放器返回）保留当前音频队列，不重置
      if (!sameActive) {
        try {
          await TrackPlayer.reset();
        } catch {
          // ignore reset errors
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [book.id]);

  // ── Load providers + voices + chapter content ──────────────────────
  useEffect(() => {
    let cancelled = false;

    // 从 mini 播放器返回：同一本书仍在播放/暂停中，沿用全局播放实例与 store 数据，
    // 只补充章节/服务商/音色等页面元数据，不重置 TrackPlayer、不重新加载章节。
    const existing = useTTSStore.getState();
    const isResumingExisting =
      existing.currentBookId === book.id &&
      existing.paragraphs.length > 0 &&
      (existing.state === "playing" ||
        existing.state === "paused" ||
        existing.state === "loading");
    if (isResumingExisting) {
      console.log("[TTSScreen] Resuming existing playback, skip reload");
      setLoading(false);
      setLoadError(null);
      existing.setCurrentBookData(book);
      if (existing.chapters.length > 0) {
        setChapters(existing.chapters);
        chaptersRef.current = existing.chapters;
      }
      if (existing.availableVoices.length > 0) {
        applyVoicesList(existing.availableVoices);
      }
      applyTtsSelection(
        existing.selectedProvider || providerRef.current || "edge",
        existing.selectedVoice?.id || voiceIdRef.current || DEFAULT_TTS_VOICE_ID,
        existing.availableVoices.length > 0
          ? existing.availableVoices
          : voicesRef.current,
      );

      (async () => {
        try {
          const apiClient = getApiClient();
          const provRes = await apiClient.getTtsProviders();
          if (cancelled) return;
          const ps = (provRes.success && provRes.data?.providers) || [];
          if (ps.length) setProviders(ps);
          if (existing.chapters.length === 0) {
            const chRes = await apiClient.getChapters(book.id);
            if (cancelled) return;
            if (chRes.success && chRes.data?.length) {
              setChapters(chRes.data);
              chaptersRef.current = chRes.data;
              existing.setChapters(chRes.data);
            }
          }
          const activeProvider =
            existing.selectedProvider || providerRef.current || "edge";
          const vRes = await apiClient.getVoices(activeProvider);
          if (cancelled) return;
          const vs = (vRes.success && vRes.data) || [];
          if (vs.length) {
            applyVoicesList(vs);
            applyTtsSelection(activeProvider, voiceIdRef.current || DEFAULT_TTS_VOICE_ID, vs);
          }
        } catch {
          // 元数据刷新失败不影响当前播放
        }
      })();

      return () => {
        cancelled = true;
      };
    }

    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const apiClient = getApiClient();
        console.log("[TTSScreen] Starting load, book.id:", book.id);

        // Save book data to store for mini player
        ttsStore.setCurrentBookData(book);

        // Providers
        const provRes = await apiClient.getTtsProviders();
        console.log("[TTSScreen] Providers response:", JSON.stringify(provRes));
        if (cancelled) return;
        const ps = (provRes.success && provRes.data?.providers) || [];
        setProviders(ps);
        const enabledNames = ps.filter((p) => p.enabled).map((p) => p.name);
        const finalProvider = enabledNames.includes(provider)
          ? provider
          : enabledNames[0] || "edge";
        console.log("[TTSScreen] Final provider:", finalProvider);
        providerRef.current = finalProvider;
        setProvider(finalProvider);

        // Voices
        const vRes = await apiClient.getVoices(finalProvider);
        console.log("[TTSScreen] Voices response:", JSON.stringify(vRes));
        if (cancelled) return;
        const vs = (vRes.success && vRes.data) || [];
        applyVoicesList(vs);
        // 默认音色优先云扬·陆(zh-CN-YunyangNeural)，不能直接取 vs[0]：
        // Edge 返回的音色列表里 zh-HK（粤语）排在最前面。
        const effectiveVoiceId = resolveVoiceId(voiceIdRef.current, vs);
        // 立刻同步到全局 store：迷你播放器等路径都从 store 读音色
        applyTtsSelection(finalProvider, effectiveVoiceId, vs);

        // Chapters
        console.log("[TTSScreen] Loading chapters for book:", book.id);
        const chRes = await apiClient.getChapters(book.id);
        console.log("[TTSScreen] Chapters response:", JSON.stringify(chRes));
        if (cancelled) return;
        if (!chRes.success || !chRes.data || chRes.data.length === 0) {
          console.log("[TTSScreen] No chapters found");
          setLoadError("本书暂无章节内容，请先解析章节。");
          return;
        }
        setChapters(chRes.data);
        chaptersRef.current = chRes.data;
        ttsStore.setChapters(chRes.data);

        // ── 决定听书起点 ────────────────────────────────────────────
        // 上次听书位置：全书所有章节里 updatedAt 最新的一条进度
        const lastRec = await fetchLastTtsProgress(apiClient, book.id);
        let startChapter = 0;
        let resume = false;
        if (
          source === "reader" &&
          currentChapter !== undefined &&
          currentChapter >= 0
        ) {
          // 从阅读页进入：以当前阅读章节为准；若它正好是上次听到一半的章则续听，否则从本章开头
          startChapter = currentChapter;
          if (lastRec && lastRec.chapterIndex === startChapter) {
            resume =
              (lastRec.paragraphIndex || 0) > 0 ||
              (lastRec.audioOffsetMs || 0) > 0;
          }
        } else if (
          lastRec &&
          lastRec.chapterIndex >= 0 &&
          lastRec.chapterIndex < chRes.data.length
        ) {
          // 从书籍详情页（及书城/迷你播放器）进入：跨章恢复上次听书位置
          startChapter = lastRec.chapterIndex;
          resume = true;
        }
        console.log(
          "[TTSScreen] Loading chapter",
          startChapter,
          "resume:",
          resume,
          "voice:",
          effectiveVoiceId,
          "provider:",
          finalProvider,
        );
        await loadChapter(startChapter, effectiveVoiceId, finalProvider, {
          skipEmpty: true,
          resume,
        });
      } catch (e) {
        console.error("[TTSScreen] Load error:", e);
        setLoadError((e as Error).message || "加载失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, source, currentChapter]);

  // ── Auto-open chapter picker if requested via route params ──────────
  useEffect(() => {
    if (route.params?.showChapterPicker && chapters.length > 0 && !loading) {
      setShowChapterPicker(true);
    }
  }, [route.params?.showChapterPicker, chapters.length, loading]);

  // ── Reload voices when provider changes ─────────────────────────────
  useEffect(() => {
    if (!provider) return;
    let cancelled = false;
    (async () => {
      try {
        const apiClient = getApiClient();
        const vRes = await apiClient.getVoices(provider);
        if (cancelled) return;
        const vs = (vRes.success && vRes.data) || [];
        applyVoicesList(vs);
        applyTtsSelection(
          provider,
          resolveVoiceId(voiceIdRef.current, vs),
          vs,
        );
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  // ── Sleep timer ──────────────────────────────────────────────────────

  // Update paragraph progress from RNTP progress
  useEffect(() => {
    if (progress.duration > 0) {
      setParagraphProgress(progress.position / progress.duration);
    }
  }, [progress.position, progress.duration]);

  useEffect(() => {
    if (sleepMinutes <= 0) {
      setSleepRemaining(0);
      return;
    }
    setSleepRemaining(sleepMinutes * 60);
    sleepTimerRef.current = setInterval(() => {
      setSleepRemaining((s) => {
        if (s <= 1) {
          TrackPlayer.pause();
          setSleepMinutes(0);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => {
      if (sleepTimerRef.current) clearInterval(sleepTimerRef.current);
    };
  }, [sleepMinutes]);

  const persistProgress = useCallback(
    async (idx: number, audioOffsetMs = 0) => {
      const apiClient = getApiClient();
      // 从 store 读取最新章节/段落/音色，避免章节切换后闭包仍持有旧值
      const live = useTTSStore.getState();
      const liveChapterIndex = live.chapterIndex;
      const liveParagraphs = live.paragraphs;
      const liveProvider = live.selectedProvider || providerRef.current;
      const liveVoiceId =
        live.selectedVoice?.id || voiceIdRef.current || DEFAULT_TTS_VOICE_ID;
      const ttsPayload = {
        bookId: book.id,
        chapterIndex: liveChapterIndex,
        paragraphIndex: idx,
        audioOffsetMs,
        voice: liveVoiceId,
        provider: liveProvider,
        totalParagraphs: liveParagraphs.length || paragraphs.length,
      };
      const lastReadPayload = {
        bookId: book.id,
        chapterIndex: liveChapterIndex,
        paragraphIndex: idx,
        audioOffsetMs,
      };
      try {
        await Promise.all([
          apiClient.saveTtsProgress(ttsPayload),
          apiClient.saveBookLastRead(lastReadPayload),
        ]);
      } catch {
        /* ignore */
      }
    },
    [book.id, paragraphs.length],
  );

  // ── TrackPlayer event: track ended → auto advance ───────────────────
  useEffect(() => {
    const sub = TrackPlayer.addEventListener(
      Event.PlaybackQueueEnded,
      async () => {
        // 页面未聚焦时由全局 mini 播放器接管自动续播，避免双重触发
        if (!isFocusedRef.current) return;
        console.log("[TTSScreen] Queue ended");
        // 段落自然播完时立即持久化进度：此前只在退出/暂停时保存，
        // 用户不操作一直听完（或队列结束）会导致服务端无进度记录。
        await persistProgress(currentParagraph, 0);
        const nextIdx = currentParagraph + 1;
        if (nextIdx < paragraphs.length) {
          // More paragraphs in chapter, continue playing
          await playParagraph(nextIdx);
        } else {
          // Chapter ended, try next chapter
          const nextChapter = chapterIndex + 1;
          if (nextChapter < chaptersRef.current.length) {
            await loadChapter(
              nextChapter,
              voiceIdRef.current || DEFAULT_TTS_VOICE_ID,
              providerRef.current || "edge",
            );
            await playParagraph(0);
          } else {
            // Truly done - no more chapters
            ttsStore.setState("idle");
          }
        }
      },
    );
    return () => sub.remove();
  }, [
    currentParagraph,
    paragraphs.length,
    chapterIndex,
    voiceId,
    provider,
    ttsStore,
    persistProgress,
  ]);

  // ── TrackPlayer event: track changed (user clicked next/prev in system UI) ──
  useEffect(() => {
    const sub = TrackPlayer.addEventListener(
      Event.PlaybackTrackChanged,
      async (event) => {
        if (!isFocusedRef.current) return;
        // event.nextTrack is the new track index
        // When user clicks "next" in system UI, we need to update currentParagraph
        if (event.nextTrack !== undefined && event.nextTrack !== null) {
          // The track index corresponds to the paragraph index within the queue
          // Our queue has: [currentParagraph chunks..., nextParagraph chunks...]
          // So we need to map track index back to paragraph index
          const trackIndex = event.nextTrack;
          // Count how many tracks belong to current paragraph
          const currentParaTrackCount = await TrackPlayer.getQueue()
            .then((q) => {
              let count = 0;
              for (let i = 0; i < q.length; i++) {
                if (q[i].id.startsWith(`${paragraphs[currentParagraph]?.id}`)) {
                  count++;
                } else {
                  break;
                }
              }
              return count;
            })
            .catch(() => 1);

          if (trackIndex >= currentParaTrackCount) {
            // User moved to next paragraph
            const nextParagraphIdx = currentParagraph + 1;
            if (nextParagraphIdx < paragraphs.length) {
              ttsStore.setCurrentParagraph(nextParagraphIdx);
              // Pre-load next next paragraph for continuous playback
              prefetchParagraph(nextParagraphIdx + 1);
            }
          }
        }
      },
    );
    return () => sub.remove();
  }, [currentParagraph, paragraphs, ttsStore]);

  // Auto-scroll to current paragraph when it changes
  useEffect(() => {
    if (flatListRef.current && currentParagraph >= 0 && paragraphs.length > 0) {
      const timeout = setTimeout(() => {
        try {
          flatListRef.current?.scrollToIndex({
            index: currentParagraph,
            animated: true,
            viewPosition: 0.5,
          });
        } catch (e) {
          // Fallback to scrollToOffset if scrollToIndex fails
          console.warn("scrollToIndex failed, falling back");
        }
      }, 100);
      return () => clearTimeout(timeout);
    }
  }, [currentParagraph, paragraphs.length]);

  // Scroll to current paragraph when entering content view (initial mount)
  useEffect(() => {
    if (
      viewMode === "content" &&
      flatListRef.current &&
      currentParagraph >= 0 &&
      paragraphs.length > 0
    ) {
      const timeout = setTimeout(() => {
        try {
          flatListRef.current?.scrollToIndex({
            index: currentParagraph,
            animated: false,
            viewPosition: 0.5,
          });
        } catch (e) {
          console.warn("Initial scrollToIndex failed:", e);
        }
      }, 300);
      return () => clearTimeout(timeout);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  const loadChapter = async (
    ci: number,
    vid: string,
    prov: string,
    options: { skipEmpty?: boolean; resume?: boolean } = {},
  ) => {
    setChapterIndex(ci);
    // 统一音色来源：确保页面 state / ref / 全局 store 三方一致
    applyTtsSelection(prov || "edge", vid || DEFAULT_TTS_VOICE_ID);
    try {
      const apiClient = getApiClient();
      // Some EPUBs have leading chapters (cover, copyright, dedication,
      // table of contents) that contain only images or whitespace and
      // would otherwise leave the TTS screen with an empty state. When
      // the caller has not explicitly chosen this chapter, silently
      // advance to the next chapter that has at least one paragraph.
      // User navigation (chapter picker, deep-link, queue-end
      // auto-advance) is still honoured verbatim.
      let pRes = await apiClient.getChapterParagraphs(book.id, ci);
      let effectiveCi = ci;
      if (
        options.skipEmpty &&
        (!pRes.success || !pRes.data || pRes.data.paragraphs.length === 0) &&
        chaptersRef.current.length > 1
      ) {
        for (let i = ci + 1; i < chaptersRef.current.length; i++) {
          const tryRes = await apiClient.getChapterParagraphs(book.id, i);
          if (
            tryRes.success &&
            tryRes.data &&
            tryRes.data.paragraphs.length > 0
          ) {
            console.log(
              `[TTSScreen] Chapter ${ci} has no readable text; auto-advancing to ${i}`,
            );
            effectiveCi = i;
            setChapterIndex(i);
            pRes = tryRes;
            break;
          }
        }
      }
      if (!pRes.success || !pRes.data) {
        setLoadError("加载章节失败");
        return;
      }
      setChapterTitle(pRes.data.title);
      setParagraphs(pRes.data.paragraphs);
      setParagraphProgress(0);
      setResumeOffsetMs(0);
      prefetchedRef.current.clear();
      ttsStore.setParagraphs(pRes.data.paragraphs);
      ttsStore.setTotalParagraphs(pRes.data.paragraphs.length);
      ttsStore.setChapterTitle(pRes.data.title);
      ttsStore.setChapterIndex(effectiveCi);

      if (options.resume === false) {
        // 从章节开头播放：不恢复云端段落进度（阅读页进入但当前章非上次听书章）
        ttsStore.setCurrentParagraph(0);
      } else {
        // Resume from saved cloud progress
        try {
          const prog = await apiClient.getTtsProgress(book.id, effectiveCi);
          if (prog.success && prog.data && !Array.isArray(prog.data)) {
            const rec = prog.data;
            // 仅恢复播放位置：音色/服务商以用户本地偏好为准，
            // 避免被其他端写入的旧进度覆盖（与鸿蒙端保持一致）。
            setResumeOffsetMs(Math.max(0, rec.audioOffsetMs || 0));
            ttsStore.setCurrentParagraph(
              Math.min(rec.paragraphIndex, pRes.data.paragraphs.length - 1),
            );
          }
        } catch {
          /* ignore */
        }
      }
    } catch (e) {
      setLoadError((e as Error).message);
    }
  };

  const resolveAudioUrl = (
    url: string,
    apiClient: ReturnType<typeof getApiClient>,
  ) => {
    if (url.startsWith("http")) return url;
    return `${apiClient.serverBaseURL}${url}`;
  };

  // ── Persist latest position when user leaves the screen ─────────────
  useEffect(() => {
    const unsubscribe = navigation.addListener("beforeRemove", async () => {
      await persistProgress(
        currentParagraph,
        Math.round(progress.position * 1000),
      );
      ttsStore.setMiniPlayerVisible(true);
    });
    return unsubscribe;
  }, [
    currentParagraph,
    navigation,
    persistProgress,
    progress.position,
    ttsStore,
  ]);

  // ── Persist progress when app goes to background ────────────────────
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (nextAppState === "background" || nextAppState === "inactive") {
        void persistProgress(
          currentParagraph,
          Math.round(progress.position * 1000),
        );
      }
    });
    return () => subscription.remove();
  }, [currentParagraph, persistProgress, progress.position]);

  const prefetchParagraph = useCallback(
    async (idx: number) => {
      if (idx >= paragraphs.length) return;
      const para = paragraphs[idx];
      const prov = providerRef.current || "edge";
      const vid = voiceIdRef.current || DEFAULT_TTS_VOICE_ID;
      const chunks = splitForTts(para.text, TTS_CHUNK_MAX);
      const apiClient = getApiClient();
      try {
        for (let i = 0; i < chunks.length; i++) {
          const chunk = chunks[i];
          const chunkParaId = chunks.length > 1 ? `${para.id}#${i}` : para.id;
          const key = prefetchCacheKey(prov, vid, chunkParaId);
          if (prefetchedRef.current.has(key)) continue;
          const r = await apiClient.synthesizeParagraph({
            bookId: book.id,
            paragraphId: chunkParaId,
            text: chunk,
            provider: prov,
            voice: vid,
          });
          if (r.success && r.data) {
            prefetchedRef.current.set(
              key,
              resolveAudioUrl(r.data.url, apiClient),
            );
          }
        }
      } catch {
        /* ignore */
      }
    },
    [book.id, paragraphs],
  );

  const synthesizeParagraph = useCallback(
    async (idx: number): Promise<string[]> => {
      if (idx >= paragraphs.length) return [];
      const para = paragraphs[idx];
      const prov = providerRef.current || "edge";
      const vid = voiceIdRef.current || DEFAULT_TTS_VOICE_ID;
      const chunks = splitForTts(para.text, TTS_CHUNK_MAX);
      const apiClient = getApiClient();
      const uris: string[] = [];
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const chunkParaId = chunks.length > 1 ? `${para.id}#${i}` : para.id;
        const key = prefetchCacheKey(prov, vid, chunkParaId);
        let uri = prefetchedRef.current.get(key);
        if (!uri) {
          const r = await apiClient.synthesizeParagraph({
            bookId: book.id,
            paragraphId: chunkParaId,
            text: chunk,
            provider: prov,
            voice: vid,
          });
          if (!r.success || !r.data)
            throw new Error(r.error || "synthesize failed");
          uri = resolveAudioUrl(r.data.url, apiClient);
          prefetchedRef.current.set(key, uri);
        }
        uris.push(uri);
      }
      return uris;
    },
    [book.id, paragraphs],
  );

  const playParagraph = useCallback(
    async (idx: number) => {
      if (idx >= paragraphs.length) {
        ttsStore.setCurrentParagraph(0);
        setParagraphProgress(0);
        ttsStore.setState("idle");
        return;
      }
      ttsStore.setCurrentParagraph(idx);
      setParagraphProgress(0);
      const startOffsetMs = resumeOffsetMs;
      setResumeOffsetMs(0);
      prefetchParagraph(idx + 1);

      try {
        const uris = await synthesizeParagraph(idx);
        if (uris.length === 0) return;

        // Build tracks for RNTP - current paragraph + next paragraph (if available)
        const coverUri = getCoverImageUrl(book.coverUrl);
        const tracks = uris.map((uri, i) => ({
          id: `${paragraphs[idx].id}-${i}`,
          url: uri,
          title: `${book.title} - ${chapterTitle}`,
          artist: book.author || "未知作者",
          artwork: coverUri,
          duration: 0,
        }));

        // Pre-synthesize next paragraph and add to queue if available
        const nextIdx = idx + 1;
        let nextTracks: any[] = [];
        if (nextIdx < paragraphs.length) {
          try {
            const nextUris = await synthesizeParagraph(nextIdx);
            if (nextUris.length > 0) {
              nextTracks = nextUris.map((uri, i) => ({
                id: `${paragraphs[nextIdx].id}-${i}`,
                url: uri,
                title: `${book.title} - ${chapterTitle}`,
                artist: book.author || "未知作者",
                artwork: coverUri,
                duration: 0,
              }));
            }
          } catch (e) {
            console.warn(
              "[TTSScreen] Pre-synthesize next paragraph failed:",
              e,
            );
          }
        }

        await TrackPlayer.reset();
        await TrackPlayer.add([...tracks, ...nextTracks]);
        if (startOffsetMs > 0) {
          await TrackPlayer.seekTo(startOffsetMs / 1000);
        }
        await TrackPlayer.play();
        ttsStore.setState("playing");
        ttsStore.setCurrentBook(book.id, idx, paragraphs.length);
        // 每次真正开始播放新段落时落库，覆盖自动续播/跳段/切章等路径
        void persistProgress(idx, Math.round(startOffsetMs));
      } catch (e) {
        console.error("TTS paragraph error", e);
        ttsStore.setState("idle");
        Alert.alert("TTS 错误", (e as Error).message || "语音合成失败");
      }
    },
    [
      book.id,
      book.title,
      book.author,
      chapterTitle,
      paragraphs,
      prefetchParagraph,
      synthesizeParagraph,
      resumeOffsetMs,
      ttsStore,
      persistProgress,
    ],
  );

  const handlePlayPause = useCallback(async () => {
    if (isPaused) {
      await TrackPlayer.play();
      ttsStore.setState("playing");
      return;
    }
    if (isPlaying) {
      await TrackPlayer.pause();
      ttsStore.setState("paused");
      await persistProgress(
        currentParagraph,
        Math.round(progress.position * 1000),
      );
      return;
    }
    if (!paragraphs.length) {
      Alert.alert("提示", "暂无内容可朗读");
      return;
    }
    await playParagraph(currentParagraph);
  }, [
    isPaused,
    isPlaying,
    paragraphs.length,
    playParagraph,
    currentParagraph,
    ttsStore,
    persistProgress,
    progress.position,
  ]);

  const handleStop = useCallback(async () => {
    await persistProgress(currentParagraph, Math.round(progress.position * 1000));
    await TrackPlayer.pause();
    await TrackPlayer.reset();
    ttsStore.setState("idle");
    ttsStore.setCurrentParagraph(0);
    setParagraphProgress(0);
  }, [ttsStore, persistProgress, currentParagraph, progress.position]);

  const handleJumpToParagraph = useCallback(
    async (idx: number) => {
      if (idx < 0 || idx >= paragraphs.length) return;
      if (isPlaying || isPaused) {
        await playParagraph(idx);
      } else {
        ttsStore.setCurrentParagraph(idx);
        void persistProgress(idx);
      }
    },
    [
      paragraphs.length,
      isPlaying,
      isPaused,
      playParagraph,
      persistProgress,
      ttsStore,
    ],
  );

  const handleSkipBack = useCallback(() => {
    handleJumpToParagraph(Math.max(0, currentParagraph - 1));
  }, [currentParagraph, handleJumpToParagraph]);

  const handleSkipForward = useCallback(() => {
    handleJumpToParagraph(
      Math.min(paragraphs.length - 1, currentParagraph + 1),
    );
  }, [currentParagraph, paragraphs.length, handleJumpToParagraph]);

  const handleChapterChange = useCallback(
    async (ci: number) => {
      if (ci === chapterIndex) return;
      await persistProgress(currentParagraph, Math.round(progress.position * 1000));
      await TrackPlayer.pause();
      await TrackPlayer.reset();
      ttsStore.setState("idle");
      await loadChapter(
        ci,
        voiceIdRef.current || DEFAULT_TTS_VOICE_ID,
        providerRef.current || "edge",
      );
      setShowChapterPicker(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chapterIndex, persistProgress, currentParagraph, progress.position],
  );

  const handleRateChange = useCallback(
    async (r: number) => {
      const newRate = Math.max(0.5, Math.min(2.0, r));
      ttsStore.setPlaybackRate(newRate);
      await TrackPlayer.setRate(newRate);
    },
    [ttsStore],
  );

  const handleVolumeChange = useCallback(
    async (v: number) => {
      ttsStore.setVolume(v);
      await TrackPlayer.setVolume(v);
    },
    [ttsStore],
  );

  /** 切换音色：清空旧音色预取缓存与队列；播放中则用新音色重播当前段。 */
  const handleVoiceChange = useCallback(
    async (voice: TTSVoice) => {
      if (voice.id === voiceIdRef.current) return;
      const live = useTTSStore.getState();
      const wasPlaying = live.state === "playing" || live.state === "loading";
      const wasActive = wasPlaying || live.state === "paused";
      applyTtsSelection(providerRef.current || "edge", voice.id, voicesRef.current);
      prefetchedRef.current.clear();
      clearPrefetchCache();
      try {
        await TrackPlayer.pause();
        await TrackPlayer.reset();
      } catch {
        /* ignore */
      }
      live.setState("idle");
      if (wasActive) {
        if (wasPlaying) {
          await playParagraph(currentParagraph);
        } else {
          void persistProgress(currentParagraph);
        }
      }
    },
    [applyTtsSelection, currentParagraph, persistProgress, playParagraph],
  );

  /** 切换服务商：重新拉取音色列表、选回默认音色，并清理旧队列/缓存。 */
  const handleProviderChange = useCallback(
    async (name: string) => {
      if (!name || name === providerRef.current) return;
      const live = useTTSStore.getState();
      const wasPlaying = live.state === "playing" || live.state === "loading";
      const wasActive = wasPlaying || live.state === "paused";
      prefetchedRef.current.clear();
      clearPrefetchCache();
      try {
        await TrackPlayer.pause();
        await TrackPlayer.reset();
      } catch {
        /* ignore */
      }
      providerRef.current = name;
      setProvider(name);
      live.setSelectedProvider(name);
      live.setState("idle");
      try {
        const vRes = await getApiClient().getVoices(name);
        const vs = (vRes.success && vRes.data) || [];
        applyVoicesList(vs);
        const nextVoiceId = pickDefaultVoiceId(vs);
        applyTtsSelection(name, nextVoiceId, vs);
      } catch {
        applyTtsSelection(name, DEFAULT_TTS_VOICE_ID, voicesRef.current);
      }
      if (wasActive) {
        if (wasPlaying) {
          await playParagraph(currentParagraph);
        } else {
          void persistProgress(currentParagraph);
        }
      }
    },
    [applyTtsSelection, applyVoicesList, currentParagraph, persistProgress, playParagraph],
  );

  const handleSleepTimerSet = useCallback((minutes: number) => {
    setSleepMinutes(minutes);
    setShowSettings(false);
    if (minutes === 0) {
      Alert.alert("睡眠定时", "已取消睡眠定时");
    } else {
      Alert.alert("睡眠定时", `${minutes} 分钟后将暂停播放`);
    }
  }, []);

  const handleToggleViewMode = useCallback(() => {
    setViewMode((prev) => (prev === "controls" ? "content" : "controls"));
  }, []);

  const handleMinimize = useCallback(() => {
    ttsStore.setMiniPlayerVisible(true);
    navigation.goBack();
  }, [ttsStore, navigation]);

  // ── Progress calculation ─────────────────────────────────────────────
  const overallProgress = paragraphs.length
    ? (currentParagraph + paragraphProgress) / paragraphs.length
    : 0;

  // ── Render helpers ─────────────────────────────────────────────────
  const renderHeader = () => (
    <View style={styles.header}>
      <TouchableOpacity onPress={handleMinimize} style={styles.headerButton}>
        <Ionicons name="chevron-down" size={28} color={theme.colors.text} />
      </TouchableOpacity>
      {!isWideScreen && (
        <TouchableOpacity
          style={styles.headerCenter}
          onPress={handleToggleViewMode}
        >
          <Ionicons
            name={
              viewMode === "controls"
                ? "document-text-outline"
                : "image-outline"
            }
            size={22}
            color={theme.colors.text}
          />
        </TouchableOpacity>
      )}
      <TouchableOpacity
        style={styles.headerButton}
        onPress={() => setShowSettings(true)}
      >
        <Ionicons
          name="ellipsis-vertical"
          size={22}
          color={theme.colors.text}
        />
      </TouchableOpacity>
    </View>
  );

  const renderCover = () => (
    <TouchableOpacity
      style={styles.coverSection}
      onPress={handleToggleViewMode}
      activeOpacity={0.9}
    >
      <View
        style={[
          styles.bookCoverLarge,
          { backgroundColor: theme.colors.surface },
        ]}
      >
        {book.coverUrl ? (
          <Image
            source={{ uri: getCoverImageUrl(book.coverUrl) }}
            style={styles.bookCoverImage}
            resizeMode="cover"
          />
        ) : (
          <Text style={styles.coverInitialLarge}>
            {(book.title || "?").charAt(0)}
          </Text>
        )}
      </View>
      {sleepMinutes > 0 && (
        <View
          style={[styles.sleepBadge, { backgroundColor: theme.colors.primary }]}
        >
          <Ionicons name="moon" size={12} color={onPrimary} />
          <Text style={styles.sleepBadgeText}>
            {Math.floor(sleepRemaining / 60)}m
          </Text>
        </View>
      )}
    </TouchableOpacity>
  );

  const renderChapterInfo = () => (
    <Text style={styles.chapterTitleLarge} numberOfLines={2}>
      {book.title || "未知书籍"}
    </Text>
  );

  const renderDescription = () =>
    book.description && (
      <View style={styles.descriptionPanel}>
        <Text style={styles.settingsLabel}>简介</Text>
        <Text style={styles.descriptionText} numberOfLines={6}>
          {book.description}
        </Text>
      </View>
    );

  const renderProgress = () => (
    <View style={styles.progressSection}>
      <View style={styles.progressLabelsRow}>
        <Text style={styles.muted} numberOfLines={1}>
          {chapterTitle}
        </Text>
        <Text style={styles.muted}>{Math.round(overallProgress * 100)}%</Text>
      </View>
      <View
        style={[
          styles.progressBar,
          { backgroundColor: theme.colors.border + "40" },
        ]}
      >
        <View
          style={[
            styles.progressFill,
            {
              backgroundColor: theme.colors.primary,
              width: `${overallProgress * 100}%`,
            },
          ]}
        />
      </View>
    </View>
  );

  const handleReadBook = useCallback(() => {
    navigation.navigate("Reader", { book });
  }, [navigation, book]);

  const renderControls = () => (
    <View style={styles.controlsRow}>
      <TouchableOpacity
        style={[styles.iconButton, { backgroundColor: theme.colors.surface }]}
        onPress={handleReadBook}
      >
        <Ionicons name="book-outline" size={20} color={theme.colors.text} />
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.iconButton, { backgroundColor: theme.colors.surface }]}
        onPress={handleSkipBack}
      >
        <Ionicons
          name="play-skip-back-outline"
          size={22}
          color={theme.colors.text}
        />
      </TouchableOpacity>

      <TouchableOpacity
        style={[
          styles.playButtonLarge,
          {
            backgroundColor: isPlaying
              ? theme.colors.error
              : theme.colors.primary,
          },
        ]}
        onPress={handlePlayPause}
        disabled={isLoadingAudio}
      >
        {isLoadingAudio ? (
          <ActivityIndicator color={onPrimary} />
        ) : (
          <Ionicons
            name={isPlaying ? "pause" : "play"}
            size={32}
            color={onPrimary}
          />
        )}
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.iconButton, { backgroundColor: theme.colors.surface }]}
        onPress={handleSkipForward}
      >
        <Ionicons
          name="play-skip-forward-outline"
          size={22}
          color={theme.colors.text}
        />
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.iconButton, { backgroundColor: theme.colors.surface }]}
        onPress={() => setShowChapterPicker(true)}
      >
        <Ionicons name="list-outline" size={20} color={theme.colors.text} />
      </TouchableOpacity>
    </View>
  );

  const renderBottomBar = () => (
    <View
      style={[styles.bottomBar, { backgroundColor: theme.colors.background }]}
    >
      {renderProgress()}
      {renderControls()}
    </View>
  );

  const renderParagraphList = () => (
    <FlatList
      ref={flatListRef}
      data={paragraphs}
      keyExtractor={(item) => item.id}
      style={styles.paragraphsScroll}
      renderItem={({ item, index }) => {
        const isCurrent = index === currentParagraph;
        const isPast = index < currentParagraph;
        return (
          <TouchableOpacity
            onPress={() => handleJumpToParagraph(index)}
            style={[
              styles.paragraphItem,
              isCurrent && { backgroundColor: theme.colors.primary + "25" },
            ]}
          >
            <Text
              style={[
                styles.paragraphText,
                {
                  color: isCurrent
                    ? theme.colors.text
                    : isPast
                      ? theme.colors.textSecondary
                      : theme.colors.text,
                  fontWeight: isCurrent ? "600" : "400",
                  opacity: isPast ? 0.55 : 1,
                },
              ]}
            >
              {item.text}
            </Text>
          </TouchableOpacity>
        );
      }}
      getItemLayout={(data, index) => {
        // Estimate item height based on text length (approx 40 chars per line, 24px per line + padding)
        const text = data?.[index]?.text || "";
        const lines = Math.max(1, Math.ceil(text.length / 40));
        const height = lines * 24 + 16; // 16px for padding (8 top + 8 bottom)
        return { length: height, offset: height * index, index };
      }}
      maintainVisibleContentPosition={{
        minIndexForVisible: 0,
      }}
      onScrollToIndexFailed={(info) => {
        console.warn("Scroll to index failed:", info);
        // Fallback: scroll to approximate offset
        flatListRef.current?.scrollToOffset({
          offset: info.averageItemLength * info.index,
          animated: true,
        });
      }}
    />
  );

  const renderModals = () => (
    <>
      {/* Speed Picker Modal */}
      <Modal
        visible={showSpeedPicker}
        transparent
        animationType="slide"
        onRequestClose={() => setShowSpeedPicker(false)}
      >
        <View style={{ flex: 1 }}>
          <Pressable
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: "rgba(0,0,0,0.5)" },
            ]}
            onPress={() => setShowSpeedPicker(false)}
          />
          <View
            style={[
              styles.sheetWrapper,
              { backgroundColor: theme.colors.surface },
            ]}
          >
            <View style={styles.sheetInner}>
              <View style={styles.sheetHandle} />
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>倍速</Text>
                <TouchableOpacity onPress={() => setShowSpeedPicker(false)}>
                  <Ionicons name="close" size={24} color={theme.colors.text} />
                </TouchableOpacity>
              </View>
              <View style={styles.sleepOptions}>
                {[0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0].map((r) => (
                  <TouchableOpacity
                    key={r}
                    onPress={() => {
                      handleRateChange(r);
                      setShowSpeedPicker(false);
                    }}
                    style={[
                      styles.sleepOption,
                      ttsStore.playbackRate === r && {
                        backgroundColor: theme.colors.primary,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.sleepOptionText,
                        ttsStore.playbackRate === r && { color: onPrimary },
                      ]}
                    >
                      {r}x
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* Timer Picker Modal */}
      <Modal
        visible={showTimerPicker}
        transparent
        animationType="slide"
        onRequestClose={() => setShowTimerPicker(false)}
      >
        <View style={{ flex: 1 }}>
          <Pressable
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: "rgba(0,0,0,0.5)" },
            ]}
            onPress={() => setShowTimerPicker(false)}
          />
          <View
            style={[
              styles.sheetWrapper,
              { backgroundColor: theme.colors.surface },
            ]}
          >
            <View style={styles.sheetInner}>
              <View style={styles.sheetHandle} />
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>定时关闭</Text>
                <TouchableOpacity onPress={() => setShowTimerPicker(false)}>
                  <Ionicons name="close" size={24} color={theme.colors.text} />
                </TouchableOpacity>
              </View>
              <View style={styles.sleepOptions}>
                {[0, 5, 10, 15, 30, 45, 60].map((minutes) => (
                  <TouchableOpacity
                    key={minutes}
                    onPress={() => {
                      handleSleepTimerSet(minutes);
                      setShowTimerPicker(false);
                    }}
                    style={[
                      styles.sleepOption,
                      sleepMinutes === minutes && {
                        backgroundColor: theme.colors.primary,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.sleepOptionText,
                        sleepMinutes === minutes && { color: onPrimary },
                      ]}
                    >
                      {minutes === 0 ? "关闭" : `${minutes} 分钟`}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* Settings Bottom Sheet - More Options */}
      <Modal
        visible={showSettings}
        transparent
        animationType="slide"
        onRequestClose={() => setShowSettings(false)}
      >
        <View style={{ flex: 1 }}>
          <Pressable
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: "rgba(0,0,0,0.5)" },
            ]}
            onPress={() => setShowSettings(false)}
          />
          <View
            style={[
              styles.sheetWrapper,
              { backgroundColor: theme.colors.surface },
            ]}
          >
            <View style={styles.sheetInner}>
              <View style={styles.sheetHandle} />

              <Text style={[styles.sheetTitle, { color: theme.colors.text }]}>
                更多选项
              </Text>

              <ScrollView showsVerticalScrollIndicator={false}>
                <TouchableOpacity
                  style={styles.sheetOption}
                  onPress={() => {
                    setShowSettings(false);
                    setShowSpeedPicker(true);
                  }}
                >
                  <Ionicons
                    name="speedometer-outline"
                    size={22}
                    color={theme.colors.text}
                  />
                  <Text
                    style={[
                      styles.sheetOptionText,
                      { color: theme.colors.text },
                    ]}
                  >
                    播放倍速
                  </Text>
                  <Text
                    style={[
                      styles.sheetOptionValue,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    {ttsStore.playbackRate.toFixed(1)}x
                  </Text>
                  <Ionicons
                    name="chevron-forward"
                    size={18}
                    color={theme.colors.textSecondary}
                  />
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.sheetOption}
                  onPress={() => {
                    setShowSettings(false);
                    setShowTimerPicker(true);
                  }}
                >
                  <Ionicons
                    name="time-outline"
                    size={22}
                    color={theme.colors.text}
                  />
                  <Text
                    style={[
                      styles.sheetOptionText,
                      { color: theme.colors.text },
                    ]}
                  >
                    定时关闭
                  </Text>
                  <Text
                    style={[
                      styles.sheetOptionValue,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    {sleepMinutes > 0 ? `${sleepMinutes}分钟` : "关闭"}
                  </Text>
                  <Ionicons
                    name="chevron-forward"
                    size={18}
                    color={theme.colors.textSecondary}
                  />
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.sheetOption}
                  onPress={() => {
                    setShowSettings(false);
                    setShowTTSConfig(true);
                  }}
                >
                  <Ionicons
                    name="options-outline"
                    size={22}
                    color={theme.colors.text}
                  />
                  <Text
                    style={[
                      styles.sheetOptionText,
                      { color: theme.colors.text },
                    ]}
                  >
                    TTS 设置
                  </Text>
                  <Text
                    style={[
                      styles.sheetOptionValue,
                      { color: theme.colors.textSecondary },
                    ]}
                    numberOfLines={1}
                  >
                    {providerLabel(provider)} ·{" "}
                    {(() => {
                      const v = voices.find((v) => v.id === voiceId);
                      return v ? formatVoiceName(v, provider) : "默认";
                    })()}
                  </Text>
                  <Ionicons
                    name="chevron-forward"
                    size={18}
                    color={theme.colors.textSecondary}
                  />
                </TouchableOpacity>

                <View
                  style={[
                    styles.sheetDivider,
                    { backgroundColor: theme.colors.border + "40" },
                  ]}
                />
              </ScrollView>
            </View>
          </View>
        </View>
      </Modal>

      {/* TTS Config Modal */}
      <Modal
        visible={showTTSConfig}
        transparent
        animationType="slide"
        onRequestClose={() => setShowTTSConfig(false)}
      >
        <View style={{ flex: 1 }}>
          <Pressable
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: "rgba(0,0,0,0.5)" },
            ]}
            onPress={() => setShowTTSConfig(false)}
          />
          <View
            style={[
              styles.sheetWrapper,
              { backgroundColor: theme.colors.surface },
            ]}
          >
            <View style={styles.sheetInner}>
              <View style={styles.sheetHandle} />
              <Text style={[styles.sheetTitle, { color: theme.colors.text }]}>
                TTS 设置
              </Text>
              <ScrollView showsVerticalScrollIndicator={false}>
                <Text
                  style={[
                    styles.sheetSectionTitle,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  TTS 服务商
                </Text>
                <View style={styles.chipRow}>
                  {providers.map((p) => {
                    const active = provider === p.name;
                    return (
                      <TouchableOpacity
                        key={p.name}
                        disabled={!p.enabled}
                        onPress={() => {
                          void handleProviderChange(p.name);
                        }}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: active
                              ? theme.colors.primary
                              : theme.colors.background,
                            opacity: p.enabled ? 1 : 0.4,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            { color: active ? onPrimary : theme.colors.text },
                          ]}
                        >
                          {providerLabel(p.name)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <Text
                  style={[
                    styles.sheetSectionTitle,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  音色
                </Text>
                <View style={styles.voiceList}>
                  {voices
                    .filter((v) => {
                      const lang = (v.language || v.lang || "").toLowerCase();
                      return lang.startsWith("zh");
                    })
                    .map((v) => {
                      const active = voiceId === v.id;
                      return (
                        <TouchableOpacity
                          key={v.id}
                          onPress={() => {
                            void handleVoiceChange(v);
                          }}
                          style={[
                            styles.voiceListItem,
                            active && {
                              backgroundColor: theme.colors.primary + "20",
                              borderColor: theme.colors.primary,
                            },
                          ]}
                        >
                          <View style={styles.voiceListLeft}>
                            <Text
                              style={[
                                styles.voiceListName,
                                {
                                  color: active
                                    ? theme.colors.primary
                                    : theme.colors.text,
                                },
                              ]}
                            >
                              {formatVoiceName(v, provider)}
                            </Text>
                            <Text style={styles.voiceListLang}>
                              {v.language || v.lang || "zh-CN"}
                            </Text>
                          </View>
                          {active && (
                            <Ionicons
                              name="checkmark-circle"
                              size={22}
                              color={theme.colors.primary}
                            />
                          )}
                        </TouchableOpacity>
                      );
                    })}
                </View>
              </ScrollView>
            </View>
          </View>
        </View>
      </Modal>

      {/* Chapter Picker Modal */}
      <Modal
        visible={showChapterPicker}
        transparent
        animationType="slide"
        onRequestClose={() => setShowChapterPicker(false)}
      >
        <View style={{ flex: 1 }}>
          <Pressable
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: "rgba(0,0,0,0.5)" },
            ]}
            onPress={() => setShowChapterPicker(false)}
          />
          <View
            style={[
              styles.sheetWrapper,
              { backgroundColor: theme.colors.surface },
            ]}
          >
            <View style={styles.sheetInner}>
              <View style={styles.sheetHandle} />
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>章节列表</Text>
                <TouchableOpacity onPress={() => setShowChapterPicker(false)}>
                  <Ionicons name="close" size={24} color={theme.colors.text} />
                </TouchableOpacity>
              </View>
              <ScrollView showsVerticalScrollIndicator={false}>
                {chapters.map((c) => {
                  const active = chapterIndex === c.index;
                  return (
                    <TouchableOpacity
                      key={c.index}
                      onPress={() => handleChapterChange(c.index)}
                      style={[
                        styles.chapterListItem,
                        active && {
                          backgroundColor: theme.colors.primary + "20",
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chapterListText,
                          {
                            color: active
                              ? theme.colors.primary
                              : theme.colors.text,
                          },
                        ]}
                      >
                        <Text style={styles.chapterListNumber}>
                          {c.index + 1}.{" "}
                        </Text>
                        {c.title}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );

  // ── Render ───────────────────────────────────────────────────────────
  if (loading) {
    return (
      <SafeAreaView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
      >
        <View style={styles.center}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={styles.muted}>加载听书内容…</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (loadError || !paragraphs.length) {
    return (
      <SafeAreaView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
      >
        <View style={styles.center}>
          <Ionicons
            name="alert-circle-outline"
            size={48}
            color={theme.colors.error}
          />
          <Text style={styles.errorText}>{loadError || "无法加载内容"}</Text>
          <TouchableOpacity
            style={[styles.button, { backgroundColor: theme.colors.primary }]}
            onPress={() => navigation.goBack()}
          >
            <Text style={styles.buttonText}>返回</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  // ── Wide Screen Layout (tablet/desktop) ──────────────────────────────
  if (isWideScreen) {
    return (
      <SafeAreaView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
      >
        {renderHeader()}
        <View style={styles.wideContainer}>
          {/* Left Panel: Cover + Info + Controls */}
          <View style={styles.wideLeftPanel}>
            <ScrollView contentContainerStyle={styles.wideLeftContent}>
              {renderCover()}
              {renderChapterInfo()}
              {renderDescription()}
            </ScrollView>
            {renderBottomBar()}
          </View>

          {/* Right Panel: Paragraph List */}
          <View style={styles.wideRightPanel}>
            <Text style={styles.wideRightHeader}>{chapterTitle}</Text>
            {renderParagraphList()}
          </View>
        </View>
        {renderModals()}
      </SafeAreaView>
    );
  }

  // ── Mobile Layout: Controls View ───────────────────────────────────
  if (viewMode === "controls") {
    return (
      <SafeAreaView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
      >
        {renderHeader()}
        <ScrollView contentContainerStyle={styles.controlsContent}>
          {renderCover()}
          {renderChapterInfo()}
          {renderDescription()}
        </ScrollView>
        {renderBottomBar()}
        {renderModals()}
      </SafeAreaView>
    );
  }

  // ── Mobile Layout: Content View ────────────────────────────────────
  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
    >
      {renderHeader()}
      <View style={styles.contentViewContainer}>
        {renderParagraphList()}
        {renderBottomBar()}
      </View>
      {renderModals()}
    </SafeAreaView>
  );
}

function createStyles(theme: ReturnType<typeof getTtsTheme>) {
  return StyleSheet.create({
    container: {
      flex: 1,
    },
    center: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: spacing.md,
    },
    muted: {
      color: theme.colors.textSecondary,
      fontSize: fontSizes.sm,
    },
    errorText: {
      color: theme.colors.error,
      fontSize: fontSizes.md,
      textAlign: "center",
    },
    button: {
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderRadius: borderRadius.md,
    },
    buttonText: {
      color: theme.dark ? "#1D1610" : "#FFFFFF",
      fontSize: fontSizes.md,
      fontWeight: "600",
    },
    // Header
    header: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: spacing.md,
      paddingTop: spacing.xl,
      paddingBottom: spacing.sm,
    },
    headerButton: {
      padding: spacing.sm,
      width: 48,
      alignItems: "center",
    },
    headerCenter: {
      flex: 1,
      alignItems: "center",
    },
    headerTitle: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
    },
    headerSubtitle: {
      fontSize: fontSizes.md,
      fontWeight: "600",
      color: theme.colors.text,
    },
    // Wide screen layout
    wideContainer: {
      flex: 1,
      flexDirection: "row",
    },
    wideLeftPanel: {
      width: 360,
      borderRightWidth: 1,
      borderRightColor: theme.colors.border + "30",
    },
    wideLeftContent: {
      padding: spacing.lg,
      paddingTop: spacing.xl,
      paddingBottom: spacing.xxl,
      alignItems: "center",
    },
    wideRightPanel: {
      flex: 1,
    },
    wideRightHeader: {
      fontSize: fontSizes.lg,
      fontWeight: "600",
      color: theme.colors.text,
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.lg,
      paddingBottom: spacing.sm,
    },
    // Controls view
    controlsContent: {
      padding: spacing.lg,
      paddingTop: spacing.xl,
      paddingBottom: spacing.xxl,
      alignItems: "center",
    },
    coverSection: {
      alignItems: "center",
      marginBottom: spacing.lg,
      position: "relative",
    },
    bookCoverLarge: {
      width: 160,
      height: 224,
      borderRadius: borderRadius.xl,
      justifyContent: "center",
      alignItems: "center",
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.2,
      shadowRadius: 8,
      elevation: 8,
      overflow: "hidden",
    },
    bookCoverImage: {
      width: "100%",
      height: "100%",
    },
    coverInitialLarge: {
      fontSize: 52,
      fontWeight: "bold",
      color: theme.colors.primary,
    },
    tapHint: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
      marginTop: spacing.sm,
    },
    sleepBadge: {
      position: "absolute",
      top: spacing.sm,
      right: "20%",
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: borderRadius.full,
      gap: spacing.xs,
    },
    sleepBadgeText: {
      fontSize: fontSizes.xs,
      color: theme.dark ? "#1D1610" : "#FFFFFF",
      fontWeight: "600",
    },
    chapterTitleLarge: {
      fontSize: fontSizes.xl,
      fontWeight: "600",
      color: theme.colors.text,
      textAlign: "center",
      marginBottom: spacing.xs,
    },
    bookAuthorLarge: {
      fontSize: fontSizes.md,
      color: theme.colors.textSecondary,
      textAlign: "center",
      marginBottom: spacing.lg,
    },
    progressSection: {
      width: "100%",
      marginBottom: spacing.lg,
      gap: spacing.xs,
    },
    progressLabelsRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      paddingHorizontal: spacing.xs,
    },
    progressBar: {
      height: 6,
      borderRadius: 3,
      overflow: "hidden",
    },
    progressFill: {
      height: "100%",
      borderRadius: 3,
    },
    // Controls row
    controlsRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: spacing.sm,
    },
    iconButton: {
      width: 44,
      height: 44,
      borderRadius: 22,
      justifyContent: "center",
      alignItems: "center",
      position: "relative",
    },
    playButtonLarge: {
      width: 72,
      height: 72,
      borderRadius: 36,
      justifyContent: "center",
      alignItems: "center",
    },
    badge: {
      position: "absolute",
      top: -4,
      right: -4,
      borderRadius: borderRadius.sm,
      paddingHorizontal: 4,
      paddingVertical: 1,
    },
    badgeText: {
      fontSize: 10,
      color: "#fff",
      fontWeight: "600",
    },
    // Picker dropdown
    pickerDropdown: {
      width: "100%",
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: borderRadius.lg,
      marginBottom: spacing.sm,
    },
    // Settings
    settingsPanel: {
      width: "100%",
      padding: spacing.md,
      borderRadius: borderRadius.lg,
      gap: spacing.xs,
      marginBottom: spacing.md,
    },
    settingsTitle: {
      fontSize: fontSizes.md,
      fontWeight: "600",
      color: theme.colors.text,
      marginBottom: spacing.xs,
    },
    settingsLabel: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
      marginTop: spacing.sm,
    },
    chipRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.xs,
      paddingVertical: spacing.xs,
    },
    chip: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: borderRadius.md,
    },
    chipText: {
      fontSize: fontSizes.sm,
    },
    // Description
    descriptionPanel: {
      width: "100%",
    },
    descriptionText: {
      fontSize: fontSizes.sm,
      color: theme.colors.text,
      lineHeight: fontSizes.sm * 1.6,
    },
    // Bottom fixed bar
    bottomBar: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.sm,
      paddingBottom: 20,
      borderTopWidth: 1,
      borderTopColor: theme.colors.border + "30",
    },
    contentViewContainer: {
      flex: 1,
    },
    paragraphsScroll: {
      flex: 1,
      padding: spacing.md,
    },
    paragraphItem: {
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.sm,
      borderRadius: borderRadius.sm,
      marginBottom: spacing.xs,
    },
    paragraphText: {
      fontSize: fontSizes.md,
      lineHeight: fontSizes.md * 1.5,
    },
    // Modal
    modalOverlay: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      zIndex: 100,
    },
    modalBackdrop: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.4)",
    },
    modalContent: {
      position: "absolute",
      bottom: 0,
      left: 0,
      right: 0,
      maxHeight: "70%",
      borderTopLeftRadius: borderRadius.xl,
      borderTopRightRadius: borderRadius.xl,
      padding: spacing.lg,
    },
    modalHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: spacing.md,
    },
    modalTitle: {
      fontSize: fontSizes.lg,
      fontWeight: "600",
      color: theme.colors.text,
    },
    chapterListItem: {
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border + "30",
    },
    chapterListText: {
      fontSize: fontSizes.md,
    },
    chapterListNumber: {
      color: theme.colors.textSecondary,
      fontSize: fontSizes.sm,
    },
    sleepOptions: {
      gap: spacing.sm,
    },
    sleepOption: {
      paddingVertical: spacing.md,
      borderRadius: borderRadius.md,
      backgroundColor: theme.colors.background,
      alignItems: "center",
    },
    sleepOptionText: {
      fontSize: fontSizes.md,
      color: theme.colors.text,
    },
    // Voice list (vertical)
    voiceList: {
      gap: spacing.xs,
      marginTop: spacing.xs,
    },
    voiceListItem: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.md,
      borderRadius: borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.border + "40",
      backgroundColor: theme.colors.background,
    },
    voiceListLeft: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
    },
    voiceListName: {
      fontSize: fontSizes.md,
      fontWeight: "500",
    },
    voiceListLang: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
    },
    // Bottom Sheet (More Options)
    sheetWrapper: {
      position: "absolute",
      bottom: 0,
      left: 0,
      right: 0,
      alignItems: "center",
      maxHeight: "60%",
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      paddingTop: 8,
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.xl,
    },
    sheetInner: {
      width: "100%",
      maxWidth: 600,
    },
    sheetHandle: {
      width: 40,
      height: 4,
      backgroundColor: "rgba(150,150,150,0.3)",
      borderRadius: 2,
      alignSelf: "center",
      marginBottom: spacing.md,
      marginTop: spacing.xs,
    },
    sheetTitle: {
      fontSize: fontSizes.xl,
      fontWeight: "600",
      textAlign: "center",
      marginBottom: spacing.lg,
    },
    sheetQuickControls: {
      flexDirection: "row",
      justifyContent: "space-around",
      paddingVertical: spacing.md,
      marginBottom: spacing.sm,
    },
    sheetQuickItem: {
      alignItems: "center",
      gap: spacing.xs,
      flex: 1,
    },
    sheetQuickIcon: {
      width: 52,
      height: 52,
      borderRadius: 26,
      justifyContent: "center",
      alignItems: "center",
      marginBottom: spacing.xs,
    },
    sheetQuickLabel: {
      fontSize: fontSizes.sm,
      fontWeight: "500",
    },
    sheetQuickValue: {
      fontSize: fontSizes.xs,
      fontWeight: "600",
    },
    sheetDivider: {
      height: 1,
      marginVertical: spacing.sm,
    },
    sheetSectionTitle: {
      fontSize: fontSizes.sm,
      fontWeight: "600",
      marginTop: spacing.md,
      marginBottom: spacing.xs,
      textTransform: "uppercase",
      letterSpacing: 0.5,
    },
    sheetOption: {
      flexDirection: "row",
      alignItems: "center",
      paddingVertical: spacing.md,
      gap: spacing.md,
    },
    sheetOptionText: {
      flex: 1,
      fontSize: fontSizes.md,
      fontWeight: "500",
    },
    sheetOptionValue: {
      fontSize: fontSizes.sm,
      marginRight: spacing.xs,
      maxWidth: 120,
    },
  });
}
