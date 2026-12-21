import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Image,
  Alert,
  ActivityIndicator,
  Modal,
  Pressable,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useNavigation, useRoute, RouteProp, useFocusEffect } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useThemeStore } from '../stores';
import { getTheme, spacing, fontSizes, borderRadius } from '../utils/theme';
import { getCoverImageUrl } from '../services/api';
import {
  getApiClient,
  type Collection,
  type CollectionBook,
  type CollectionDetail,
} from '@bookdock/api-client';
import { getApiErrorMessage } from '../utils/apiError';
import type { RootStackParamList } from '../navigation/types';

type NavigationProp = NativeStackNavigationProp<RootStackParamList>;
type CollectionDetailRouteProp = RouteProp<RootStackParamList, 'CollectionDetail'>;

type SortMode = 'manual' | 'recent' | 'oldest' | 'title';

type SheetState =
  | { type: 'menu' }
  | { type: 'sort' }
  | { type: 'book'; book: CollectionBook }
  | { type: 'move'; bookIds: string[] }
  | { type: 'edit' }
  | null;

interface NoticeState {
  message: string;
  undoBookIds?: string[];
}

const SORT_OPTIONS: { mode: SortMode; label: string; desc: string }[] = [
  { mode: 'manual', label: '手动排序', desc: '进入调整模式，用 ↑ ↓ 移动顺序' },
  { mode: 'recent', label: '最近添加', desc: '新加入的排在前面' },
  { mode: 'oldest', label: '最早添加', desc: '先加入的排在前面' },
  { mode: 'title', label: '书名 A-Z', desc: '按书名排序' },
];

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

