/**
 * TTSMiniPlayer — Bottom-fixed mini player for TTS audiobook.
 * Shows when user minimizes the TTSScreen or navigates away while playing.
 */

import { getApiClient } from '@bookdock/api-client';
import { DEFAULT_TTS_VOICE_ID } from '@bookdock/tts';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Image,
  Modal,
  Pressable,
  FlatList,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import TrackPlayer, { Event, usePlaybackState, useProgress } from 'react-native-track-player';
import { useTTSStore, useThemeStore } from '../stores';
import { getTtsTheme, spacing, fontSizes, borderRadius } from '../utils/theme';
import { getCoverImageUrl } from '../services/api';
import type { RootStackParamList } from '../navigation/types';
import {
  isTtsStreamCancelled,
  playParagraphStreamingWithFallback,
} from '../services/ttsAudio';

interface TTSMiniPlayerProps {
  /** 根导航栈当前顶层路由名，用于全局定位与在听书页隐藏 */
  topRouteName?: string;
}

export function TTSMiniPlayer({ topRouteName }: TTSMiniPlayerProps) {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const ttsStore = useTTSStore();
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTtsTheme(actualTheme === 'dark');
  const { width: screenWidth } = useWindowDimensions();
  const isWide = screenWidth > 600;
  const insets = useSafeAreaInsets();

  // 底部 Tab 高度与 React Navigation BottomTabBar 默认计算保持一致
  const tabBarHeight =
    49 + (Platform.OS === 'ios' ? Math.max(insets.bottom - 4, 0) : insets.bottom);
  // Main Tab 页贴着 tab bar 上方；阅读页避开底部阅读工具栏；其他页面浮在底部安全区上方
  const bottomOffset =
    topRouteName === 'Main'
      ? tabBarHeight
      : topRouteName === 'Reader'
        ? insets.bottom + 56
        : insets.bottom + spacing.sm;

  const playbackState = usePlaybackState();
  const progress = useProgress();

  const isPlaying = ttsStore.state === 'playing';
  const isPaused = ttsStore.state === 'paused';

  const [showChapterPicker, setShowChapterPicker] = useState(false);

  const paragraphProgress = progress.duration > 0 ? progress.position / progress.duration : 0;
  const overallProgress = ttsStore.totalParagraphs > 0
    ? (ttsStore.currentParagraph + paragraphProgress) / ttsStore.totalParagraphs
    : 0;

  const styles = useMemo(() => createStyles(theme), [theme]);

  // 持久化听书进度（含最近听书指针）。队列自然结束时必须主动落库，
  // 否则进度只会在退出/暂停时保存，播放结束不留记录。
  const persistMiniProgress = useCallback(async (paragraphIndex: number) => {
    const s = useTTSStore.getState();
    const book = s.currentBook;
    if (!book) return;
    const chapterIndex = s.chapterIndex ?? 0;
    const provider = s.selectedProvider || 'edge';
    const voice = s.selectedVoice?.id || DEFAULT_TTS_VOICE_ID;
    try {
      const apiClient = getApiClient();
      await Promise.all([
        apiClient.saveTtsProgress({
          bookId: book.id,
          chapterIndex,
          paragraphIndex,
          audioOffsetMs: 0,
          voice,
          provider,
          totalParagraphs: s.paragraphs.length || s.totalParagraphs,
        }),
        apiClient.saveBookLastRead({
          bookId: book.id,
          chapterIndex,
          paragraphIndex,
          audioOffsetMs: 0,
        }),
      ]);
    } catch {
      /* ignore */
    }
  }, []);

  // Auto-advance paragraph when queue ends (mini player mode).
  // 听书页处于顶层时由 TTSScreen 自己处理续播，这里跳过避免双重触发。
  useEffect(() => {
    if (topRouteName === 'TTSScreen') {
      return;
    }
    const sub = TrackPlayer.addEventListener(Event.PlaybackQueueEnded, async () => {
      const s = useTTSStore.getState();
      const paragraphs = s.paragraphs;
      const book = s.currentBook;
      if (!book || paragraphs.length === 0) return;
      console.log('[TTSMiniPlayer] Queue ended, auto-advancing');
      const finishedIdx = s.currentParagraph;
      // 当前段自然播完先保存一次位置
      await persistMiniProgress(finishedIdx);
      const nextIdx = finishedIdx + 1;
      if (nextIdx < paragraphs.length) {
        s.setCurrentParagraph(nextIdx);
        const provider = s.selectedProvider || 'edge';
        const voiceId = s.selectedVoice?.id || DEFAULT_TTS_VOICE_ID;
        if (paragraphs[nextIdx]) {
          try {
            s.setState('loading');
            await playParagraphStreamingWithFallback(
              book.id,
              paragraphs[nextIdx],
              provider,
              voiceId,
              {
                id: paragraphs[nextIdx].id,
                title: `${book.title} - ${s.chapterTitle || ''}`,
                artist: book.author || '未知作者',
                artwork: getCoverImageUrl(book.coverUrl),
              },
            );
            const latest = useTTSStore.getState();
            latest.setState('playing');
            latest.setCurrentBook(book.id, nextIdx, paragraphs.length);
            await persistMiniProgress(nextIdx);
          } catch (e) {
            if (isTtsStreamCancelled(e)) return;
            console.error('[TTSMiniPlayer] Auto-advance error:', e);
            useTTSStore.getState().setState('idle');
          }
        }
      } else {
        s.setState('idle');
      }
    });
    return () => sub.remove();
  }, [topRouteName, persistMiniProgress]);

  const handlePlayPause = useCallback(async () => {
    if (isPaused) {
      await TrackPlayer.play();
      ttsStore.setState('playing');
    } else if (isPlaying) {
      await TrackPlayer.pause();
      ttsStore.setState('paused');
      void persistMiniProgress(ttsStore.currentParagraph);
    }
  }, [isPaused, isPlaying, ttsStore, persistMiniProgress]);

  const handleExpand = useCallback(() => {
    if (ttsStore.currentBook) {
      navigation.navigate('TTSScreen', { book: ttsStore.currentBook });
    } else if (ttsStore.currentBookId) {
      navigation.navigate('TTSScreen', { book: { id: ttsStore.currentBookId } as any });
    }
    ttsStore.setMiniPlayerVisible(false);
  }, [navigation, ttsStore]);

  const handleSkipBack = useCallback(async () => {
    const prevIdx = Math.max(0, ttsStore.currentParagraph - 1);
    ttsStore.setCurrentParagraph(prevIdx);
    
    // Synthesize and play the previous paragraph audio
    const paragraphs = ttsStore.paragraphs;
    const book = ttsStore.currentBook;
    const provider = ttsStore.selectedProvider || 'edge';
    const voiceId = ttsStore.selectedVoice?.id || DEFAULT_TTS_VOICE_ID;
    if (paragraphs[prevIdx] && book) {
      try {
        ttsStore.setState('loading');
        await playParagraphStreamingWithFallback(
          book.id,
          paragraphs[prevIdx],
          provider,
          voiceId,
          {
            id: paragraphs[prevIdx].id,
            title: `${book.title} - ${ttsStore.chapterTitle || ''}`,
            artist: book.author || '未知作者',
            artwork: getCoverImageUrl(book.coverUrl),
          },
        );
        ttsStore.setState('playing');
        ttsStore.setCurrentBook(book.id, prevIdx, paragraphs.length);
        void persistMiniProgress(prevIdx);
      } catch (e) {
        if (isTtsStreamCancelled(e)) return;
        console.error('[TTSMiniPlayer] Skip back error:', e);
        ttsStore.setState('idle');
      }
    }
  }, [ttsStore, persistMiniProgress]);

  const handleSkipForward = useCallback(async () => {
    const nextIdx = Math.min(ttsStore.totalParagraphs - 1, ttsStore.currentParagraph + 1);
    ttsStore.setCurrentParagraph(nextIdx);
    
    // Synthesize and play the next paragraph audio
    const paragraphs = ttsStore.paragraphs;
    const book = ttsStore.currentBook;
    const provider = ttsStore.selectedProvider || 'edge';
    const voiceId = ttsStore.selectedVoice?.id || DEFAULT_TTS_VOICE_ID;
    if (paragraphs[nextIdx] && book) {
      try {
        ttsStore.setState('loading');
        await playParagraphStreamingWithFallback(
          book.id,
          paragraphs[nextIdx],
          provider,
          voiceId,
          {
            id: paragraphs[nextIdx].id,
            title: `${book.title} - ${ttsStore.chapterTitle || ''}`,
            artist: book.author || '未知作者',
            artwork: getCoverImageUrl(book.coverUrl),
          },
        );
        ttsStore.setState('playing');
        ttsStore.setCurrentBook(book.id, nextIdx, paragraphs.length);
        void persistMiniProgress(nextIdx);
      } catch (e) {
        if (isTtsStreamCancelled(e)) return;
        console.error('[TTSMiniPlayer] Skip forward error:', e);
        ttsStore.setState('idle');
      }
    }
  }, [ttsStore, persistMiniProgress]);

  const handleChapterList = useCallback(() => {
    setShowChapterPicker(true);
  }, []);

  const handleChapterChange = useCallback(async (ci: number) => {
    setShowChapterPicker(false);
    // Navigate to TTSScreen to load the selected chapter
    if (ttsStore.currentBook) {
      navigation.navigate('TTSScreen', { book: ttsStore.currentBook, showChapterPicker: false });
    } else if (ttsStore.currentBookId) {
      navigation.navigate('TTSScreen', { book: { id: ttsStore.currentBookId } as any, showChapterPicker: false });
    }
    ttsStore.setMiniPlayerVisible(false);
  }, [ttsStore, navigation]);

  // 全局迷你播放器：只要有正在播放/暂停/加载中的听书内容就展示；
  // 听书详情页自身已有完整播放控制条，登录页不展示。
  const isPlaybackActive =
    ttsStore.state === 'playing' ||
    ttsStore.state === 'paused' ||
    ttsStore.state === 'loading';
  const isHidden =
    !ttsStore.currentBookId ||
    !isPlaybackActive ||
    topRouteName === 'TTSScreen' ||
    topRouteName === 'Login';

  // 播放器隐藏时把占用高度清零，让页面底部留白随之收起
  useEffect(() => {
    if (isHidden) {
      useTTSStore.getState().setMiniPlayerHeight(0);
    }
    return () => {
      useTTSStore.getState().setMiniPlayerHeight(0);
    };
  }, [isHidden]);

  // 关闭迷你播放器：保存进度、停止播放并隐藏
  const handleClose = useCallback(async () => {
    const s = useTTSStore.getState();
    await persistMiniProgress(s.currentParagraph);
    try {
      await TrackPlayer.pause();
      await TrackPlayer.reset();
    } catch (e) {
      console.error('[TTSMiniPlayer] Close error:', e);
    }
    s.setState('idle');
    s.setMiniPlayerVisible(false);
    s.setCurrentParagraph(0);
  }, [persistMiniProgress]);

  if (isHidden) {
    return null;
  }

  return (
    <>
      <View
        style={[
          styles.container,
          {
            backgroundColor: theme.colors.background,
            bottom: bottomOffset,
          },
        ]}
        onLayout={(e) => {
          const height = Math.round(e.nativeEvent.layout.height);
          const store = useTTSStore.getState();
          if (store.miniPlayerHeight !== height) {
            store.setMiniPlayerHeight(height);
          }
        }}
      >
        {/* Progress bar at top - overall chapter progress */}
        <View style={[styles.progressBar, { backgroundColor: theme.colors.border + '40' }]}>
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

        <View style={styles.content}>
          {/* Cover thumbnail - click to expand */}
          <TouchableOpacity onPress={handleExpand} style={styles.cover}>
            {ttsStore.currentBook?.coverUrl ? (
              <Image
                source={{ uri: getCoverImageUrl(ttsStore.currentBook.coverUrl) }}
                style={styles.coverImage}
                resizeMode="cover"
              />
            ) : (
              <View style={[styles.coverInner, { backgroundColor: theme.colors.primary + '20' }]}>
                <Text style={styles.coverText}>
                  {(ttsStore.currentBook?.title || 'T').charAt(0)}
                </Text>
              </View>
            )}
          </TouchableOpacity>

          {/* Info - click to expand */}
          <TouchableOpacity onPress={handleExpand} style={styles.info}>
            <Text style={styles.chapterTitle} numberOfLines={1}>
              {ttsStore.chapterTitle || '未知章节'}
            </Text>
            <Text style={styles.bookMeta} numberOfLines={1}>
              {ttsStore.currentBook?.title}{ttsStore.currentBook?.author ? ` · ${ttsStore.currentBook.author}` : ''}
            </Text>
          </TouchableOpacity>

          {/* Controls */}
          <View style={styles.controls}>
            <TouchableOpacity onPress={handleSkipBack} style={styles.controlButton}>
              <Ionicons name="play-skip-back-outline" size={20} color={theme.colors.text} />
            </TouchableOpacity>

            <TouchableOpacity onPress={handlePlayPause} style={styles.controlButton}>
              <Ionicons
                name={isPlaying ? 'pause' : 'play'}
                size={22}
                color={theme.colors.primary}
              />
            </TouchableOpacity>

            <TouchableOpacity onPress={handleSkipForward} style={styles.controlButton}>
              <Ionicons name="play-skip-forward-outline" size={20} color={theme.colors.text} />
            </TouchableOpacity>

            <TouchableOpacity onPress={handleChapterList} style={styles.controlButton}>
              <Ionicons name="list-outline" size={18} color={theme.colors.textSecondary} />
            </TouchableOpacity>

            <TouchableOpacity
              onPress={handleClose}
              style={styles.controlButton}
              accessibilityLabel="关闭播放器"
              hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
            >
              <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Chapter Picker Modal */}
      <Modal
        visible={showChapterPicker}
        transparent
        animationType="slide"
        onRequestClose={() => setShowChapterPicker(false)}
      >
        <Pressable
          style={styles.modalOverlay}
          onPress={() => setShowChapterPicker(false)}
        >
          <View
            style={[
              styles.modalContent,
              {
                backgroundColor: theme.colors.background,
                width: isWide ? 600 : screenWidth - 32,
              },
            ]}
          >
            {/* Handle bar */}
            <View style={styles.handleBar}>
              <View style={[styles.handle, { backgroundColor: theme.colors.border }]} />
            </View>

            <Text style={[styles.modalTitle, { color: theme.colors.text }]}>
              选择章节
            </Text>

            <FlatList
              data={ttsStore.chapters}
              keyExtractor={(item) => String(item.index)}
              renderItem={({ item: c }) => {
                const active = c.index === ttsStore.chapterIndex;
                return (
                  <TouchableOpacity
                    onPress={() => handleChapterChange(c.index)}
                    style={[
                      styles.chapterListItem,
                      active && { backgroundColor: theme.colors.primary + '20' },
                    ]}
                  >
                    <Text
                      style={[
                        styles.chapterListText,
                        { color: active ? theme.colors.primary : theme.colors.text },
                      ]}
                    >
                      <Text style={styles.chapterListNumber}>{c.index + 1}. </Text>
                      {c.title}
                    </Text>
                  </TouchableOpacity>
                );
              }}
              style={styles.chapterList}
            />
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

function createStyles(theme: ReturnType<typeof getTtsTheme>) {
  return StyleSheet.create({
    container: {
      position: 'absolute',
      left: 0,
      right: 0,
      borderTopLeftRadius: borderRadius.lg,
      borderTopRightRadius: borderRadius.lg,
      zIndex: 100,
      elevation: 8,
    },
    progressBar: {
      height: 2,
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
    },
    content: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      gap: spacing.sm,
    },
    cover: {
      width: 32,
      height: 44,
      borderRadius: borderRadius.sm,
      overflow: 'hidden',
    },
    coverInner: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    coverImage: {
      width: '100%',
      height: '100%',
    },
    coverText: {
      fontSize: fontSizes.lg,
      fontWeight: 'bold',
      color: theme.colors.primary,
    },
    info: {
      flex: 1,
      justifyContent: 'center',
    },
    chapterTitle: {
      fontSize: fontSizes.sm,
      fontWeight: '700',
      color: theme.colors.text,
    },
    bookMeta: {
      fontSize: fontSizes.xs,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    controls: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
    },
    controlButton: {
      padding: 6,
    },
    // Modal styles
    modalOverlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: 'rgba(0,0,0,0.5)',
    },
    modalContent: {
      alignSelf: 'center',
      borderTopLeftRadius: borderRadius.xl,
      borderTopRightRadius: borderRadius.xl,
      paddingHorizontal: spacing.md,
      paddingBottom: spacing.xl,
      maxHeight: '70%',
    },
    handleBar: {
      alignItems: 'center',
      paddingVertical: spacing.md,
    },
    handle: {
      width: 40,
      height: 4,
      borderRadius: borderRadius.sm,
    },
    modalTitle: {
      fontSize: fontSizes.lg,
      fontWeight: '700',
      marginBottom: spacing.md,
    },
    chapterList: {
      maxHeight: 400,
    },
    chapterListItem: {
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border + '30',
    },
    chapterListText: {
      fontSize: fontSizes.md,
    },
    chapterListNumber: {
      color: theme.colors.textSecondary,
      fontSize: fontSizes.sm,
    },
  });
}
