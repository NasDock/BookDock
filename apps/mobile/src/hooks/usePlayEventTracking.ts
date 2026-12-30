import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import type { Book } from '@bookdock/api-client';
import { playEventRecorder } from '@bookdock/annual-report';
import { bookToPlayTrack, ensurePlayEventRecorder, flushPlayEvents } from '../utils/playEvents';

/** 视觉阅读：页面聚焦开始一个阅读段，后台暂停、离开结算。 */
export function useReadingPlayEvent(
  book: Book,
  progressPct: number,
  active = true,
): void {
  const progressRef = useRef(progressPct);
  progressRef.current = progressPct;
  const bookRef = useRef(book);
  bookRef.current = book;

  useFocusEffect(
    useCallback(() => {
      if (!active) return;
      ensurePlayEventRecorder();
      const currentBook = bookRef.current;
      playEventRecorder.start(bookToPlayTrack(currentBook, 'READING'), progressRef.current);
      const timer = setInterval(() => {
        playEventRecorder.tick(progressRef.current, true);
      }, 1000);
      const sub = AppState.addEventListener('change', (next) => {
        if (next === 'active') {
          ensurePlayEventRecorder();
          playEventRecorder.resume(progressRef.current);
        } else {
          playEventRecorder.pause(progressRef.current);
        }
      });
      return () => {
        clearInterval(timer);
        sub.remove();
        playEventRecorder.end('exit', progressRef.current);
        flushPlayEvents();
      };
    }, [active, book.id]),
  );
}

/** TTS 听书：跟随 playing / paused / idle 状态与章节进度。 */
export function useTtsPlayEvent(
  book: Book,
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
    if (isPlaying) {
      ensurePlayEventRecorder();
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
  }, [isPlaying, isPaused, book.id]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (activeRef.current) {
        playEventRecorder.tick(progressRef.current, true);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [book.id]);

  useEffect(() => {
    return () => {
      if (activeRef.current) {
        playEventRecorder.end('exit', progressRef.current);
        activeRef.current = false;
        flushPlayEvents();
      }
    };
  }, [book.id]);
}