export function CollectionDetailScreen() {
  const navigation = useNavigation<NavigationProp>();
  const route = useRoute<CollectionDetailRouteProp>();
  const { collectionId } = route.params;
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');

  const [collection, setCollection] = useState<CollectionDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('manual');
  const [reorderMode, setReorderMode] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState<SheetState>(null);

  const [otherCollections, setOtherCollections] = useState<Collection[]>([]);
  const [loadingOthers, setLoadingOthers] = useState(false);
  const [moving, setMoving] = useState(false);

  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [notice, setNotice] = useState<NoticeState | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasLoadedRef = useRef(false);
  const reorderQueueRef = useRef<Promise<void>>(Promise.resolve());

  const styles = useMemo(() => createStyles(theme), [theme]);

  // 书单内容以服务端顺序为准（手动排序 sortOrder + 最近添加）
  const fetchCollection = useCallback(
    async (silent = false) => {
      if (!silent) {
        setIsLoading(true);
        setLoadError(null);
      }
      try {
        const res = await getApiClient().getCollection(collectionId);
        if (res.success && res.data) {
          setCollection(res.data);
          setLoadError(null);
        } else if (!silent) {
          setLoadError(res.message || res.error || '书单加载失败');
        }
      } catch (err) {
        if (!silent) {
          setLoadError(getApiErrorMessage(err, '书单加载失败'));
        }
      } finally {
        if (!silent) setIsLoading(false);
      }
    },
    [collectionId],
  );

  useEffect(() => {
    hasLoadedRef.current = false;
    setCollection(null);
    setSortMode('manual');
    setReorderMode(false);
    setSelectionMode(false);
    setSelectedIds(new Set());
    setSearchQuery('');
    setSheet(null);
  }, [collectionId]);

  // 每次回到页面都静默刷新（从详情页/选书页返回后同步最新内容）
  useFocusEffect(
    useCallback(() => {
      const silent = hasLoadedRef.current;
      hasLoadedRef.current = true;
      fetchCollection(silent);
    }, [fetchCollection]),
  );

  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  const books = collection?.books ?? [];

  const sortedBooks = useMemo(() => {
    if (sortMode === 'manual') return books;
    const copy = [...books];
    if (sortMode === 'recent') {
      copy.sort((a, b) => {
        const ta = a.addedAt ? new Date(a.addedAt).getTime() : 0;
        const tb = b.addedAt ? new Date(b.addedAt).getTime() : 0;
        return tb - ta;
      });
    } else if (sortMode === 'oldest') {
      copy.sort((a, b) => {
        const ta = a.addedAt ? new Date(a.addedAt).getTime() : 0;
        const tb = b.addedAt ? new Date(b.addedAt).getTime() : 0;
        return ta - tb;
      });
    } else if (sortMode === 'title') {
      copy.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-CN'));
    }
    return copy;
  }, [books, sortMode]);

  const visibleBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sortedBooks;
    return sortedBooks.filter(
      (b) =>
        (b.title || '').toLowerCase().includes(q) ||
        (b.author || '').toLowerCase().includes(q),
    );
  }, [sortedBooks, searchQuery]);

  const allVisibleSelected =
    visibleBooks.length > 0 && visibleBooks.every((b) => selectedIds.has(b.id));

  const showNotice = useCallback((message: string, undoBookIds?: string[]) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice({ message, undoBookIds });
    noticeTimer.current = setTimeout(() => {
      setNotice(null);
      noticeTimer.current = null;
    }, 6000);
  }, []);

  const closeSheet = useCallback(() => {
    setSheet(null);
    setEditError(null);
  }, []);

  const exitSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  const goAddBooks = useCallback(() => {
    if (!collection) return;
    navigation.navigate('CollectionAddBooks', {
      collectionId,
      collectionName: collection.name,
    });
  }, [navigation, collection, collectionId]);

  const startReorder = useCallback(() => {
    setSortMode('manual');
    setSearchQuery('');
    setSelectionMode(false);
    setSelectedIds(new Set());
    setReorderMode(true);
    setSheet(null);
  }, []);

  const finishReorder = useCallback(() => {
    setReorderMode(false);
  }, []);

  const handleSelectSort = useCallback(
    (mode: SortMode) => {
      if (mode === 'manual') {
        startReorder();
        return;
      }
      setSortMode(mode);
      setReorderMode(false);
      closeSheet();
    },
    [startReorder, closeSheet],
  );

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const allSelected = visibleBooks.length > 0 && visibleBooks.every((b) => prev.has(b.id));
      if (allSelected) return new Set<string>();
      return new Set(visibleBooks.map((b) => b.id));
    });
  }, [visibleBooks]);

  const markRemovedLocally = useCallback((ids: string[]) => {
    setCollection((prev) =>
      prev ? { ...prev, books: prev.books.filter((b) => !ids.includes(b.id)) } : prev,
    );
  }, []);

  const handleRemoveBooks = useCallback(
    async (ids: string[], titles: string[]) => {
      if (ids.length === 0) return;
      try {
        await getApiClient().removeBooksFromCollection(collectionId, ids);
      } catch (err) {
        Alert.alert('提示', getApiErrorMessage(err, '移出失败'));
        return;
      }
      markRemovedLocally(ids);
      exitSelection();
      closeSheet();
      showNotice(
        ids.length === 1
          ? `已将《${titles[0] ?? ''}》移出书单`
          : `已移出 ${ids.length} 本书`,
        ids,
      );
    },
    [collectionId, markRemovedLocally, exitSelection, closeSheet, showNotice],
  );

  const handleUndoRemove = useCallback(async () => {
    if (!notice?.undoBookIds?.length) return;
    const ids = notice.undoBookIds;
    if (noticeTimer.current) {
      clearTimeout(noticeTimer.current);
      noticeTimer.current = null;
    }
    setNotice(null);
    try {
      await getApiClient().addBooksToCollection(collectionId, ids);
      await fetchCollection(true);
    } catch (err) {
      Alert.alert('提示', getApiErrorMessage(err, '撤销失败'));
    }
  }, [notice, collectionId, fetchCollection]);

  const openMoveSheet = useCallback(
    async (bookIds: string[]) => {
      if (bookIds.length === 0) return;
      setSheet({ type: 'move', bookIds });
      setLoadingOthers(true);
      setOtherCollections([]);
      try {
        const res = await getApiClient().getCollections();
        if (res.success && res.data) {
          setOtherCollections(res.data.filter((c) => c.id !== collectionId));
        }
      } catch {
        setOtherCollections([]);
      } finally {
        setLoadingOthers(false);
      }
    },
    [collectionId],
  );

  const handleMoveTo = useCallback(
    async (target: Collection) => {
      if (!sheet || sheet.type !== 'move' || moving) return;
      const { bookIds } = sheet;
      setMoving(true);
      try {
        const res = await getApiClient().moveBooksFromCollection(
          collectionId,
          target.id,
          bookIds,
        );
        const movedCount = res.data?.moved ?? bookIds.length;
        markRemovedLocally(bookIds);
        setMoving(false);
        closeSheet();
        exitSelection();
        showNotice(`已移动 ${movedCount} 本到「${target.name}」`);
      } catch (err) {
        setMoving(false);
        Alert.alert('提示', getApiErrorMessage(err, '移动失败'));
      }
    },
    [sheet, moving, collectionId, markRemovedLocally, closeSheet, exitSelection, showNotice],
  );

  const moveBook = useCallback(
    async (bookId: string, dir: -1 | 1) => {
      const current = collection?.books;
      if (!current) return;
      const idx = current.findIndex((b) => b.id === bookId);
      const targetIdx = idx + dir;
      if (idx < 0 || targetIdx < 0 || targetIdx >= current.length) return;
      const next = [...current];
      const tmp = next[idx];
      next[idx] = next[targetIdx];
      next[targetIdx] = tmp;
      const ids = next.map((b) => b.id);
      setCollection((prev) => (prev ? { ...prev, books: next } : prev));
      // 连续点击 ↑↓ 时串行提交，保证服务端按最终顺序落库
      reorderQueueRef.current = reorderQueueRef.current.then(async () => {
        try {
          await getApiClient().reorderCollectionBooks(collectionId, ids);
        } catch (err) {
          Alert.alert('提示', getApiErrorMessage(err, '保存排序失败'));
          await fetchCollection(true);
        }
      });
    },
    [collection, collectionId, fetchCollection],
  );

  const openEditSheet = useCallback(() => {
    setEditName(collection?.name ?? '');
    setEditDesc(collection?.description ?? '');
    setEditError(null);
    setSheet({ type: 'edit' });
  }, [collection]);

  const handleSaveEdit = useCallback(async () => {
    const name = editName.trim();
    if (!name) {
      setEditError('书单名称不能为空');
      return;
    }
    if (editSaving) return;
    setEditSaving(true);
    setEditError(null);
    const description = editDesc.trim();
    try {
      const res = await getApiClient().updateCollection(collectionId, { name, description });
      if (res?.success) {
        setCollection((prev) => (prev ? { ...prev, name, description } : prev));
        setEditSaving(false);
        closeSheet();
      } else {
        setEditSaving(false);
        setEditError(res?.message || res?.error || '保存失败');
      }
    } catch (err) {
      setEditSaving(false);
      setEditError(getApiErrorMessage(err, '保存失败'));
    }
  }, [editName, editDesc, editSaving, collectionId, closeSheet]);

  const handleDeleteCollection = useCallback(() => {
    if (isDeleting) return;
    Alert.alert(
      '删除书单',
      `确定删除「${collection?.name ?? ''}」吗？书单内的书籍不会被删除。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: async () => {
            setIsDeleting(true);
            try {
              const res = await getApiClient().deleteCollection(collectionId);
              if (!res?.success) throw new Error(res?.message || res?.error || '删除书单失败');
              navigation.goBack();
            } catch (err) {
              setIsDeleting(false);
              Alert.alert('提示', getApiErrorMessage(err, '删除书单失败'));
            }
          },
        },
      ],
    );
  }, [collection?.name, collectionId, isDeleting, navigation]);

  const handleDeleteFromMenu = useCallback(() => {
    closeSheet();
    // 等 Modal 收起后再弹系统确认框，避免 iOS 上 Modal 与 Alert 同帧冲突
    setTimeout(() => handleDeleteCollection(), 250);
  }, [closeSheet, handleDeleteCollection]);

  const handleRowPress = useCallback(
    (book: CollectionBook) => {
      if (selectionMode) {
        toggleSelect(book.id);
        return;
      }
      if (reorderMode) return;
      navigation.navigate('BookDetails', { book });
    },
    [selectionMode, reorderMode, toggleSelect, navigation],
  );

  const handleRowLongPress = useCallback(
    (book: CollectionBook) => {
      if (selectionMode || reorderMode) return;
      setSheet({ type: 'book', book });
    },
    [selectionMode, reorderMode],
  );

  const handleReadBook = useCallback(
    (book: CollectionBook) => {
      closeSheet();
      navigation.navigate('Reader', { book });
    },
    [closeSheet, navigation],
  );

  const handleViewBook = useCallback(
    (book: CollectionBook) => {
      closeSheet();
      navigation.navigate('BookDetails', { book });
    },
    [closeSheet, navigation],
  );

  const handleRemoveSelected = useCallback(() => {
    const picked = books.filter((b) => selectedIds.has(b.id));
    if (picked.length === 0) return;
    handleRemoveBooks(
      picked.map((b) => b.id),
      picked.map((b) => b.title),
    );
  }, [books, selectedIds, handleRemoveBooks]);

  const handleMoveSelected = useCallback(() => {
    const ids = books.filter((b) => selectedIds.has(b.id)).map((b) => b.id);
    if (ids.length === 0) return;
    openMoveSheet(ids);
  }, [books, selectedIds, openMoveSheet]);

  const renderActionRow = (
    icon: keyof typeof Ionicons.glyphMap,
    label: string,
    onPress: () => void,
    opts?: { danger?: boolean; disabled?: boolean; hint?: string },
  ) => (
    <TouchableOpacity
      style={styles.actionRow}
      onPress={onPress}
      disabled={opts?.disabled}
      activeOpacity={0.7}
    >
      <Ionicons
        name={icon}
        size={20}
        color={opts?.danger ? theme.colors.error : theme.colors.text}
        style={opts?.disabled ? { opacity: 0.4 } : undefined}
      />
      <Text
        style={[
          styles.actionRowLabel,
          {
            color: opts?.danger ? theme.colors.error : theme.colors.text,
            opacity: opts?.disabled ? 0.4 : 1,
          },
        ]}
      >
        {label}
      </Text>
      {opts?.hint ? (
        <Text style={[styles.actionRowHint, { color: theme.colors.textSecondary }]}>
          {opts.hint}
        </Text>
      ) : null}
    </TouchableOpacity>
  );

  if (isLoading) {
    return (
      <View style={[styles.container, styles.center, { backgroundColor: theme.colors.background }]}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
      </View>
    );
  }

  if (!collection) {
    return (
      <View style={[styles.container, styles.center, { backgroundColor: theme.colors.background }]}>
        <Text style={{ color: theme.colors.textSecondary }}>{loadError || '书单不存在'}</Text>
        {loadError ? (
          <TouchableOpacity
            style={[styles.retryButton, { borderColor: theme.colors.primary }]}
            onPress={() => fetchCollection(false)}
          >
            <Text style={{ color: theme.colors.primary }}>重试</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* Header */}
      <View style={[styles.header, { backgroundColor: theme.colors.background }]}>
        <TouchableOpacity
          onPress={() => {
            if (selectionMode) {
              exitSelection();
              return;
            }
            if (reorderMode) {
              finishReorder();
              return;
            }
            navigation.goBack();
          }}
          style={styles.backButton}
          accessibilityLabel={selectionMode || reorderMode ? '退出编辑' : '返回'}
        >
          <Ionicons
            name={selectionMode || reorderMode ? 'close' : 'arrow-back'}
            size={24}
            color={theme.colors.text}
          />
        </TouchableOpacity>
        <View style={styles.headerTitleWrap}>
          <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1}>
            {selectionMode ? `已选 ${selectedIds.size} 本` : collection.name}
          </Text>
          {reorderMode ? (
            <Text
              style={[styles.headerSubtitle, { color: theme.colors.textSecondary }]}
              numberOfLines={1}
            >
              点击 ↑ ↓ 调整顺序
            </Text>
          ) : (
            <Text
              style={[styles.headerSubtitle, { color: theme.colors.textSecondary }]}
              numberOfLines={1}
            >
              共 {books.length} 本
            </Text>
          )}
        </View>
        {reorderMode ? (
          <TouchableOpacity
            style={styles.backButton}
            onPress={finishReorder}
            accessibilityLabel="完成排序"
          >
            <Ionicons name="checkmark" size={26} color={theme.colors.primary} />
          </TouchableOpacity>
        ) : selectionMode ? (
          <TouchableOpacity style={styles.headerTextButton} onPress={toggleSelectAll}>
            <Text style={{ color: theme.colors.primary, fontSize: fontSizes.sm }}>
              {allVisibleSelected ? '取消全选' : '全选'}
            </Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.headerRight}>
            <TouchableOpacity
              style={styles.backButton}
              onPress={goAddBooks}
              accessibilityLabel="添加书籍"
            >
              <Ionicons name="add" size={26} color={theme.colors.text} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.backButton}
              onPress={() => setSheet({ type: 'menu' })}
              accessibilityLabel="书单操作"
            >
              <Ionicons name="ellipsis-vertical" size={22} color={theme.colors.text} />
            </TouchableOpacity>
          </View>
        )}
      </View>

      {collection.description ? (
        <Text style={[styles.description, { color: theme.colors.textSecondary }]}>
          {collection.description}
        </Text>
      ) : null}

      {books.length > 5 && !reorderMode ? (
        <View
          style={[
            styles.searchBox,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
          ]}
        >
          <Ionicons name="search" size={16} color={theme.colors.textSecondary} />
          <TextInput
            style={[styles.searchInput, { color: theme.colors.text }]}
            placeholder="在书单内搜索书名、作者"
            placeholderTextColor={theme.colors.textSecondary}
            value={searchQuery}
            onChangeText={setSearchQuery}
            returnKeyType="search"
          />
          {searchQuery.length > 0 ? (
            <TouchableOpacity onPress={() => setSearchQuery('')} accessibilityLabel="清空搜索">
              <Ionicons name="close-circle" size={18} color={theme.colors.textSecondary} />
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      <ScrollView
        style={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {books.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Ionicons name="book-outline" size={48} color={theme.colors.textSecondary} />
            <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
              书单暂无书籍
            </Text>
            <TouchableOpacity
              style={[styles.emptyButton, { backgroundColor: theme.colors.primary }]}
              onPress={goAddBooks}
              activeOpacity={0.85}
            >
              <Ionicons name="add" size={18} color="#fff" />
              <Text style={styles.emptyButtonText}>从书库添加书籍</Text>
            </TouchableOpacity>
          </View>
        ) : visibleBooks.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Ionicons name="search-outline" size={40} color={theme.colors.textSecondary} />
            <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
              没有匹配「{searchQuery.trim()}」的书籍
            </Text>
          </View>
        ) : (
          <View style={styles.bookList}>
            {visibleBooks.map((book, index) => {
              const selected = selectedIds.has(book.id);
              const isFirst = index === 0;
              const isLast = index === visibleBooks.length - 1;
              return (
                <TouchableOpacity
                  key={book.id}
                  style={[
                    styles.bookCard,
                    { backgroundColor: theme.colors.surface },
                    selected && { borderWidth: 1, borderColor: theme.colors.primary },
                  ]}
                  onPress={() => handleRowPress(book)}
                  onLongPress={() => handleRowLongPress(book)}
                  delayLongPress={280}
                  activeOpacity={0.8}
                >
                  {selectionMode ? (
                    <Ionicons
                      name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                      size={24}
                      color={selected ? theme.colors.primary : theme.colors.textSecondary}
                    />
                  ) : (
                    <View style={styles.coverContainer}>
                      {book.coverUrl ? (
                        <Image
                          source={{ uri: getCoverImageUrl(book.coverUrl) }}
                          style={styles.coverImage}
                          resizeMode="cover"
                        />
                      ) : (
                        <LinearGradient
                          colors={getBookGradient(book.title) as [string, string]}
                          style={styles.coverImage}
                        >
                          <Text style={styles.coverLetter}>{book.title.charAt(0)}</Text>
                        </LinearGradient>
                      )}
                    </View>
                  )}
                  <View style={styles.bookInfo}>
                    <Text
                      style={[styles.bookTitle, { color: theme.colors.text }]}
                      numberOfLines={2}
                    >
                      {book.title}
                    </Text>
                    <Text
                      style={[styles.bookAuthor, { color: theme.colors.textSecondary }]}
                      numberOfLines={1}
                    >
                      {book.author || '未知作者'}
                    </Text>
                  </View>
                  {reorderMode ? (
                    <View style={styles.reorderButtons}>
                      <TouchableOpacity
                        style={[
                          styles.reorderButton,
                          { backgroundColor: theme.colors.background },
                          isFirst && { opacity: 0.3 },
                        ]}
                        disabled={isFirst}
                        onPress={() => moveBook(book.id, -1)}
                        accessibilityLabel="上移"
                      >
                        <Ionicons name="chevron-up" size={18} color={theme.colors.text} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[
                          styles.reorderButton,
                          { backgroundColor: theme.colors.background },
                          isLast && { opacity: 0.3 },
                        ]}
                        disabled={isLast}
                        onPress={() => moveBook(book.id, 1)}
                        accessibilityLabel="下移"
                      >
                        <Ionicons name="chevron-down" size={18} color={theme.colors.text} />
                      </TouchableOpacity>
                    </View>
                  ) : selectionMode ? null : (
                    <TouchableOpacity
                      style={styles.moreButton}
                      onPress={() => setSheet({ type: 'book', book })}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      accessibilityLabel="书籍操作"
                    >
                      <Ionicons
                        name="ellipsis-vertical"
                        size={18}
                        color={theme.colors.textSecondary}
                      />
                    </TouchableOpacity>
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        )}
        <View style={{ height: 32 }} />
      </ScrollView>

      {/* 多选底部操作栏 */}
      {selectionMode ? (
        <View
          style={[
            styles.selectionBar,
            { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border },
          ]}
        >
          <TouchableOpacity
            style={[
              styles.selectionAction,
              {
                borderColor: theme.colors.border,
                opacity: selectedIds.size === 0 ? 0.45 : 1,
              },
            ]}
            disabled={selectedIds.size === 0}
            onPress={handleMoveSelected}
          >
            <Ionicons name="folder-open-outline" size={18} color={theme.colors.text} />
            <Text style={{ color: theme.colors.text, fontSize: fontSizes.sm }}>移到其他书单</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.selectionAction,
              {
                backgroundColor: theme.colors.error,
                borderColor: theme.colors.error,
                opacity: selectedIds.size === 0 ? 0.45 : 1,
              },
            ]}
            disabled={selectedIds.size === 0}
            onPress={handleRemoveSelected}
          >
            <Ionicons name="trash-outline" size={18} color="#fff" />
            <Text style={{ color: '#fff', fontSize: fontSizes.sm }}>移出书单</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* 撤销 / 操作提示条 */}
      {notice ? (
        <View style={[styles.noticeBar, { backgroundColor: theme.colors.text }]}>
          <Text
            style={[styles.noticeText, { color: theme.colors.background }]}
            numberOfLines={1}
          >
            {notice.message}
          </Text>
          {notice.undoBookIds?.length ? (
            <TouchableOpacity onPress={handleUndoRemove} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Text style={[styles.noticeAction, { color: theme.colors.primary }]}>撤销</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      {/* 所有底部弹层共用一个 Modal，内部按 sheet.type 切换，避免同帧切换原生 Modal */}
      <Modal visible={!!sheet} transparent animationType="slide" onRequestClose={closeSheet}>
        <View style={styles.modalOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={closeSheet} accessibilityLabel="关闭" />
          {sheet ? (
            sheet.type === 'edit' ? (
              <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={styles.avoider}
              >
                <View style={[styles.sheet, { backgroundColor: theme.colors.background }]}>
                  <View style={[styles.sheetHandle, { backgroundColor: theme.colors.border }]} />
                  <View style={styles.sheetHeader}>
                    <Text style={[styles.sheetTitle, { color: theme.colors.text }]}>编辑书单</Text>
                    <TouchableOpacity onPress={closeSheet} accessibilityLabel="关闭">
                      <Ionicons name="close" size={24} color={theme.colors.textSecondary} />
                    </TouchableOpacity>
                  </View>
                  <Text style={[styles.fieldLabel, { color: theme.colors.textSecondary }]}>名称</Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface,
                      },
                    ]}
                    placeholder="书单名称"
                    placeholderTextColor={theme.colors.textSecondary}
                    value={editName}
                    onChangeText={setEditName}
                    maxLength={50}
                  />
                  <Text style={[styles.fieldLabel, { color: theme.colors.textSecondary }]}>
                    简介（可选）
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      styles.descInput,
                      {
                        color: theme.colors.text,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface,
                      },
                    ]}
                    placeholder="写点什么…"
                    placeholderTextColor={theme.colors.textSecondary}
                    value={editDesc}
                    onChangeText={setEditDesc}
                    maxLength={200}
                    multiline
                    textAlignVertical="top"
                  />
                  {editError ? (
                    <Text style={{ color: theme.colors.error, marginTop: spacing.xs }}>
                      {editError}
                    </Text>
                  ) : null}
                  <View style={styles.editActions}>
                    <TouchableOpacity
                      style={[
                        styles.editButton,
                        { backgroundColor: theme.colors.surface, borderColor: theme.colors.border, borderWidth: 1 },
                      ]}
                      onPress={closeSheet}
                    >
                      <Text style={{ color: theme.colors.text }}>取消</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.editButton,
                        { backgroundColor: theme.colors.primary },
                        editSaving && { opacity: 0.5 },
                      ]}
                      onPress={handleSaveEdit}
                      disabled={editSaving}
                    >
                      <Text style={{ color: '#fff' }}>
                        {editSaving ? '保存中…' : '保存'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </KeyboardAvoidingView>
            ) : (
              <View style={[styles.sheet, { backgroundColor: theme.colors.background }]}>
                <View style={[styles.sheetHandle, { backgroundColor: theme.colors.border }]} />

                {sheet.type === 'menu' ? (
                  <>
                    <Text
                      style={[styles.sheetTitle, { color: theme.colors.text }]}
                      numberOfLines={1}
                    >
                      {collection.name}
                    </Text>
                    {renderActionRow('create-outline', '重命名 / 编辑简介', openEditSheet)}
                    {renderActionRow(
                      'checkmark-done-outline',
                      selectionMode ? '退出多选' : '多选管理',
                      () => {
                        closeSheet();
                        if (selectionMode) {
                          exitSelection();
                        } else {
                          setSearchQuery('');
                          setSelectionMode(true);
                          setSelectedIds(new Set());
                        }
                      },
                      { disabled: books.length === 0 },
                    )}
                    {renderActionRow(
                      'swap-vertical-outline',
                      reorderMode ? '完成调整顺序' : '排序方式',
                      () => {
                        if (reorderMode) {
                          finishReorder();
                          closeSheet();
                        } else {
                          setSheet({ type: 'sort' });
                        }
                      },
                      { disabled: books.length < 2 },
                    )}
                    <View style={[styles.sheetDivider, { backgroundColor: theme.colors.border }]} />
                    {renderActionRow('trash-outline', '删除书单', handleDeleteFromMenu, {
                      danger: true,
                      disabled: isDeleting,
                    })}
                  </>
                ) : null}

                {sheet.type === 'sort' ? (
                  <>
                    <Text style={[styles.sheetTitle, { color: theme.colors.text }]}>排序方式</Text>
                    {SORT_OPTIONS.map((opt) => {
                      const active = sortMode === opt.mode || (opt.mode === 'manual' && reorderMode);
                      return (
                        <TouchableOpacity
                          key={opt.mode}
                          style={styles.actionRow}
                          onPress={() => handleSelectSort(opt.mode)}
                          activeOpacity={0.7}
                        >
                          <Ionicons
                            name={active ? 'checkmark-circle' : 'ellipse-outline'}
                            size={22}
                            color={active ? theme.colors.primary : theme.colors.textSecondary}
                          />
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.actionRowLabel, { color: theme.colors.text }]}>
                              {opt.label}
                            </Text>
                            <Text
                              style={[styles.actionRowHint, { color: theme.colors.textSecondary }]}
                            >
                              {opt.desc}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </>
                ) : null}

                {sheet.type === 'move' ? (
                  <>
                    <Text style={[styles.sheetTitle, { color: theme.colors.text }]}>
                      移到其他书单
                    </Text>
                    <Text style={[styles.sheetSubtitle, { color: theme.colors.textSecondary }]}>
                      已选 {sheet.bookIds.length} 本
                    </Text>
                    {loadingOthers ? (
                      <View style={styles.sheetCenter}>
                        <ActivityIndicator size="small" color={theme.colors.primary} />
                      </View>
                    ) : otherCollections.length === 0 ? (
                      <Text
                        style={[styles.sheetEmpty, { color: theme.colors.textSecondary }]}
                      >
                        暂无其他书单，请先在「我的 → 书单」新建书单
                      </Text>
                    ) : (
                      <ScrollView style={{ maxHeight: 340 }} showsVerticalScrollIndicator={false}>
                        {otherCollections.map((col) => (
                          <TouchableOpacity
                            key={col.id}
                            style={[styles.sheetRow, { borderBottomColor: theme.colors.border }]}
                            onPress={() => handleMoveTo(col)}
                            disabled={moving}
                            activeOpacity={0.7}
                          >
                            <Ionicons
                              name="folder-open-outline"
                              size={20}
                              color={theme.colors.primary}
                            />
                            <View style={{ flex: 1 }}>
                              <Text
                                style={[styles.sheetRowLabel, { color: theme.colors.text }]}
                                numberOfLines={1}
                              >
                                {col.name}
                              </Text>
                              <Text
                                style={[styles.sheetRowMeta, { color: theme.colors.textSecondary }]}
                              >
                                {col.bookCount ?? 0} 本
                              </Text>
                            </View>
                            {moving ? (
                              <ActivityIndicator size="small" color={theme.colors.primary} />
                            ) : (
                              <Ionicons
                                name="chevron-forward"
                                size={18}
                                color={theme.colors.textSecondary}
                              />
                            )}
                          </TouchableOpacity>
                        ))}
                      </ScrollView>
                    )}
                  </>
                ) : null}

                {sheet.type === 'book' ? (
                  <>
                    <Text
                      style={[styles.sheetTitle, { color: theme.colors.text }]}
                      numberOfLines={2}
                    >
                      {sheet.book.title}
                    </Text>
                    {renderActionRow('book-outline', '继续阅读', () => handleReadBook(sheet.book))}
                    {renderActionRow('information-circle-outline', '查看详情', () =>
                      handleViewBook(sheet.book),
                    )}
                    <View style={[styles.sheetDivider, { backgroundColor: theme.colors.border }]} />
                    {renderActionRow('folder-open-outline', '移到其他书单', () =>
                      openMoveSheet([sheet.book.id]),
                    )}
                    {renderActionRow(
                      'remove-circle-outline',
                      '移出书单',
                      () => handleRemoveBooks([sheet.book.id], [sheet.book.title]),
                      { danger: true },
                    )}
                  </>
                ) : null}
              </View>
            )
          ) : null}
        </View>
      </Modal>
    </View>
  );
}

function createStyles(theme: ReturnType<typeof getTheme>) {
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background,
    },
    center: {
      justifyContent: 'center',
      alignItems: 'center',
    },
    retryButton: {
      marginTop: spacing.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderWidth: 1,
      borderRadius: borderRadius.md,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      // 对齐 BookDetail / AuthorDetail:标题下移,避免贴顶
      paddingTop: spacing.xl,
      paddingBottom: spacing.sm,
    },
    backButton: {
      width: 40,
      height: 40,
      justifyContent: 'center',
      alignItems: 'center',
    },
    headerTitleWrap: {
      flex: 1,
      alignItems: 'center',
      marginHorizontal: spacing.xs,
    },
    headerTitle: {
      fontSize: fontSizes.lg,
      fontWeight: '600',
    },
    headerSubtitle: {
      fontSize: 11,
      marginTop: 1,
    },
    headerRight: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    headerTextButton: {
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
    },
    description: {
      paddingHorizontal: spacing.md,
      paddingBottom: spacing.sm,
      fontSize: fontSizes.sm,
    },
    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: spacing.md,
      marginBottom: spacing.sm,
      paddingHorizontal: spacing.sm,
      borderRadius: borderRadius.lg,
      borderWidth: 1,
      gap: spacing.xs,
    },
    searchInput: {
      flex: 1,
      fontSize: fontSizes.sm,
      paddingVertical: 6,
    },
    content: {
      flex: 1,
    },
    bookList: {
      padding: spacing.md,
      gap: spacing.sm,
    },
    bookCard: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: spacing.sm,
      borderRadius: borderRadius.md,
    },
    coverContainer: {
      width: 60,
      height: 90,
      borderRadius: borderRadius.sm,
      overflow: 'hidden',
    },
    coverImage: {
      width: '100%',
      height: '100%',
      justifyContent: 'center',
      alignItems: 'center',
    },
    coverLetter: {
      fontSize: 24,
      fontWeight: 'bold',
      color: '#fff',
    },
    bookInfo: {
      flex: 1,
      marginLeft: spacing.sm,
    },
    bookTitle: {
      fontSize: fontSizes.md,
      fontWeight: '500',
    },
    bookAuthor: {
      fontSize: fontSizes.sm,
      marginTop: 2,
    },
    moreButton: {
      padding: spacing.sm,
    },
    reorderButtons: {
      flexDirection: 'row',
      gap: spacing.xs,
    },
    reorderButton: {
      width: 34,
      height: 34,
      borderRadius: borderRadius.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyContainer: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingTop: 90,
      paddingHorizontal: spacing.lg,
    },
    emptyText: {
      marginTop: spacing.md,
      fontSize: fontSizes.md,
      textAlign: 'center',
    },
    emptyButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      marginTop: spacing.lg,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm + 2,
      borderRadius: borderRadius.full,
    },
    emptyButtonText: {
      color: '#fff',
      fontSize: fontSizes.sm,
      fontWeight: '600',
    },
    selectionBar: {
      flexDirection: 'row',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    selectionAction: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs,
      paddingVertical: spacing.sm + 2,
      borderRadius: borderRadius.md,
      borderWidth: 1,
    },
    noticeBar: {
      position: 'absolute',
      left: spacing.md,
      right: spacing.md,
      bottom: spacing.lg,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderRadius: borderRadius.md,
      elevation: 4,
    },
    noticeText: {
      flex: 1,
      fontSize: fontSizes.sm,
    },
    noticeAction: {
      fontSize: fontSizes.sm,
      fontWeight: '600',
    },
    modalOverlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: 'rgba(0,0,0,0.45)',
    },
    avoider: {
      width: '100%',
    },
    sheet: {
      borderTopLeftRadius: borderRadius.xl,
      borderTopRightRadius: borderRadius.xl,
      paddingHorizontal: spacing.md,
      paddingTop: spacing.sm,
      paddingBottom: spacing.xl,
    },
    sheetHandle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: borderRadius.full,
      marginBottom: spacing.sm,
    },
    sheetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    sheetTitle: {
      fontSize: fontSizes.lg,
      fontWeight: '600',
      marginBottom: spacing.xs,
    },
    sheetSubtitle: {
      fontSize: fontSizes.xs,
      marginBottom: spacing.sm,
    },
    sheetCenter: {
      alignItems: 'center',
      paddingVertical: spacing.lg,
    },
    sheetEmpty: {
      fontSize: fontSizes.sm,
      textAlign: 'center',
      paddingVertical: spacing.lg,
    },
    sheetRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.sm + 2,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    sheetRowLabel: {
      fontSize: fontSizes.md,
      fontWeight: '500',
    },
    sheetRowMeta: {
      fontSize: fontSizes.xs,
      marginTop: 2,
    },
    sheetDivider: {
      height: StyleSheet.hairlineWidth,
      marginVertical: spacing.xs,
    },
    actionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.sm + 4,
    },
    actionRowLabel: {
      fontSize: fontSizes.md,
    },
    actionRowHint: {
      fontSize: fontSizes.xs,
    },
    fieldLabel: {
      fontSize: fontSizes.xs,
      marginTop: spacing.sm,
      marginBottom: spacing.xs,
    },
    input: {
      borderWidth: 1,
      borderRadius: borderRadius.md,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
      fontSize: fontSizes.md,
    },
    descInput: {
      height: 84,
      paddingTop: spacing.sm,
    },
    editActions: {
      flexDirection: 'row',
      gap: spacing.sm,
      marginTop: spacing.md,
    },
    editButton: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: spacing.sm + 2,
      borderRadius: borderRadius.md,
    },
  });
}
