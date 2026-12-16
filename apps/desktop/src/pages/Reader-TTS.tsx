/**
 * Reader-TTS — paragraph-level audio reading view.
 *
 *  - Loads paragraphs via /books/:id/paragraphs?chapter=N
 *  - Plays them sequentially through @bookdock/tts TTSManager
 *  - Highlights the active paragraph in real time
 *  - Click any paragraph → jump there; click the progress bar → seek
 *  - Settings (provider / voice / rate / volume) can be overridden
 *    locally for this page; defaults are pulled from localStorage
 *    (set by the Settings page).
 *  - Persists reading position to /tts/progress on pause / seek / exit
 */
import {
  Book,
  getApiClient,
  Paragraph,
  TtsProgressRecord,
} from "@bookdock/api-client";
import {
  getTTSManager,
  pickDefaultVoiceId,
  speakPreview,
  TTSOverrides,
  TTSProgress,
  TTSProvider,
  TTSState,
  TTSVoice,
} from "@bookdock/tts";
import {
  ArrowLeft,
  BookOpen,
  Clock,
  FileText,
  List,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  X,
} from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useThemeStore } from "../stores/authStore";
import {
  TTS_THEME_IDS,
  useTtsThemeStore,
  type TtsPlayerTheme,
} from "../stores/ttsThemeStore";
import "../tts-player-themes.css";

type PopoverKind = "speed" | "voice" | "settings" | "sleep";

/** 主题化弹出层外壳：fixed 遮罩点击关闭 + 相对锚点定位的浮层。 */
function TtsPopover({
  below = false,
  align = "center",
  kind = "",
  onClose,
  children,
}: {
  below?: boolean;
  align?: "left" | "center" | "right";
  kind?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <>
      <div className="tts-pop-mask" onClick={onClose} />
      <div
        className={`tts-pop tts-pop--${align}${below ? " tts-pop--below" : ""}${
          kind ? ` tts-pop--${kind}` : ""
        }`}
        role="dialog"
      >
        {children}
      </div>
    </>
  );
}

const TTS_CONFIG_KEY = "bookdock-tts-config";
const TTS_LANG_KEY = "bookdock-tts-language";

interface StoredTtsConfig {
  provider?: string;
  voiceId?: string;
  rate?: number;
  volume?: number;
}

