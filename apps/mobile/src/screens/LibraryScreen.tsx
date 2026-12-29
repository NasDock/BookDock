import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  TextInput,
  RefreshControl,
  Pressable,
  Alert,
  ActivityIndicator,
  ScrollView,
  Image,
  Animated,
} from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LinearGradient } from 'expo-linear-gradient';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useLibraryStore, useThemeStore, useAuthStore } from '../stores';
import { LIBRARY_PAGE_SIZE, type LibraryBookQuery } from '../stores/libraryStore';
import { getTheme, spacing, fontSizes, borderRadius } from '../utils/theme';
import { useOrientation } from '../hooks/useOrientation';
import { getCoverImageUrl } from '../services/api';
import { AddToCollectionSheet } from '../components/CollectionPicker';
import type { Book } from '@bookdock/api-client';
import type { RootStackParamList } from '../navigation/types';

// Adaptive grid: phone = 2 columns, tablet = 3-4 columns based on width
const GAP = 12;

function getGridColumns(screenWidth: number): number {
  if (screenWidth >= 1200) return 8;
  if (screenWidth >= 900) return 7;
  if (screenWidth >= 700) return 6;
  if (screenWidth >= 500) return 4;
  return 3;
}

function getItemWidth(screenWidth: number): number {
  const columns = getGridColumns(screenWidth);
  return (screenWidth - spacing.md * 2 - GAP * (columns - 1)) / columns;
}

type NavigationProp = NativeStackNavigationProp<RootStackParamList>;

function SearchNavButton() {
  const navigation = useNavigation<NavigationProp>();
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');
  return (
    <TouchableOpacity
      onPress={() => navigation.navigate('Search')}
      style={{ marginRight: 16 }}
    >
      <Ionicons name="search" size={22} color={theme.colors.text} />
    </TouchableOpacity>
  );
}

const FORMATS = ['all', 'txt', 'epub', 'pdf', 'mobi'] as const;
const STATUSES = ['all', 'unread', 'reading', 'completed'] as const;

function getBookGradient(title: string): string[] {
  const gradients = [
    ['#3B82F6', '#6366F1'],
    ['#8B5CF6', '#A855F7'],
    ['#06B6D4', '#3B82F6'],
    ['#10B981', '#34D399'],
    ['#F59E0B', '#F97316'],
    ['#EF4444', '#F97316'],
    ['#EC4899', '#F43F5E'],
    ['#6366F1', '#8B5CF6'],
  ];
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = title.charCodeAt(i) + ((hash << 5) - hash);
  }
  return gradients[Math.abs(hash) % gradients.length];
}

function getStatusLabel(progress: number): string {
  if (progress === 0) return '未读';
  if (progress >= 100) return '已读完';
  return '在读';
}

