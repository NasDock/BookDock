import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  TextInput,
  Image,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useLibraryStore, useThemeStore } from '../stores';
import { getTheme, spacing, fontSizes, borderRadius } from '../utils/theme';
import { getCoverImageUrl } from '../services/api';
import { getApiClient, type Book } from '@bookdock/api-client';
import { getApiErrorMessage } from '../utils/apiError';
import type { RootStackParamList } from '../navigation/types';

type NavigationProp = NativeStackNavigationProp<RootStackParamList>;
type AddBooksRouteProp = RouteProp<RootStackParamList, 'CollectionAddBooks'>;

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

/**
 * 书单选书页：从书库多选书籍批量加入指定书单。
 * 已在书单中的书显示「已在书单」并置灰，不可重复勾选。
 */
export function CollectionAddBooksScreen() {
  const navigation = useNavigation<NavigationProp>();
  const route = useRoute<AddBooksRouteProp>();
  const { collectionId, collectionName } = route.params;
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');
  const { books, fetchBooks, isLoading: booksLoading } = useLibraryStore();

  const [existingIds, setExistingIds] = useState<Set<string>>(new Set());
  const [loadingExisting, setLoadingExisting] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const styles = useMemo(() => createStyles(theme), [theme]);

  useEffect(() => {
    if (books.length === 0) {
      fetchBooks();
    }
  }, [books.length, fetchBooks]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingExisting(true);
      try {
        const res = await getApiClient().getCollection(collectionId);
        if (!cancelled && res.success && res.data) {
          setExistingIds(new Set((res.data.books || []).map((b: Book) => b.id)));
        }
      } catch {
        // 获取失败不阻塞选书：重复添加由服务端自动跳过
      } finally {
        if (!cancelled) setLoadingExisting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [collectionId]);

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return books;
    return books.filter(
      (b) =>
        (b.title || '').toLowerCase().includes(q) ||
        (b.author || '').toLowerCase().includes(q),
    );
  }, [books, searchQuery]);

  const toggleSelect = useCallback(
    (bookId: string) => {
      if (existingIds.has(bookId)) return;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(bookId)) next.delete(bookId);
        else next.add(bookId);
        return next;
      });
    },
    [existingIds],
  );

  const handleSubmit = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const res = await getApiClient().addBooksToCollection(collectionId, ids);
      const added = res.data?.added ?? ids.length;
      const skipped = res.data?.skipped ?? 0;
      Alert.alert(
        '完成',
        skipped > 0 ? `已添加 ${added} 本，${skipped} 本已在书单中` : `已添加 ${added} 本`,
        [{ text: '好', onPress: () => navigation.goBack() }],
      );
    } catch (err) {
      setSubmitting(false);
      Alert.alert('提示', getApiErrorMessage(err, '添加失败'));
    }
  }, [selectedIds, submitting, collectionId, navigation]);

  const renderItem = useCallback(
    ({ item }: { item: Book }) => {
      const existing = existingIds.has(item.id);
      const selected = selectedIds.has(item.id);
      const checked = existing || selected;
      return (
        <TouchableOpacity
          style={[
            styles.row,
            { borderBottomColor: theme.colors.border },
            existing && { opacity: 0.55 },
          ]}
          onPress={() => toggleSelect(item.id)}
          disabled={existing}
          activeOpacity={0.8}
        >
          <Ionicons
            name={checked ? 'checkmark-circle' : 'ellipse-outline'}
            size={24}
            color={checked ? (existing ? theme.colors.textSecondary : theme.colors.primary) : theme.colors.textSecondary}
          />
          <View style={styles.cover}>
            {item.coverUrl ? (
              <Image
                source={{ uri: getCoverImageUrl(item.coverUrl) }}
                style={styles.coverImage}
                resizeMode="cover"
              />
            ) : (
              <LinearGradient
                colors={getBookGradient(item.title) as [string, string]}
                style={styles.coverImage}
              >
                <Text style={styles.coverLetter}>{item.title.charAt(0)}</Text>
              </LinearGradient>
            )}
          </View>
          <View style={styles.info}>
            <Text style={[styles.title, { color: theme.colors.text }]} numberOfLines={1}>
              {item.title}
            </Text>
            <Text style={[styles.author, { color: theme.colors.textSecondary }]} numberOfLines={1}>
              {item.author || '未知作者'}
              {item.format || item.fileType ? ` · ${(item.fileType || item.format || '').toUpperCase()}` : ''}
            </Text>
          </View>
          {existing ? (
            <Text style={[styles.existingTag, { color: theme.colors.textSecondary }]}>已在书单</Text>
          ) : null}
        </TouchableOpacity>
      );
    },
    [existingIds, selectedIds, styles, theme, toggleSelect],
  );

  const loading = (booksLoading && books.length === 0) || (loadingExisting && books.length === 0);

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.headerButton}
          accessibilityLabel="返回"
        >
          <Ionicons name="arrow-back" size={24} color={theme.colors.text} />
        </TouchableOpacity>
        <View style={styles.headerTitleWrap}>
          <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1}>
            添加书籍
          </Text>
          {collectionName ? (
            <Text
              style={[styles.headerSubtitle, { color: theme.colors.textSecondary }]}
              numberOfLines={1}
            >
              到「{collectionName}」
            </Text>
          ) : null}
        </View>
        <View style={styles.headerButton} />
      </View>

      {/* 搜索 */}
      <View
        style={[
          styles.searchBox,
          { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
        ]}
      >
        <Ionicons name="search" size={16} color={theme.colors.textSecondary} />
        <TextInput
          style={[styles.searchInput, { color: theme.colors.text }]}
          placeholder="搜索书名、作者"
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

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
        </View>
      ) : (
        <FlatList
          data={filteredBooks}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: spacing.xl }}
          ListEmptyComponent={
            <View style={styles.center}>
              <Ionicons name="library-outline" size={44} color={theme.colors.textSecondary} />
              <Text style={{ color: theme.colors.textSecondary, marginTop: spacing.sm }}>
                {books.length === 0 ? '书库为空' : `没有匹配「${searchQuery.trim()}」的书籍`}
              </Text>
            </View>
          }
        />
      )}

      {/* 底部确认栏 */}
      <View
        style={[
          styles.footer,
          { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border },
        ]}
      >
        <Text style={[styles.footerText, { color: theme.colors.textSecondary }]}>
          已选 {selectedIds.size} 本
        </Text>
        <TouchableOpacity
          style={[
            styles.submitButton,
            { backgroundColor: theme.colors.primary },
            (selectedIds.size === 0 || submitting) && { opacity: 0.5 },
          ]}
          disabled={selectedIds.size === 0 || submitting}
          onPress={handleSubmit}
          activeOpacity={0.85}
        >
          {submitting ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <Text style={styles.submitButtonText}>
              添加到书单{selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}
            </Text>
          )}
        </TouchableOpacity>
      </View>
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
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingTop: 80,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: spacing.md,
      paddingTop: spacing.xl,
      paddingBottom: spacing.sm,
    },
    headerButton: {
      width: 40,
      height: 40,
      alignItems: 'center',
      justifyContent: 'center',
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
    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: spacing.md,
      marginBottom: spacing.xs,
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
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    cover: {
      width: 40,
      height: 58,
      borderRadius: borderRadius.sm,
      overflow: 'hidden',
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.colors.surface,
    },
    coverImage: {
      width: '100%',
      height: '100%',
      justifyContent: 'center',
      alignItems: 'center',
    },
    coverLetter: {
      fontSize: 18,
      fontWeight: 'bold',
      color: '#fff',
    },
    info: {
      flex: 1,
    },
    title: {
      fontSize: fontSizes.sm,
      fontWeight: '500',
    },
    author: {
      fontSize: fontSizes.xs,
      marginTop: 2,
    },
    existingTag: {
      fontSize: 11,
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    footerText: {
      fontSize: fontSizes.sm,
    },
    submitButton: {
      minWidth: 140,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm + 2,
      borderRadius: borderRadius.md,
    },
    submitButtonText: {
      color: '#fff',
      fontSize: fontSizes.sm,
      fontWeight: '600',
    },
  });
}