function loadStoredConfig(): StoredTtsConfig {
  try {
    const raw = localStorage.getItem(TTS_CONFIG_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* ignore */
  }
  return {};
}

export default function ReaderTTS() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  // 播放器主题（风格由设置在 Settings 中选择；明暗跟随全局外观主题）
  const ttsThemeRaw = useTtsThemeStore((s) => s.ttsTheme);
  const ttsTheme: TtsPlayerTheme = TTS_THEME_IDS.includes(ttsThemeRaw)
    ? ttsThemeRaw
    : "paper";
  const resolvedDark = useThemeStore((s) => s.actualTheme) === "dark";

  // ── Book + chapter state ─────────────────────────────────────────────
  const [book, setBook] = useState<Book | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  /** Transient, dismissible error banner. Cleared automatically 4s
   *  after it appears. Use `showError(msg)` to set. */
  const [error, setError] = useState<string | null>(null);
  const [errorNonce, setErrorNonce] = useState(0); // bump to retrigger timer
  const [paragraphs, setParagraphs] = useState<Paragraph[]>([]);
  const [chapterTitle, setChapterTitle] = useState("");
  const [chapterIndex, setChapterIndex] = useState(0);
  const [chapters, setChapters] = useState<{ title: string; index: number }[]>(
    [],
  );
  /** ms offset within the saved paragraph to resume at. Set by
   *  loadChapter() from the server-side progress record; consumed by
   *  handlePlayPause() the next time the user hits Play. */
  const [resumeOffsetMs, setResumeOffsetMs] = useState(0);

  // ── TTS state ────────────────────────────────────────────────────────
  const [providers, setProviders] = useState<TTSProvider[]>([]);
  const [voices, setVoices] = useState<TTSVoice[]>([]);
  const [language, setLanguage] = useState<string | undefined>(() => {
    try {
      return localStorage.getItem(TTS_LANG_KEY) || undefined;
    } catch {
      return undefined;
    }
  });

  const stored = useMemo(loadStoredConfig, []);
  const [provider, setProvider] = useState<string>(stored.provider || "edge");
  const [voiceId, setVoiceId] = useState<string>(stored.voiceId || "");
  const [rate, setRate] = useState<number>(stored.rate || 1.0);
  const [volume, setVolume] = useState<number>(
    stored.volume !== undefined ? stored.volume : 1.0,
  );

  const [state, setState] = useState<TTSState>("idle");
  const [progress, setProgress] = useState<TTSProgress>({
    paragraphIndex: 0,
    totalParagraphs: 0,
    paragraphProgress: 0,
    chapterProgress: 0,
    currentText: "",
    isPlaying: false,
  });
  const [showChapterPanel, setShowChapterPanel] = useState(false);
  const [openPopover, setOpenPopover] = useState<PopoverKind | null>(null);
  const [voicesLoading, setVoicesLoading] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const stopPreviewRef = useRef<(() => void) | null>(null);
  // Sleep timer: minutes remaining, or 0 = off
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepRemaining, setSleepRemaining] = useState(0); // seconds
  // Panel state: open the picker without starting the timer
  const [pendingSleepMinutes, setPendingSleepMinutes] = useState<
    number | "custom"
  >("custom");
  const [customSleepInput, setCustomSleepInput] = useState("");

  // 全局单例：离开页面时播放不中断，mini 播放器可继续控制并跳回本页。
  const manager = getTTSManager();

  const paragraphRefs = useRef<(HTMLParagraphElement | null)[]>([]);
  const bookIdRef = useRef<string | undefined>(undefined);
  const chapterIndexRef = useRef(0);
  const paragraphsRef = useRef<Paragraph[]>([]);
  const chaptersRef = useRef<{ title: string; index: number }[]>([]);

  // ── Load providers on mount ──────────────────────────────────────────
  useEffect(() => {
    (async () => {
      const ps = await manager.loadProviders();
      setProviders(ps);
      // If the stored provider isn't in the list, fall back to first enabled.
      const enabledNames = ps.filter((p) => p.enabled).map((p) => p.name);
      if (!enabledNames.includes(provider) && enabledNames.length > 0) {
        setProvider(enabledNames[0]);
      }
    })();
    return () => {
      // 页面卸载只解绑事件，不停止全局播放（mini 播放器接管）。
      manager.setCallbacks({});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager]);

  // ── Load voices when provider or language changes ────────────────────
  useEffect(() => {
    if (!provider) return;
    let cancelled = false;
    (async () => {
      setVoicesLoading(true);
      try {
        const vs = await manager.loadVoices(provider, language);
        if (cancelled) return;
        setVoices(vs);
        // 无已选音色或已选音色不在列表中时，默认云扬（其次中文音色）
        if (!voiceId || !vs.find((v) => v.id === voiceId)) {
          setVoiceId(pickDefaultVoiceId(vs));
        }
      } finally {
        if (!cancelled) setVoicesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager, provider, language]);

  // ── Sync config into manager so it persists for subsequent calls ─────
  useEffect(() => {
    manager.setConfig({
      provider,
      voiceId,
      rate,
      volume,
      bookId: book?.id || bookIdRef.current,
      chapterIndex: chapterIndexRef.current,
    });
    // Live rate/volume adjustments while audio is playing
    if (manager.getState() === "playing" || manager.getState() === "paused") {
      manager.setRate(rate);
      manager.setVolume(volume);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager, provider, voiceId, rate, volume, book?.id]);

  // ── Flush progress when the page is closed or refreshed ─────────────
  useEffect(() => {
    const handleBeforeUnload = () => {
      void manager.stop();
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [manager]);

  // ── Book + chapter fetch ─────────────────────────────────────────────
  useEffect(() => {
    const fetchAll = async () => {
      if (!id) return;
      setIsLoading(true);
      try {
        const apiClient = getApiClient();
        const r = await apiClient.getBook(id);
        if (!r.success || !r.data) {
          setError(r.error || "加载书籍失败");
          return;
        }
        // 切换到另一本书时先停掉旧书，避免音频与页面内容错位。
        const prior = manager.getSnapshot();
        if (
          prior.isActive &&
          prior.context.bookId &&
          prior.context.bookId !== r.data.id
        ) {
          await manager.stop();
        }
        setBook(r.data);
        bookIdRef.current = r.data.id;
        manager.setPlaybackContext({ bookId: r.data.id, bookTitle: r.data.title });

        const chRes = await apiClient.getChapters(id);
        if (!chRes.success || !chRes.data || chRes.data.length === 0) {
          setError("本书暂无章节内容，请先解析章节。");
          return;
        }
        setChapters(chRes.data);
        chaptersRef.current = chRes.data;

        // 从 mini 播放器跳回时，全局播放仍在继续。直接接管现有状态，
        // 不能走下面的云端进度恢复，否则会用旧进度覆盖正在播放的段落。
        const snap = manager.getSnapshot();
        const liveParagraphs = manager.getParagraphs();
        if (
          snap.isActive &&
          snap.context.bookId === id &&
          liveParagraphs.length > 0
        ) {
          const liveCi = snap.context.chapterIndex ?? 0;
          setChapterIndex(liveCi);
          chapterIndexRef.current = liveCi;
          setChapterTitle(
            snap.context.chapterTitle ||
              chRes.data.find((c) => c.index === liveCi)?.title ||
              "",
          );
          setParagraphs(liveParagraphs);
          paragraphsRef.current = liveParagraphs;
          paragraphRefs.current = new Array(liveParagraphs.length).fill(null);
          setProgress(snap.progress);
          setState(snap.state);
          manager.setCallbacks({
            onStart: () => setState("playing"),
            onPause: () => setState("paused"),
            onResume: () => setState("playing"),
            onEnd: () => setState("idle"),
            onError: (e) => {
              setError(e.message || "朗读失败");
              setState("error");
            },
            onProgress: (p) => setProgress(p),
            onParagraphChange: (idx) =>
              setProgress((prev) => ({ ...prev, paragraphIndex: idx })),
          });
          setIsLoading(false);
          return;
        }

        // Chapter index + resume decision:
        //   source=reader → start from the chapter currently being read;
        //                   resume only if it is also the last half-listened chapter.
        //   source=detail → resume the latest TTS progress across all chapters.
        //   otherwise     → legacy behaviour (?ci > last-read > tts progress > 0).
        const source = searchParams.get("source");
        const ciParam = searchParams.get("ci");
        const parsedCi = ciParam !== null ? parseInt(ciParam, 10) : NaN;
        const hasCi = Number.isFinite(parsedCi) && parsedCi >= 0;
        console.log("[Reader-TTS] source:", source, "URL ciParam:", ciParam);

        // 上次听书位置：全书 TTS 进度里 updatedAt 最新的一条
        let lastRec: TtsProgressRecord | null = null;
        if (source === "reader" || source === "detail") {
          try {
            const allRes = await apiClient.getTtsProgress(id);
            const list: TtsProgressRecord[] = Array.isArray(allRes.data)
              ? allRes.data
              : allRes.data
                ? [allRes.data]
                : [];
            lastRec =
              [...list].sort(
                (a, b) =>
                  new Date(b.updatedAt).getTime() -
                  new Date(a.updatedAt).getTime(),
              )[0] || null;
          } catch (e) {
            console.error("[Reader-TTS] getTtsProgress error:", e);
          }
        }

        let ci = 0;
        // 是否恢复该章的段落进度；false 表示从章节开头播放
        let resume = true;
        if (source === "reader") {
          // 从阅读页进入：以当前阅读章节为准；若它正好是上次听到一半的章则续听，否则从本章开头
          ci = hasCi ? parsedCi : 0;
          if (lastRec && lastRec.chapterIndex === ci) {
            resume =
              (lastRec.paragraphIndex || 0) > 0 ||
              (lastRec.audioOffsetMs || 0) > 0;
          } else {
            resume = false;
          }
        } else if (source === "detail") {
          // 从书籍详情页进入：跨章恢复上次听书位置
          ci =
            lastRec && lastRec.chapterIndex >= 0
              ? lastRec.chapterIndex
              : hasCi
                ? parsedCi
                : 0;
          resume = true;
        } else if (hasCi) {
          ci = parsedCi;
        } else {
          try {
            const lastRes = await apiClient.getBookLastRead(id);
            console.log("[Reader-TTS] getBookLastRead res:", lastRes);
            if (lastRes.success && lastRes.data) {
              ci = lastRes.data.chapterIndex;
            } else {
              const allRes = await apiClient.getTtsProgress(id);
              if (
                allRes.success &&
                Array.isArray(allRes.data) &&
                allRes.data.length > 0
              ) {
                const latest = [...allRes.data].sort(
                  (a, b) =>
                    new Date(b.updatedAt).getTime() -
                    new Date(a.updatedAt).getTime(),
                )[0];
                ci = latest.chapterIndex;
              }
            }
          } catch (e) {
            console.error("[Reader-TTS] getBookLastRead error:", e);
          }
        }
        console.log(
          "[Reader-TTS] resolved ci:",
          ci,
          "resume:",
          resume,
          "chapters:",
          chRes.data.length,
        );
        ci = Math.max(0, Math.min(ci, chRes.data.length - 1));
        console.log("[Reader-TTS] clamped ci:", ci);
        // skipEmpty: true on initial open so EPUBs that start with a
        // cover/copyright page silently advance to the first chapter
        // with readable text. User-driven navigation later
        // (chapter picker, deep-link, queue-end auto-advance) keeps
        // its original ci.
        await loadChapter(apiClient, id, ci, { skipEmpty: true, resume });
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setIsLoading(false);
      }
    };
    fetchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const loadChapter = async (
    apiClient: ReturnType<typeof getApiClient>,
    bookId: string,
    ci: number,
    options: { skipEmpty?: boolean; resume?: boolean } = {},
  ) => {
    setChapterIndex(ci);
    chapterIndexRef.current = ci;
    manager.setConfig({ chapterIndex: ci });
    let r = await apiClient.getChapterParagraphs(bookId, ci);
    let effectiveCi = ci;
    // Some EPUBs open with cover/copyright/TOC pages that contain no
    // readable text. When the user hasn't explicitly asked for that
    // chapter (deep-link or manual selection), silently advance to the
    // next chapter that actually has paragraphs so the TTS screen
    // doesn't fall into its empty-state UI. User-initiated navigation
    // (URL ?ci=N, chapter picker, queue end) is still honoured verbatim.
    if (
      options.skipEmpty &&
      (!r.success || !r.data || r.data.paragraphs.length === 0) &&
      chaptersRef.current.length > 1
    ) {
      for (let i = ci + 1; i < chaptersRef.current.length; i++) {
        const tryRes = await apiClient.getChapterParagraphs(bookId, i);
        if (
          tryRes.success &&
          tryRes.data &&
          tryRes.data.paragraphs.length > 0
        ) {
          console.log(
            `[Reader-TTS] Chapter ${ci} has no readable text; auto-advancing to ${i}`,
          );
          effectiveCi = i;
          setChapterIndex(i);
          chapterIndexRef.current = i;
          manager.setConfig({ chapterIndex: i });
          r = tryRes;
          break;
        }
      }
    }
    if (!r.success || !r.data) {
      showError(r.error || "加载章节失败");
      return;
    }
    setChapterTitle(r.data.title);
    manager.setPlaybackContext({ chapterIndex: effectiveCi, chapterTitle: r.data.title });
    setParagraphs(r.data.paragraphs);
    paragraphsRef.current = r.data.paragraphs;
    paragraphRefs.current = new Array(r.data.paragraphs.length).fill(null);

    // Default reset values for the chapter (used when no saved progress
    // exists). We'll either commit these or overwrite paragraphIndex
    // with the cloud-saved value below — in a single setProgress call
    // so the two updates can't be merged away by React.
    let resumeParaIdx = 0;
    let resumeOffset = 0;

    // Resume from saved cloud progress (cross-device sync).
    // resume=false: 从章节开头播放，跳过云端段落/音色恢复（阅读页进入但当前章非上次听书章）
    if (options.resume !== false) {
      try {
        const p = await apiClient.getTtsProgress(bookId, effectiveCi);
        if (p.success && p.data && !Array.isArray(p.data)) {
          const rec = p.data as TtsProgressRecord;
          // Apply the saved voice/provider into the manager IMMEDIATELY
          // (don't wait for the React effect on the next render) so the
          // very first play() after load uses the right voice. Otherwise
          // play() reads cfg.voiceId which still holds the *previous*
          // session's value, and the new voice doesn't take effect until
          // the user manually reselects.
          if (rec.provider) manager.setProvider(rec.provider);
          if (rec.voice) manager.setVoice(rec.voice);
          if (rec.provider) {
            setProvider(rec.provider);
            // Re-fetch the voice list under the right provider, then
            // re-apply the saved voice id once voices arrive.
            const vs = await manager.loadVoices(rec.provider);
            setVoices(vs);
            if (rec.voice) setVoiceId(rec.voice);
          }
          // Clamp saved paragraph index against the freshly loaded chapter
          // (chapter length may have changed since the progress was saved).
          resumeParaIdx = Math.max(
            0,
            Math.min(rec.paragraphIndex, r.data!.paragraphs.length - 1),
          );
          resumeOffset = Math.max(0, rec.audioOffsetMs || 0);
        }
      } catch {
        /* fall back to defaults */
      }
    }

    setProgress({
      paragraphIndex: resumeParaIdx,
      totalParagraphs: r.data!.paragraphs.length,
      paragraphProgress: 0,
      chapterProgress: resumeParaIdx / Math.max(1, r.data!.paragraphs.length),
      currentText: "",
      isPlaying: false,
    });
    setResumeOffsetMs(resumeOffset);
  };

  // ── Playback handlers ────────────────────────────────────────────────
  const handlePlayPause = useCallback(async () => {
    if (!paragraphs.length) return;
    if (state === "playing") {
      manager.pause();
      return;
    }
    if (state === "paused") {
      manager.resume();
      return;
    }
    // idle / error → start. The first time after loading a chapter
    // with saved progress, resumeOffsetMs holds the byte offset within
    // the saved paragraph so playback picks up mid-sentence.
    //
    // IMPORTANT: read provider/voiceId/rate/volume from the manager
    // (not from useState) — loadChapter() may have just updated
    // manager.cfg via setProvider()/setVoice() before this useState
    // batch has flushed, in which case React would hand us the
    // previous session's voice here and re-cache stale audio.
    const cfg = manager.getConfig();
    const overrides: TTSOverrides = {
      provider: cfg.provider,
      voiceId: cfg.voiceId,
      rate: cfg.rate,
      volume: cfg.volume,
    };
    const offsetMs = resumeOffsetMs;
    setResumeOffsetMs(0);
    await manager.play(
      paragraphs,
      progress.paragraphIndex,
      {
        onStart: () => setState("playing"),
        onPause: () => setState("paused"),
        onResume: () => setState("playing"),
        onEnd: async () => {
          setState("idle");
          // Auto-advance to next chapter when current chapter ends
          const nextChapterIndex = chapterIndexRef.current + 1;
          if (nextChapterIndex < chaptersRef.current.length) {
            const apiClient = getApiClient();
            await loadChapter(apiClient, bookIdRef.current!, nextChapterIndex);
            // Update URL to reflect new chapter
            navigate(`/book/${bookIdRef.current}/tts?ci=${nextChapterIndex}`, {
              replace: true,
            });
            // Wait for state to settle then start playing with fresh paragraphs
            setTimeout(() => {
              const cfg = manager.getConfig();
              const freshOverrides = {
                provider: cfg.provider,
                voiceId: cfg.voiceId,
                rate: cfg.rate,
                volume: cfg.volume,
              };
              manager
                .play(
                  paragraphsRef.current,
                  0,
                  {
                    onStart: () => setState("playing"),
                    onPause: () => setState("paused"),
                    onResume: () => setState("playing"),
                    onEnd: () => setState("idle"),
                    onError: (e) => {
                      showError(e.message || "朗读失败");
                      setState("error");
                    },
                    onProgress: (p) => setProgress(p),
                    onParagraphChange: (idx) =>
                      setProgress((prev) => ({ ...prev, paragraphIndex: idx })),
                  },
                  freshOverrides,
                  0,
                )
                .catch((e) =>
                  console.error("Auto-play next chapter failed", e),
                );
            }, 800);
          }
        },
        onError: (e) => {
          showError(e.message || "朗读失败");
          setState("error");
        },
        onProgress: (p) => setProgress(p),
        onParagraphChange: (idx) =>
          setProgress((prev) => ({ ...prev, paragraphIndex: idx })),
      },
      overrides,
      offsetMs,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    manager,
    paragraphs,
    progress.paragraphIndex,
    state,
    provider,
    voiceId,
    rate,
    volume,
    resumeOffsetMs,
  ]);

  const handleSkipBack = useCallback(() => {
    if (progress.paragraphIndex > 0) {
      manager.jumpTo(progress.paragraphIndex - 1);
    }
  }, [manager, progress.paragraphIndex]);

  const handleSkipForward = useCallback(() => {
    if (progress.paragraphIndex < paragraphs.length - 1) {
      manager.jumpTo(progress.paragraphIndex + 1);
    }
  }, [manager, progress.paragraphIndex, paragraphs.length]);

  const handleSeek = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const ratio = Math.max(0, Math.min(1, x / rect.width));
      manager.seek(ratio);
    },
    [manager],
  );

  const handleChapterChange = useCallback(
    async (ci: number) => {
      if (ci === chapterIndex) return;
      await manager.stop();
      setState("idle");
      const apiClient = getApiClient();
      await loadChapter(apiClient, bookIdRef.current!, ci);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chapterIndex, manager],
  );

  // ── Persist settings to localStorage on change ──────────────────────
  useEffect(() => {
    const cfg: StoredTtsConfig = { provider, voiceId, rate, volume };
    try {
      localStorage.setItem(TTS_CONFIG_KEY, JSON.stringify(cfg));
    } catch {
      /* ignore */
    }
  }, [provider, voiceId, rate, volume]);

  useEffect(() => {
    try {
      if (language) localStorage.setItem(TTS_LANG_KEY, language);
    } catch {
      /* ignore */
    }
  }, [language]);

  // ── Scroll active paragraph into view ───────────────────────────────
  useEffect(() => {
    const el = paragraphRefs.current[progress.paragraphIndex];
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [progress.paragraphIndex]);

  // ── Error banner auto-dismiss ────────────────────────────────────────
  useEffect(() => {
    if (!error || errorNonce === 0) return;
    const t = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(t);
  }, [error, errorNonce]);

  const showError = useCallback((msg: string) => {
    setError(msg);
    setErrorNonce((n) => n + 1);
  }, []);

  // 试听当前选中的音色（不影响正在播放的章节音频）
  const handlePreviewVoice = useCallback(async () => {
    if (isPreviewing) {
      stopPreviewRef.current?.();
      stopPreviewRef.current = null;
      setIsPreviewing(false);
      return;
    }
    setIsPreviewing(true);
    try {
      stopPreviewRef.current = await speakPreview({
        provider,
        voiceId,
        rate,
        volume,
        onEnd: () => {
          stopPreviewRef.current = null;
          setIsPreviewing(false);
        },
      });
    } catch (e) {
      stopPreviewRef.current = null;
      setIsPreviewing(false);
      showError(`试听失败：${(e as Error).message}`);
    }
  }, [isPreviewing, provider, voiceId, rate, volume, showError]);

  // ── Sleep timer ──────────────────────────────────────────────────────
  useEffect(() => {
    if (sleepMinutes <= 0) {
      setSleepRemaining(0);
      return;
    }
    setSleepRemaining(sleepMinutes * 60);
    const interval = setInterval(() => {
      setSleepRemaining((s) => {
        if (s <= 1) {
          // Time's up — pause playback
          manager.pause();
          setSleepMinutes(0);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [sleepMinutes, manager]);

  // ── Keyboard shortcuts ───────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (e.key === " ") {
        e.preventDefault();
        handlePlayPause();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleSkipBack();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleSkipForward();
      } else if (e.key === "Escape") {
        if (showChapterPanel) setShowChapterPanel(false);
        else if (openPopover) setOpenPopover(null);
        else if (sleepMinutes > 0) setSleepMinutes(0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handlePlayPause,
    handleSkipBack,
    handleSkipForward,
    showChapterPanel,
    openPopover,
    sleepMinutes,
  ]);


  // 剩余时长估算：约 4.2 字/秒（中文 1.0x），仅用于展示
  const remainingSeconds = useMemo(() => {
    if (!paragraphs.length) return 0;
    let chars = 0;
    const idx = Math.max(
      0,
      Math.min(progress.paragraphIndex, paragraphs.length - 1),
    );
    const cur = paragraphs[idx];
    if (cur) {
      chars +=
        cur.text.length *
        (1 - Math.max(0, Math.min(1, progress.paragraphProgress || 0)));
    }
    for (let i = idx + 1; i < paragraphs.length; i++) {
      chars += paragraphs[i].text.length;
    }
    const charsPerSec = 4.2 * Math.max(0.5, rate);
    return Math.max(0, Math.round(chars / charsPerSec));
  }, [paragraphs, progress.paragraphIndex, progress.paragraphProgress, rate]);

  // B 主题声波条（32 条，中间高两侧低；固定参数避免每次渲染抖动）
  const bWaveBars = useMemo(
    () =>
      Array.from({ length: 32 }, (_, i) => {
        const d = Math.abs(i - 15.5) / 15.5;
        return {
          height: 18 + (1 - d) * 82,
          delay: Number((i * 0.035).toFixed(2)),
          duration: Number(
            (0.9 + Math.abs(Math.sin(i * 1.7)) * 0.7).toFixed(2),
          ),
        };
      }),
    [],
  );

  const formatRemaining = (sec: number) => {
    if (sec <= 0) return "即将读完";
    if (sec < 60) return `剩余 ${sec} 秒`;
    if (sec < 3600) return `剩余 ${Math.ceil(sec / 60)} 分钟`;
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return m > 0 ? `剩余 ${h} 小时 ${m} 分钟` : `剩余 ${h} 小时`;
  };

  // ── Render ───────────────────────────────────────────────────────────
  if (isLoading) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center bg-gray-50 dark:bg-gray-900">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-4 border-blue-500 border-t-transparent mx-auto" />
          <p className="mt-4 text-gray-600 dark:text-gray-400">加载听书内容…</p>
        </div>
      </div>
    );
  }
  if (!book) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center bg-gray-50 dark:bg-gray-900">
        <div className="text-center max-w-md mx-auto px-4">
          <BookOpen className="w-16 h-16 text-red-400 mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white mb-2">
            {error || "书籍不存在"}
          </h2>
          <button
            onClick={() => navigate("/library")}
            className="px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600"
          >
            返回书库
          </button>
        </div>
      </div>
    );
  }

  const providerLabel = (name: string) => {
    if (name === "edge") return "Microsoft Edge TTS";
    if (name === "mi") return "小米 TTS";
    return name;
  };
  const providerShortLabel = (name: string) => {
    if (name === "edge") return "Edge";
    if (name === "mi") return "小米";
    return name;
  };

  const formatSleepRemaining = () => {
    const m = Math.floor(sleepRemaining / 60);
    const s = sleepRemaining % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
  };
  const formatSleepShort = () => {
    const m = Math.floor(sleepRemaining / 60);
    return m >= 1 ? `${m}m` : `${sleepRemaining}s`;
  };

  const handleBack = () => {
    const offsetMs = manager.getCurrentOffsetMs();
    console.log("[Reader-TTS] back clicked", {
      bookId: book.id,
      chapterIndex: chapterIndexRef.current,
      paragraphIndex: progress.paragraphIndex,
      offsetMs,
    });
    // 不停止播放：返回后由全局 mini 播放器继续展示与控制。
    // Ensure the global last-read pointer is flushed even if
    // the manager's internal config lacked a bookId.
    if (book.id) {
      const apiClient = getApiClient();
      console.log("[Reader-TTS] sending saveBookLastRead", {
        bookId: book.id,
        chapterIndex: chapterIndexRef.current,
        paragraphIndex: progress.paragraphIndex,
        audioOffsetMs: offsetMs,
      });
      void apiClient
        .saveBookLastRead({
          bookId: book.id,
          chapterIndex: chapterIndexRef.current,
          paragraphIndex: progress.paragraphIndex,
          audioOffsetMs: offsetMs,
        })
        .then((r) => console.log("[Reader-TTS] saveBookLastRead result", r))
        .catch((e) =>
          console.error("[Reader-TTS] saveBookLastRead error", e),
        );
    } else {
      console.warn("[Reader-TTS] no book.id, skipping last-read");
    }
    navigate(-1);
  };

  // ── Derived UI values ────────────────────────────────────────────────
  const isPlaying = state === "playing";
  const totalParas = Math.max(
    1,
    paragraphs.length || progress.totalParagraphs || 0,
  );
  const currentParaIdx = Math.max(
    0,
    Math.min(progress.paragraphIndex, Math.max(0, paragraphs.length - 1)),
  );
  const currentParaNo = Math.min(progress.paragraphIndex + 1, totalParas);
  const chapterRatio = Math.max(0, Math.min(1, progress.chapterProgress || 0));
  const progressPct = chapterRatio * 100;
  const percentLabel = Math.round(progressPct);
  const chapterTitleDisplay =
    chapterTitle || chapters[chapterIndex]?.title || "未命名章节";
  const cleanChapterTitle =
    chapterTitleDisplay
      .replace(
        /^\s*第[0-9零〇一二三四五六七八九十百千两]+[章节回卷][\s:：·.、-]*/,
        "",
      )
      .trim() || chapterTitleDisplay;
  const chapterNoLabel = `第 ${chapterIndex + 1} 章`;
  const currentVoice = voices.find((v) => v.id === voiceId);
  const voiceName = currentVoice?.name || (voiceId ? voiceId : "默认音色");

  const remainingLabel = formatRemaining(remainingSeconds);
  const statusLabel =
    state === "loading" ? "正在合成…" : isPlaying ? "正在朗读" : "已暂停";

  const playIcon =
    state === "loading" ? (
      <RotateCcw className="ic animate-spin" />
    ) : isPlaying ? (
      <Pause className="ic" fill="currentColor" stroke="none" />
    ) : (
      <Play className="ic" fill="currentColor" stroke="none" />
    );

  const previewIcon = isPreviewing ? (
    <Square className="w-3.5 h-3.5" />
  ) : (
    <Volume2 className="w-4 h-4" />
  );

  const handleSleepButton = () => {
    if (openPopover === "sleep") {
      setOpenPopover(null);
      return;
    }
    setPendingSleepMinutes(sleepMinutes > 0 ? sleepMinutes : "custom");
    setCustomSleepInput(sleepMinutes > 0 ? String(sleepMinutes) : "");
    setOpenPopover("sleep");
  };

  const togglePopover = (kind: PopoverKind) =>
    setOpenPopover((prev) => (prev === kind ? null : kind));

  // ── Read body ────────────────────────────────────────────────────────
  const renderReadBody = () => {
    if (paragraphs.length === 0) {
      return (
        <div className="tts-empty">
          <FileText className="ic" />
          <p>无法提取文本内容</p>
        </div>
      );
    }
    return (
      <div className="read-body">
        {paragraphs.map((p, idx) => {
          const isCurrent = idx === progress.paragraphIndex;
          const cls = isCurrent ? "now" : idx < progress.paragraphIndex ? "past" : "";
          let content: React.ReactNode = p.text;
          if (isCurrent) {
            const ratio = Math.max(
              0,
              Math.min(1, progress.paragraphProgress || 0),
            );
            const litLen = Math.round(p.text.length * ratio);
            if (litLen > 0) {
              content = (
                <>
                  <span className="lit">{p.text.slice(0, litLen)}</span>
                  {p.text.slice(litLen)}
                </>
              );
            }
          }
          return (
            <p
              key={p.id}
              ref={(el) => {
                paragraphRefs.current[idx] = el;
              }}
              data-paragraph-id={p.id}
              onClick={() => manager.jumpTo(idx)}
              title="点击从本段开始朗读"
              className={cls}
            >
              {content}
            </p>
          );
        })}
      </div>
    );
  };

  // ── Popover renderers ────────────────────────────────────────────────
  const renderSpeedPopover = (
    align: "left" | "center" | "right" = "center",
    below = false,
  ) => {
    if (openPopover !== "speed") return null;
    return (
      <TtsPopover align={align} below={below} onClose={() => setOpenPopover(null)}>
        <div className="tts-speed-list">
          {[0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0].map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => {
                setRate(r);
                setOpenPopover(null);
              }}
              className={`tts-speed-opt${rate === r ? " is-active" : ""}`}
            >
              {r.toFixed(1)}×
            </button>
          ))}
        </div>
      </TtsPopover>
    );
  };

  const renderVoiceRow = () => (
    <div className="tts-voice-row">
      <select
        className="tts-select"
        value={voiceId}
        onChange={(e) => setVoiceId(e.target.value)}
        disabled={voicesLoading}
      >
        <option value="">默认</option>
        {voices.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name} ({v.language || v.lang || ""})
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={handlePreviewVoice}
        disabled={voicesLoading}
        title={isPreviewing ? "停止试听" : "试听当前音色"}
        className="tts-preview-icon"
      >
        {previewIcon}
      </button>
    </div>
  );

  const renderVoicePopover = (
    align: "left" | "center" | "right" = "center",
    below = false,
  ) => {
    if (openPopover !== "voice") return null;
    return (
      <TtsPopover
        kind="voice"
        align={align}
        below={below}
        onClose={() => setOpenPopover(null)}
      >
        <p className="tts-pop-title">音色</p>
        {renderVoiceRow()}
        <p className="tts-hint">仅对当前听书生效，不影响全局默认。</p>
      </TtsPopover>
    );
  };

  const renderSettingsPopover = (
    align: "left" | "center" | "right" = "center",
    below = false,
  ) => {
    if (openPopover !== "settings") return null;
    return (
      <TtsPopover
        kind="settings"
        align={align}
        below={below}
        onClose={() => setOpenPopover(null)}
      >
        <p className="tts-pop-title">朗读设置</p>
        <div className="tts-field">
          <label className="tts-label">语言筛选</label>
          <select
            className="tts-select"
            value={language || ""}
            onChange={(e) => setLanguage(e.target.value || undefined)}
          >
            <option value="">全部</option>
            <option value="zh">中文</option>
            <option value="en">英语</option>
            <option value="ja">日语</option>
            <option value="ko">韩语</option>
            <option value="fr">法语</option>
            <option value="de">德语</option>
          </select>
        </div>
        <div className="tts-field">
          <label className="tts-label">服务商</label>
          <select
            className="tts-select"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
          >
            {providers.length === 0 ? (
              <option value={provider}>{providerLabel(provider)}</option>
            ) : (
              providers.map((p) => (
                <option key={p.name} value={p.name} disabled={!p.enabled}>
                  {providerLabel(p.name)}
                  {p.status === "needs_config" ? " *" : ""}
                </option>
              ))
            )}
          </select>
        </div>
        <div className="tts-field">
          <label className="tts-label">语音</label>
          {renderVoiceRow()}
        </div>
        <p className="tts-hint">仅对当前听书生效，不影响全局默认。</p>
      </TtsPopover>
    );
  };

  const renderSleepPopover = (
    align: "left" | "center" | "right" = "center",
    below = false,
  ) => {
    if (openPopover !== "sleep") return null;
    return (
      <TtsPopover
        kind="sleep"
        align={align}
        below={below}
        onClose={() => setOpenPopover(null)}
      >
        <p className="tts-pop-title">定时关闭</p>
        {sleepMinutes > 0 && (
          <p className="tts-sleep-current">
            当前：{formatSleepRemaining()} 后停止
          </p>
        )}
        <div className="tts-sleep-presets">
          {[30, 60, 120].map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                setPendingSleepMinutes(m);
                setCustomSleepInput("");
              }}
              className={`tts-sleep-preset${
                pendingSleepMinutes === m ? " is-active" : ""
              }`}
            >
              {m < 60 ? `${m}分` : `${m / 60}小时`}
            </button>
          ))}
        </div>
        <div className="tts-field">
          <label className="tts-label">自定义（分钟）</label>
          <input
            type="number"
            min={1}
            max={600}
            value={pendingSleepMinutes === "custom" ? customSleepInput : ""}
            onFocus={() => {
              if (pendingSleepMinutes !== "custom") {
                setPendingSleepMinutes("custom");
                setCustomSleepInput("");
              }
            }}
            onChange={(e) => {
              setPendingSleepMinutes("custom");
              setCustomSleepInput(e.target.value);
            }}
            placeholder="例如 45"
            className="tts-input"
          />
        </div>
        <div className="tts-sleep-actions">
          <button
            type="button"
            className="tts-btn tts-btn-primary"
            onClick={() => {
              const mins =
                pendingSleepMinutes === "custom"
                  ? parseInt(customSleepInput, 10)
                  : pendingSleepMinutes;
              if (!mins || mins <= 0) return;
              setSleepMinutes(mins);
              setOpenPopover(null);
            }}
          >
            确定
          </button>
          {sleepMinutes > 0 && (
            <button
              type="button"
              className="tts-btn tts-btn-danger"
              onClick={() => {
                setSleepMinutes(0);
                setOpenPopover(null);
              }}
            >
              取消
            </button>
          )}
          <button
            type="button"
            className="tts-btn"
            onClick={() => setOpenPopover(null)}
          >
            关闭
          </button>
        </div>
      </TtsPopover>
    );
  };

  // ── Chapter drawer ───────────────────────────────────────────────────
  const renderChapterDrawer = () => {
    if (!showChapterPanel) return null;
    return (
      <div className="tts-drawer-mask" role="dialog" aria-modal="true">
        <div
          className="tts-drawer-backdrop"
          onClick={() => setShowChapterPanel(false)}
        />
        <aside className="tts-drawer">
          <div className="tts-drawer-head">
            <h3>章节列表</h3>
            <button
              type="button"
              onClick={() => setShowChapterPanel(false)}
              className="tts-drawer-close"
              aria-label="关闭"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="tts-drawer-body">
            {chapters.length === 0 ? (
              <div className="tts-drawer-empty">暂无章节</div>
            ) : (
              <ul className="tts-drawer-list">
                {chapters.map((c) => {
                  const isActive = c.index === chapterIndex;
                  return (
                    <li key={c.index}>
                      <button
                        type="button"
                        onClick={() => {
                          handleChapterChange(c.index);
                          setShowChapterPanel(false);
                        }}
                        className={`tts-drawer-item${
                          isActive ? " is-active" : ""
                        }`}
                      >
                        <span className="no">{c.index + 1}</span>
                        <span>{c.title}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </div>
    );
  };

  // ── Track bar (shared markup per theme with theme-specific classes) ──
  const trackHandlers = {
    onClick: handleSeek,
    role: "slider" as const,
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    "aria-valuenow": percentLabel,
  };

  // ── Theme A · 纸感 ───────────────────────────────────────────────────
  const renderPaper = () => (
    <>
      <div className="a-topbar">
        <button type="button" className="a-back" onClick={handleBack}>
          <ArrowLeft className="ic" />
          返回书架
        </button>
        <div className="a-book">
          <b>{book.title}</b>
          <i>{book.author || "未知作者"}</i>
        </div>
        <div className="a-right">
          <button
            type="button"
            className="a-chip"
            onClick={() => setShowChapterPanel(true)}
            disabled={chapters.length === 0}
          >
            <List className="ic" />
            章节目录
          </button>
          <div className="tts-anchor">
            <button type="button" className="a-chip" onClick={handleSleepButton}>
              <Clock className="ic" />
              {sleepMinutes > 0 ? `定时 ${formatSleepShort()}` : "定时关闭"}
            </button>
            {renderSleepPopover("right", true)}
          </div>
        </div>
      </div>
      <main className="a-read">
        <div className="a-inner">
          <div className="a-kicker">
            <em>{chapterNoLabel}</em>
            <span>
              {cleanChapterTitle} · {String(chapterIndex + 1).padStart(2, "0")}
            </span>
          </div>
          {renderReadBody()}
        </div>
      </main>
      <footer className="a-player">
        <div className="a-disc">
          <div className="a-art">{book.title.charAt(0)}</div>
          <span className="a-hole" />
        </div>
        <div className="a-info">
          <div className="t1">{chapterTitleDisplay}</div>
          <div className="t2">
            <span className="a-live">
              <b />
            </span>
            {statusLabel} · {voiceName}
          </div>
        </div>
        <div className="a-mid">
          <div className="a-trackrow">
            <div className="a-wave">
              <i />
              <i />
              <i />
              <i />
              <i />
            </div>
            <div className="a-track" {...trackHandlers}>
              <div className="a-fill" style={{ width: `${progressPct}%` }} />
              <div className="a-knob" style={{ left: `${progressPct}%` }} />
            </div>
            <div className="tts-anchor">
              <button
                type="button"
                className="a-ib txt"
                onClick={() => togglePopover("speed")}
                title="倍速"
              >
                {rate.toFixed(1)}×
              </button>
              {renderSpeedPopover("center")}
            </div>
          </div>
          <div className="a-meta">
            <span>
              第 {currentParaNo} 段 / {totalParas} 段
            </span>
            <span>
              {remainingLabel} · {percentLabel}%
            </span>
          </div>
        </div>
        <div className="a-ctrls">
          <button
            type="button"
            className="a-ib"
            onClick={handleSkipBack}
            disabled={progress.paragraphIndex <= 0}
            title="上一段"
            aria-label="上一段"
          >
            <SkipBack className="ic" />
          </button>
          <button
            type="button"
            className="a-play"
            onClick={handlePlayPause}
            disabled={state === "loading" || paragraphs.length === 0}
            title={isPlaying ? "暂停" : "播放"}
            aria-label={isPlaying ? "暂停" : "播放"}
          >
            {playIcon}
          </button>
          <button
            type="button"
            className="a-ib"
            onClick={handleSkipForward}
            disabled={progress.paragraphIndex >= paragraphs.length - 1}
            title="下一段"
            aria-label="下一段"
          >
            <SkipForward className="ic" />
          </button>
          <div className="a-sep" />
          <div className="tts-anchor">
            <button
              type="button"
              className="a-ib"
              onClick={() => togglePopover("voice")}
              title="音色"
              aria-label="音色"
            >
              <Volume2 className="ic" />
            </button>
            {renderVoicePopover("right")}
          </div>
          <div className="tts-anchor">
            <button
              type="button"
              className="a-ib"
              onClick={() => togglePopover("settings")}
              title="朗读设置"
              aria-label="朗读设置"
            >
              <SlidersHorizontal className="ic" />
            </button>
            {renderSettingsPopover("right")}
          </div>
        </div>
      </footer>
    </>
  );

  // ── Theme B · 暗夜玻璃 ───────────────────────────────────────────────
  const renderGlass = () => (
    <>
      <div className="b-topbar">
        <button type="button" className="b-back" onClick={handleBack}>
          <ArrowLeft className="ic" />
          返回书架
        </button>
        <div className="b-book">
          <b>{book.title}</b>
          <i>{book.author || "未知作者"}</i>
        </div>
        <div className="b-right">
          <button
            type="button"
            className="b-chip"
            onClick={() => setShowChapterPanel(true)}
            disabled={chapters.length === 0}
          >
            <List className="ic" />
            目录
          </button>
          <div className="tts-anchor">
            <button type="button" className="b-chip" onClick={handleSleepButton}>
              <Clock className="ic" />
              {sleepMinutes > 0 ? formatSleepShort() : "定时"}
            </button>
            {renderSleepPopover("right", true)}
          </div>
        </div>
      </div>
      <main className="b-read">
        <div className="b-inner">
          <div className="b-kicker">
            <em>{chapterNoLabel}</em>
            <span>{cleanChapterTitle} · {String(chapterIndex + 1).padStart(2, "0")}</span>
          </div>
          {renderReadBody()}
        </div>
      </main>
      <footer className="b-player">
        <div className="b-cover">{book.title.charAt(0)}</div>
        <div className="b-info">
          <div className="t1">{chapterTitleDisplay}</div>
          <div className="t2">
            <span className="b-live" />
            {statusLabel} · {voiceName}
          </div>
        </div>
        <div className="b-mid">
          <div className="b-wave">
            {bWaveBars.map((bar, i) => (
              <i
                key={i}
                className={i / bWaveBars.length < chapterRatio ? "play" : undefined}
                style={{
                  height: `${bar.height}%`,
                  animationDelay: `${bar.delay}s`,
                  animationDuration: `${bar.duration}s`,
                }}
              />
            ))}
          </div>
          <div className="b-track" {...trackHandlers}>
            <div className="b-fill" style={{ width: `${progressPct}%` }} />
            <div className="b-knob" style={{ left: `${progressPct}%` }} />
          </div>
          <div className="b-meta">
            <span>
              第 {currentParaNo} 段 / {totalParas} 段 · {percentLabel}%
            </span>
            <span>{remainingLabel}</span>
          </div>
        </div>
        <div className="b-ctrls">
          <div className="tts-anchor">
            <button
              type="button"
              className="b-pill"
              onClick={() => togglePopover("speed")}
              title="倍速"
            >
              {rate.toFixed(1)}×
            </button>
            {renderSpeedPopover("center")}
          </div>
          <button
            type="button"
            className="b-ib"
            onClick={handleSkipBack}
            disabled={progress.paragraphIndex <= 0}
            title="上一段"
            aria-label="上一段"
          >
            <SkipBack className="ic" />
          </button>
          <button
            type="button"
            className="b-play"
            onClick={handlePlayPause}
            disabled={state === "loading" || paragraphs.length === 0}
            title={isPlaying ? "暂停" : "播放"}
            aria-label={isPlaying ? "暂停" : "播放"}
          >
            {playIcon}
          </button>
          <button
            type="button"
            className="b-ib"
            onClick={handleSkipForward}
            disabled={progress.paragraphIndex >= paragraphs.length - 1}
            title="下一段"
            aria-label="下一段"
          >
            <SkipForward className="ic" />
          </button>
          <div className="tts-anchor">
            <button
              type="button"
              className="b-ib"
              onClick={() => togglePopover("voice")}
              title="音色"
              aria-label="音色"
            >
              <Volume2 className="ic" />
            </button>
            {renderVoicePopover("right")}
          </div>
          <div className="tts-anchor">
            <button
              type="button"
              className="b-ib"
              onClick={() => togglePopover("settings")}
              title="朗读设置"
              aria-label="朗读设置"
            >
              <SlidersHorizontal className="ic" />
            </button>
            {renderSettingsPopover("right")}
          </div>
        </div>
      </footer>
    </>
  );

  // ── Theme C · 编辑极简 ───────────────────────────────────────────────
  const renderEditorial = () => {
    const tickTotal = 44;
    const tickAt = Math.round((tickTotal - 1) * chapterRatio);
    return (
      <>
        <div className="c-progress" style={{ width: `${progressPct}%` }} />
        <div className="c-topbar">
          <button type="button" className="c-back" onClick={handleBack}>
            <ArrowLeft className="ic" />
            返回
          </button>
          <div className="c-book">
            <b>{book.title}</b>
            <i>{book.author || "未知作者"}</i>
          </div>
          <div className="c-right">
            <button
              type="button"
              className="c-txt"
              onClick={() => setShowChapterPanel(true)}
              disabled={chapters.length === 0}
            >
              目录
            </button>
            <div className="tts-anchor">
              <button type="button" className="c-txt" onClick={handleSleepButton}>
                {sleepMinutes > 0 ? formatSleepShort() : "定时"}
              </button>
              {renderSleepPopover("right", true)}
            </div>
          </div>
        </div>
        <main className="c-read">
          <div className="c-inner">
            <div className="c-kicker">
              <span className="no">
                {String(chapterIndex + 1).padStart(2, "0")}
              </span>
              <span>{cleanChapterTitle}</span>
            </div>
            {renderReadBody()}
          </div>
        </main>
        <footer className="c-player">
          <button
            type="button"
            className="c-col c-col--reading"
            onClick={() => setShowChapterPanel(true)}
            disabled={chapters.length === 0}
            title="打开章节列表"
          >
            <span className="k">Now reading</span>
            <span className="v">{chapterTitleDisplay}</span>
          </button>
          <div className="c-div" />
          <div className="tts-anchor">
            <button
              type="button"
              className="c-col c-col--voice"
              onClick={() => togglePopover("settings")}
              title="朗读设置"
            >
              <span className="k">Voice</span>
              <span className="v">
                {voiceName} · {providerShortLabel(provider)}
              </span>
            </button>
            {renderSettingsPopover("left")}
          </div>
          <div className="c-div" />
          <div className="c-ruler" {...trackHandlers} title="点击跳转">
            <div className="c-ticks">
              {Array.from({ length: tickTotal }, (_, i) => {
                if (i === tickAt) {
                  return <i key={i} className="cursor" />;
                }
                const cls = `${i % 5 === 0 ? "major " : ""}${
                  i < tickAt ? "done" : ""
                }`.trim();
                return <i key={i} className={cls || undefined} />;
              })}
            </div>
            <div className="c-rumeta">
              <span>
                第 {currentParaNo} / {totalParas} 段
              </span>
              <span>{remainingLabel}</span>
            </div>
          </div>
          <div className="c-div" />
          <div className="c-ctrls">
            <div className="tts-anchor">
              <button
                type="button"
                className="c-rate"
                onClick={() => togglePopover("speed")}
                title="倍速"
              >
                {rate.toFixed(1)}×
              </button>
              {renderSpeedPopover("center")}
            </div>
            <button
              type="button"
              className="c-ib"
              onClick={handleSkipBack}
              disabled={progress.paragraphIndex <= 0}
              title="上一段"
              aria-label="上一段"
            >
              <SkipBack className="ic" />
            </button>
            <button
              type="button"
              className="c-play"
              onClick={handlePlayPause}
              disabled={state === "loading" || paragraphs.length === 0}
              title={isPlaying ? "暂停" : "播放"}
              aria-label={isPlaying ? "暂停" : "播放"}
            >
              {playIcon}
            </button>
            <button
              type="button"
              className="c-ib"
              onClick={handleSkipForward}
              disabled={progress.paragraphIndex >= paragraphs.length - 1}
              title="下一段"
              aria-label="下一段"
            >
              <SkipForward className="ic" />
            </button>
            <div className="tts-anchor">
              <button
                type="button"
                className="c-ib"
                onClick={() => togglePopover("voice")}
                title="音色"
                aria-label="音色"
              >
                <Volume2 className="ic" />
              </button>
              {renderVoicePopover("right")}
            </div>
          </div>
        </footer>
      </>
    );
  };

  // ── Theme E · 悬浮胶囊 ───────────────────────────────────────────────
  const renderCapsule = () => (
    <>
      <div className="e-topbar">
        <button type="button" className="e-back" onClick={handleBack}>
          <ArrowLeft className="ic" />
          返回
        </button>
        <div className="e-book">
          <b>{book.title}</b>
          <i>{book.author || "未知作者"}</i>
        </div>
        <div className="e-right">
          <button
            type="button"
            className="e-chip"
            onClick={() => setShowChapterPanel(true)}
            disabled={chapters.length === 0}
          >
            <List className="ic" />
            章节目录
          </button>
          <div className="tts-anchor">
            <button type="button" className="e-chip" onClick={handleSleepButton}>
              <Clock className="ic" />
              {sleepMinutes > 0 ? `定时 ${formatSleepShort()}` : "定时关闭"}
            </button>
            {renderSleepPopover("right", true)}
          </div>
        </div>
      </div>
      <main className="e-read">
        <div className="e-inner">
          <div className="e-kicker">
            <b>{chapterNoLabel}</b>
            <span>{cleanChapterTitle}</span>
            <span style={{ color: "var(--ink-faint)" }}>
              · {currentParaNo} / {totalParas} 段
            </span>
          </div>
          {renderReadBody()}
        </div>
      </main>
      <footer className="e-capsule">
        <div className="e-thumb">
          <span className="e-ring" />
          {book.title.charAt(0)}
        </div>
        <div className="e-info">
          <div className="t1">{chapterTitleDisplay}</div>
          <div className="t2">
            {voiceName} · {remainingLabel}
          </div>
        </div>
        <div className="e-mid">
          <div className="e-eq">
            <i />
            <i />
            <i />
            <i />
          </div>
          <div className="e-trackwrap">
            <div className="e-track" {...trackHandlers}>
              <div className="e-fill" style={{ width: `${progressPct}%` }} />
              <div className="e-knob" style={{ left: `${progressPct}%` }} />
            </div>
            <div className="e-meta">
              <span>
                第 {currentParaNo} 段 / {totalParas} 段
              </span>
              <span>{percentLabel}%</span>
            </div>
          </div>
        </div>
        <div className="e-ctrls">
          <div className="tts-anchor">
            <button
              type="button"
              className="e-tag"
              onClick={() => togglePopover("speed")}
              title="倍速"
            >
              {rate.toFixed(1)}×
            </button>
            {renderSpeedPopover("center")}
          </div>
          <button
            type="button"
            className="e-ib"
            onClick={handleSkipBack}
            disabled={progress.paragraphIndex <= 0}
            title="上一段"
            aria-label="上一段"
          >
            <SkipBack className="ic" />
          </button>
          <button
            type="button"
            className="e-play"
            onClick={handlePlayPause}
            disabled={state === "loading" || paragraphs.length === 0}
            title={isPlaying ? "暂停" : "播放"}
            aria-label={isPlaying ? "暂停" : "播放"}
          >
            {playIcon}
          </button>
          <button
            type="button"
            className="e-ib"
            onClick={handleSkipForward}
            disabled={progress.paragraphIndex >= paragraphs.length - 1}
            title="下一段"
            aria-label="下一段"
          >
            <SkipForward className="ic" />
          </button>
          <div className="tts-anchor">
            <button
              type="button"
              className="e-ib"
              onClick={() => togglePopover("voice")}
              title="音色"
              aria-label="音色"
            >
              <Volume2 className="ic" />
            </button>
            {renderVoicePopover("right")}
          </div>
          <div className="tts-anchor">
            <button
              type="button"
              className="e-ib"
              onClick={() => togglePopover("settings")}
              title="朗读设置"
              aria-label="朗读设置"
            >
              <SlidersHorizontal className="ic" />
            </button>
            {renderSettingsPopover("right")}
          </div>
        </div>
      </footer>
    </>
  );

  // 主题 id → 样式类后缀（对应 tts-player-themes.css 的 tts-v-a/b/c/e）
  const ttsThemeClass: Record<TtsPlayerTheme, string> = {
    paper: "a",
    glass: "b",
    editorial: "c",
    capsule: "e",
  };

  return (
    <div
      className={`tts-page tts-v-${ttsThemeClass[ttsTheme]}${
        isPlaying ? " is-playing" : ""
      }`}
      data-theme={resolvedDark ? "dark" : "light"}
    >
      {error && (
        <div role="alert" className="tts-error-banner">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="关闭提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {ttsTheme === "glass"
        ? renderGlass()
        : ttsTheme === "editorial"
          ? renderEditorial()
          : ttsTheme === "capsule"
            ? renderCapsule()
            : renderPaper()}
      {renderChapterDrawer()}
    </div>
  );
}