export function LibraryScreen() {
  const navigation = useNavigation<NavigationProp>();
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');
  const {
    localBooks,
    downloadBook,
    deleteLocalBook,
    // 书库页分页懒加载状态（独立于其他页面依赖的全量 books）
    libraryBooks,
    libraryTotal,
    libraryHasMore,
    libraryLoading,
    libraryLoadingMore,
    libraryError,
    libraryLoadMoreError,
    libraryStats,
    fetchLibraryBooks,
    loadMoreLibraryBooks,
  } = useLibraryStore();

  const [refreshing, setRefreshing] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [filterFormat, setFilterFormat] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [showHeaderSearch, setShowHeaderSearch] = useState(false);
  const [collectionBook, setCollectionBook] = useState<Book | null>(null);
  const scrollY = useState(new Animated.Value(0))[0];
  const flatListRef = useRef<FlatList<Book>>(null);

  const orientation = useOrientation();
  const gridColumns = useMemo(() => getGridColumns(orientation.width), [orientation.width]);
  const itemWidth = useMemo(() => getItemWidth(orientation.width), [orientation.width]);

  const styles = useMemo(() => createStyles(theme, itemWidth), [theme, itemWidth]);

  // 筛选条件下推服务端
  const libraryQuery = useMemo<LibraryBookQuery>(
    () => ({
      format: filterFormat,
      progress: filterStatus as LibraryBookQuery['progress'],
    }),
    [filterFormat, filterStatus],
  );

  // 首次进入与筛选变化时从第一页重新加载
  useEffect(() => {
    void fetchLibraryBooks(libraryQuery);
  }, [libraryQuery, fetchLibraryBooks]);

  // 从详情/阅读页返回时刷新进度；已加载多页时跳过，避免列表被截回第一页
  useFocusEffect(
    useCallback(() => {
      const state = useLibraryStore.getState();
      if (state.libraryLoading) return;
      if (state.libraryBooks.length === 0 && !state.libraryError) return;
      if (state.libraryBooks.length > LIBRARY_PAGE_SIZE) return;
      void state.fetchLibraryBooks(state.libraryQuery);
    }, [])
  );

  const stats = libraryStats ?? {
    total: libraryTotal,
    unread: 0,
    reading: 0,
    completed: 0,
  };

  const handleBookPress = useCallback((book: Book) => {
    navigation.navigate('BookDetails', { book });
  }, [navigation]);

  const handleTTSPress = useCallback(async (book: Book) => {
    navigation.navigate('TTSScreen', { book });
  }, [navigation]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await fetchLibraryBooks(libraryQuery);
    setRefreshing(false);
  }, [fetchLibraryBooks, libraryQuery]);

  const handleScroll = useCallback((event: { nativeEvent: { contentOffset: { y: number } } }) => {
    const y = event.nativeEvent.contentOffset.y;
    setShowScrollTop(y > 400);
    setShowHeaderSearch(y > 60);
  }, []);

  // 同步 headerRight 搜索图标显示状态到导航栏
  useEffect(() => {
    navigation.setOptions({
      headerRight: () => showHeaderSearch ? <SearchNavButton /> : null,
    });
  }, [showHeaderSearch, navigation]);

  const scrollToTop = useCallback(() => {
    flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  const handleDownload = useCallback(async (book: Book) => {
    const isDownloaded = localBooks.some((b) => b.id === book.id && b.isDownloaded);
    if (isDownloaded) {
      Alert.alert('Confirm', 'Delete this downloaded book?', [
        { text: '取消', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            await deleteLocalBook(book.id);
          },
        },
      ]);
      return;
    }

    setDownloadingId(book.id);
    try {
      await downloadBook(book);
      Alert.alert('成功', '书籍已下载，可离线阅读');
    } catch (e) {
      console.error('下载书籍失败:', e);
      const message = e instanceof Error ? e.message : String(e);
      Alert.alert('下载失败', message || '未知错误');
    } finally {
      setDownloadingId(null);
    }
  }, [localBooks, downloadBook, deleteLocalBook]);

  const renderBookItem = useCallback(({ item }: { item: Book }) => {
    const localBook = localBooks.find((b) => b.id === item.id);
    const isDownloaded = !!localBook?.isDownloaded;
    const isDownloading = downloadingId === item.id;
    const progress = item.readingProgress ?? 0;
    const statusLabel = getStatusLabel(progress);
    const [gradStart, gradEnd] = getBookGradient(item.title);
    const hasCover = !!item.coverUrl;

    return (
      <Pressable
        style={styles.gridItem}
        onPress={() => handleBookPress(item)}
        onLongPress={() => setCollectionBook(item)}
        android_ripple={{ color: theme.colors.primary + '20' }}
      >
        {/* Cover */}
        <View style={styles.coverContainer}>
          {hasCover ? (
            <Image
              source={{ uri: getCoverImageUrl(item.coverUrl) }}
              style={styles.coverImage}
              resizeMode="cover"
            />
          ) : (
            <LinearGradient
              colors={[gradStart, gradEnd]}
              style={styles.coverGradient}
            >
              <Text style={styles.coverInitial}>{item.title.charAt(0)}</Text>
            </LinearGradient>
          )}

          {/* Format badge */}
          <View style={styles.formatBadge}>
            <Text style={styles.formatBadgeText}>{(item.fileType || item.format || 'unknown').toUpperCase()}</Text>
          </View>

          {/* 添加到书单（长按卡片也可触发） */}
          <TouchableOpacity
            style={styles.collectionButton}
            onPress={() => setCollectionBook(item)}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            accessibilityLabel="添加到书单"
          >
            <Ionicons name="folder-open-outline" size={14} color="#fff" />
          </TouchableOpacity>

          {/* Download button */}
          <TouchableOpacity
            style={styles.downloadButton}
            onPress={() => handleDownload(item)}
            disabled={isDownloading}
          >
            {isDownloading ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Ionicons
                name={isDownloaded ? 'cloud-done' : 'cloud-download-outline'}
                size={14}
                color="#fff"
              />
            )}
          </TouchableOpacity>

          {/* Progress bar at the bottom of cover if in progress */}
          {progress > 0 && progress < 100 && (
            <View style={styles.coverProgressBarContainer}>
              <View style={[styles.coverProgressBar, { width: `${progress}%` }]} />
            </View>
          )}
        </View>

        {/* Info */}
        <Text style={styles.bookTitle} numberOfLines={1}>{item.title}</Text>
        <Text style={styles.bookAuthor} numberOfLines={1}>{item.author || '未知作者'}</Text>
        <View style={styles.bookMeta}>
          <Text style={styles.statusText}>{statusLabel}</Text>
          <Text style={styles.sizeText}>{formatFileSize(item.fileSize ?? 0)}</Text>
        </View>
      </Pressable>
    );
  }, [styles, theme, localBooks, downloadingId, handleBookPress, handleDownload]);

  const handleSearchPress = useCallback(() => {
    navigation.navigate('Search');
  }, [navigation]);

  const renderHeader = () => (
    <View>
      {/* Search - 点击跳转到搜索页 */}
      <TouchableOpacity
        style={[styles.searchContainer, { backgroundColor: theme.colors.surface }]}
        onPress={handleSearchPress}
        activeOpacity={0.8}
      >
        <Ionicons name="search" size={18} color={theme.colors.textSecondary} />
        <Text style={[styles.searchPlaceholder, { color: theme.colors.textSecondary }]}>
          搜索书名、作者或简介...
        </Text>
      </TouchableOpacity>

      {/* Format Filters */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {FORMATS.map((fmt) => (
          <TouchableOpacity
            key={fmt}
            style={[
              styles.filterChip,
              filterFormat === fmt && { backgroundColor: theme.colors.primary },
            ]}
            onPress={() => setFilterFormat(fmt)}
          >
            <Text
              style={[
                styles.filterChipText,
                filterFormat === fmt && { color: '#fff' },
              ]}
            >
              {fmt === 'all' ? '全部' : fmt.toUpperCase()}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* Status Filters */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {STATUSES.map((st) => (
          <TouchableOpacity
            key={st}
            style={[
              styles.filterChip,
              filterStatus === st && { backgroundColor: theme.colors.primary },
            ]}
            onPress={() => setFilterStatus(st)}
          >
            <Text
              style={[
                styles.filterChipText,
                filterStatus === st && { color: '#fff' },
              ]}
            >
              {st === 'all' ? '全部' : st === 'unread' ? '未读' : st === 'reading' ? '在读' : '已读完'}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* Count & Stats */}
      <View style={styles.countRow}>
        <View style={styles.countLeft}>
          <Text style={styles.countText}>共 {libraryTotal} 本书</Text>
          {libraryLoading && <ActivityIndicator size="small" color={theme.colors.primary} />}
        </View>
        <Text style={styles.statsText}>
          {stats.unread} 未读 · {stats.completed} 已读完 · <Text style={{ color: theme.colors.primary }}>{stats.reading} 在读</Text>
        </Text>
      </View>
    </View>
  );

  const renderFooter = () => {
    if (libraryBooks.length === 0) return null;
    return (
      <View style={styles.listFooter}>
        {libraryLoadingMore ? (
          <View style={styles.footerRow}>
            <ActivityIndicator size="small" color={theme.colors.primary} />
            <Text style={styles.footerText}>加载中...</Text>
          </View>
        ) : libraryLoadMoreError ? (
          <TouchableOpacity onPress={() => void loadMoreLibraryBooks()}>
            <Text style={[styles.footerText, styles.footerError]}>加载更多失败，点击重试</Text>
          </TouchableOpacity>
        ) : libraryError ? (
          <TouchableOpacity onPress={() => void fetchLibraryBooks(libraryQuery)}>
            <Text style={[styles.footerText, styles.footerError]}>刷新失败，点击重试</Text>
          </TouchableOpacity>
        ) : libraryHasMore ? (
          <TouchableOpacity onPress={() => void loadMoreLibraryBooks()}>
            <Text style={styles.footerText}>
              加载更多（已显示 {libraryBooks.length} / {libraryTotal} 本）
            </Text>
          </TouchableOpacity>
        ) : (
          <Text style={styles.footerText}>已加载全部 {libraryTotal} 本</Text>
        )}
      </View>
    );
  };

  if (libraryLoading && libraryBooks.length === 0) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background, justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
        <Text style={{ color: theme.colors.textSecondary, marginTop: spacing.md }}>Loading books...</Text>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <FlatList
        ref={flatListRef}
        data={libraryBooks}
        keyExtractor={(item) => item.id}
        numColumns={gridColumns}
        key={`grid-${gridColumns}`}
        renderItem={renderBookItem}
        ListHeaderComponent={renderHeader}
        ListFooterComponent={renderFooter}
        contentContainerStyle={styles.listContentContainer}
        columnWrapperStyle={styles.gridRow}
        onEndReached={() => void loadMoreLibraryBooks()}
        onEndReachedThreshold={0.5}
        onScroll={handleScroll}
        scrollEventThrottle={200}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={theme.colors.primary}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Ionicons name="library-outline" size={64} color={theme.colors.textSecondary} />
            <Text style={styles.emptyText}>
              {libraryError
                ? libraryError
                : (libraryStats?.total ?? 0) > 0
                  ? '没有找到符合条件的书籍'
                  : '书库为空'}
            </Text>
            <Text style={styles.emptySubtext}>下拉刷新</Text>
          </View>
        }
      />
      {showScrollTop && (
        <TouchableOpacity
          style={[styles.scrollTopButton, { backgroundColor: theme.colors.primary }]}
          onPress={scrollToTop}
          activeOpacity={0.8}
        >
          <Ionicons name="arrow-up" size={20} color="#fff" />
        </TouchableOpacity>
      )}

      <AddToCollectionSheet
        visible={!!collectionBook}
        book={collectionBook}
        onClose={() => setCollectionBook(null)}
      />
    </View>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function createStyles(theme: ReturnType<typeof getTheme>, itemWidth: number) {
  return StyleSheet.create({
    container: {
      flex: 1,
    },
    titleSection: {
      paddingHorizontal: spacing.md,
      paddingTop: spacing.md,
      paddingBottom: spacing.sm,
    },
    statsText: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
      marginTop: 4,
    },
    searchContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: spacing.md,
      marginTop: spacing.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: borderRadius.lg,
      gap: spacing.sm,
    },
    searchInput: {
      flex: 1,
      fontSize: fontSizes.md,
      color: theme.colors.text,
    },
    searchPlaceholder: {
      flex: 1,
      fontSize: fontSizes.md,
    },
    filterRow: {
      flexDirection: 'row',
      paddingHorizontal: spacing.md,
      marginTop: spacing.sm,
      gap: spacing.sm,
      alignItems: 'center',
    },
    filterChip: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: borderRadius.full,
      backgroundColor: theme.colors.surface,
    },
    filterChipText: {
      fontSize: fontSizes.xs,
      color: theme.colors.textSecondary,
      fontWeight: '500',
    },
    countRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      marginTop: spacing.md,
      marginBottom: spacing.sm,
    },
    countText: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
    },
    countLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    listFooter: {
      paddingVertical: spacing.lg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    footerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    footerText: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
    },
    footerError: {
      color: '#EF4444',
    },
    listContentContainer: {
      paddingBottom: spacing.xl,
    },
    gridRow: {
      paddingHorizontal: spacing.md,
      gap: GAP,
    },
    gridItem: {
      width: itemWidth,
      marginBottom: spacing.md,
    },
    coverContainer: {
      width: '100%',
      aspectRatio: 0.75,
      borderRadius: borderRadius.lg,
      justifyContent: 'center',
      alignItems: 'center',
      overflow: 'hidden',
      position: 'relative',
    },
    coverImage: {
      width: '100%',
      height: '100%',
      borderRadius: borderRadius.lg,
    },
    coverGradient: {
      flex: 1,
      width: '100%',
      height: '100%',
      justifyContent: 'center',
      alignItems: 'center',
    },
    coverInitial: {
      fontSize: fontSizes.xxxl,
      fontWeight: 'bold',
      color: '#fff',
      zIndex: 1,
    },
    formatBadge: {
      position: 'absolute',
      top: spacing.xs,
      right: spacing.xs,
      backgroundColor: 'rgba(255,255,255,0.25)',
      borderRadius: borderRadius.sm,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    formatBadgeText: {
      fontSize: 10,
      color: '#fff',
      fontWeight: '600',
    },
    collectionButton: {
      position: 'absolute',
      top: spacing.xs,
      left: spacing.xs,
      backgroundColor: 'rgba(0,0,0,0.4)',
      borderRadius: borderRadius.full,
      padding: 5,
      alignItems: 'center',
      justifyContent: 'center',
    },
    downloadButton: {
      position: 'absolute',
      bottom: spacing.xs,
      right: spacing.xs,
      backgroundColor: 'rgba(0,0,0,0.4)',
      borderRadius: borderRadius.full,
      padding: spacing.xs,
      minWidth: 24,
      minHeight: 24,
      alignItems: 'center',
      justifyContent: 'center',
    },
    coverProgressBarContainer: {
      position: 'absolute',
      bottom: 0,
      left: 0,
      right: 0,
      height: 4,
      backgroundColor: 'rgba(255, 255, 255, 0.3)',
      overflow: 'hidden',
    },
    coverProgressBar: {
      height: '100%',
      backgroundColor: theme.colors.primary,
    },
    bookTitle: {
      fontSize: fontSizes.sm,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: spacing.xs,
    },
    bookAuthor: {
      fontSize: fontSizes.xs,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    bookMeta: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 4,
      gap: spacing.sm,
    },
    statusText: {
      fontSize: 11,
      color: theme.colors.textSecondary,
    },
    sizeText: {
      fontSize: 11,
      color: theme.colors.textSecondary,
    },
    emptyContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingTop: 100,
    },
    emptyText: {
      fontSize: fontSizes.lg,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: spacing.md,
    },
    emptySubtext: {
      fontSize: fontSizes.md,
      color: theme.colors.textSecondary,
      marginTop: spacing.xs,
    },
    scrollTopButton: {
      position: 'absolute',
      right: spacing.md,
      bottom: spacing.xl,
      width: 44,
      height: 44,
      borderRadius: borderRadius.full,
      justifyContent: 'center',
      alignItems: 'center',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.2,
      shadowRadius: 4,
      elevation: 4,
    },

  });
}
