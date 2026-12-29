import { useEffect, useRef } from 'react';
import type { Book } from '@bookdock/api-client';
import { playEventRecorder } from '@bookdock/annual-report';
import { bookToPlayTrack, ensurePlayEventRecorder, flushPlayEvents } from '../utils/playEvents';

/** 视觉阅读：进入阅读页即开始一个阅读段，页面隐藏暂停、离开/退出结算。 */
export function useReadingPlayEvent(
  book: Book | null,
  progressPct: number,
  active = true,
): void {
  const progressRef = useRef(progressPct);
  progressRef.current = progressPct;
  const bookRef = useRef(book);
  bookRef.current = book;

  useEffect(() => {
    const currentBook = bookRef.current;
    if (!currentBook || !active) return;
    ensurePlayEventRecorder();
    const track = bookToPlayTrack(currentBook, 'READING');
    playEventRecorder.start(track, progressRef.current);

    const timer = setInterval(() => {
      playEventRecorder.tick(progressRef.current, true);
    }, 1000);

    const onVisibility = () => {
      if (document.hidden) {
        playEventRecorder.pause(progressRef.current);
      } else {
        playEventRecorder.resume(progressRef.current);
      }
    };
    const onPageHide = () => {
      playEventRecorder.end('background', progressRef.current);
      flushPlayEvents();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      playEventRecorder.end('exit', progressRef.current);
      flushPlayEvents();
    };
    // 仅在书籍切换/激活变化时重启段
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.id, active]);
}

/** TTS 听书：跟随 playing / paused / idle 状态与章节进度。 */
export function useTtsPlayEvent(
  book: Book | null,
  isPlaying: boolean,
  isPaused: boolean,
  progressPct: number,
): void {
  const progressRef = useRef(progressPct);
  progressRef.current = progressPct;
  const bookRef = useRef(book);
  bookRef.current = book;
  const activeRef = useRef(false);

  useEffect(() => {
    const currentBook = bookRef.current;
    if (!currentBook) return;
    ensurePlayEventRecorder();

    if (isPlaying) {
      if (!activeRef.current) {
        playEventRecorder.start(bookToPlayTrack(currentBook, 'AUDIOBOOK'), progressRef.current);
        activeRef.current = true;
      } else {
        playEventRecorder.resume(progressRef.current);
      }
    } else if (isPaused) {
      if (activeRef.current) {
        playEventRecorder.pause(progressRef.current);
      }
    } else if (activeRef.current) {
      playEventRecorder.end('complete', progressRef.current);
      activeRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, isPaused, book?.id]);

  useEffect(() => {
    if (!book) return;
    const timer = setInterval(() => {
      if (activeRef.current) {
        playEventRecorder.tick(progressRef.current, true);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [book?.id]);

  useEffect(() => {
    return () => {
      if (activeRef.current) {
        playEventRecorder.end('exit', progressRef.current);
        activeRef.current = false;
        flushPlayEvents();
      }
    };
  }, [book?.id]);
}
