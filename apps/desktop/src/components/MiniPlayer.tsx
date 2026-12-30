/**
 * 全局听书 mini 播放器。
 *
 * 播放实例由 @bookdock/tts 的单例持有，离开听书页后音频继续播放；
 * 本组件订阅其全局状态，提供播放/暂停/停止，点击可跳回对应章节的听书页。
 */
import { getTTSManager, type TTSManagerSnapshot } from "@bookdock/tts";
import { Headphones, Pause, Play, X } from "lucide-react";
import { useEffect, useState, type MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { getCoverImageUrl } from "../utils/network";

export default function MiniPlayer() {
  const manager = getTTSManager();
  const navigate = useNavigate();
  const location = useLocation();
  const [snap, setSnap] = useState<TTSManagerSnapshot>(() =>
    manager.getSnapshot(),
  );

  const coverSrc = getCoverImageUrl(snap.context.coverUrl);
  const [coverFailed, setCoverFailed] = useState(false);

  useEffect(() => manager.subscribe(setSnap), [manager]);
  useEffect(() => setCoverFailed(false), [coverSrc]);

  // 听书页本身已有完整播放控制条，不重复展示
  if (/^\/book\/[^/]+\/tts(?:\/|$)/.test(location.pathname)) return null;
  if (!snap.isActive || !snap.context.bookId) return null;

  const { bookId, bookTitle, chapterTitle } = snap.context;
  const isPlaying = snap.state === "playing";

  const toggle = (e: MouseEvent) => {
    e.stopPropagation();
    if (snap.state === "playing") void manager.pause();
    else if (snap.state === "paused") manager.resume();
  };

  const close = (e: MouseEvent) => {
    e.stopPropagation();
    void manager.stop();
  };

  return (
    <div
      onClick={() => navigate(`/book/${bookId}/tts`)}
      title="点击进入听书页面"
      className="fixed inset-x-0 bottom-0 z-50 cursor-pointer border-t border-gray-200 bg-white/95 shadow-[0_-2px_12px_rgba(0,0,0,0.08)] backdrop-blur dark:border-gray-700 dark:bg-gray-800/95"
    >
      <div
        className="h-0.5 bg-blue-500 transition-[width] duration-200"
        style={{
          width: `${Math.min(100, Math.max(0, snap.progress.chapterProgress * 100))}%`,
        }}
      />
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4">
        {coverSrc && !coverFailed ? (
          <img
            src={coverSrc}
            alt={bookTitle || "封面"}
            onError={() => setCoverFailed(true)}
            className="h-12 w-9 shrink-0 rounded-md border border-gray-200 object-cover shadow-sm dark:border-gray-600"
          />
        ) : (
          <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded-md bg-blue-50 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300">
            <Headphones className="h-4 w-4" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-gray-900 dark:text-white">
            {bookTitle || "正在听书"}
            {chapterTitle ? (
              <span className="ml-2 font-normal text-gray-500 dark:text-gray-400">
                · {chapterTitle}
              </span>
            ) : null}
          </div>
          <div className="truncate text-xs text-gray-500 dark:text-gray-400">
            {snap.progress.currentText ||
              (snap.state === "loading" ? "正在合成…" : "已暂停")}
          </div>
        </div>
        <button
          type="button"
          onClick={toggle}
          title={isPlaying ? "暂停" : "播放"}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
        >
          {isPlaying ? (
            <Pause className="h-4 w-4" />
          ) : (
            <Play className="h-4 w-4" />
          )}
        </button>
        <button
          type="button"
          onClick={close}
          title="停止播放"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-700 dark:hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
