import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getApiClient, type Book, type Collection } from '@bookdock/api-client';
import { useThemeStore } from '../stores';
import { getTheme, spacing, fontSizes, borderRadius } from '../utils/theme';
import { getApiErrorMessage, getApiErrorStatus } from '../utils/apiError';

interface AddToCollectionPanelProps {
  book: Book;
  onClose: () => void;
  /** 任一加入/移出/新建成功后触发，便于父页面刷新书单计数等 */
  onChanged?: () => void;
}

interface AddToCollectionSheetProps {
  visible: boolean;
  book: Book | null;
  onClose: () => void;
  onChanged?: () => void;
}

function isBookInCollection(col: Collection, bookId: string): boolean {
  if (col.bookIds) return col.bookIds.includes(bookId);
  return false;
}

/**
 * 「添加到书单」多选弹层（内容部分，不带 Modal 外壳）。
 * 供 BookDetail 等已有统一 Modal 的页面内嵌，避免同帧切换两个原生 Modal。
 * 交互：点书单即加入/移出（即时生效，不自动关闭）；可就地新建书单并自动加入。
 */
export function AddToCollectionPanel({ book, onClose, onChanged }: AddToCollectionPanelProps) {
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');

  const [collections, setCollections] = useState<Collection[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);

  const styles = useMemo(() => createStyles(theme), [theme]);

  const loadCollections = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await getApiClient().getCollections();
      if (res.success && res.data) {
        setCollections(res.data);
      } else {
        setLoadError(res.message || res.error || '获取书单失败');
      }
    } catch (err) {
      setLoadError(getApiErrorMessage(err, '获取书单失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCollections();
  }, [loadCollections]);

  const markMembership = useCallback((collectionId: string, joined: boolean) => {
    setCollections((prev) =>
      prev.map((col) => {
        if (col.id !== collectionId) return col;
        const ids = col.bookIds ?? [];
        if (joined) {
          if (ids.includes(book.id)) return col;
          return { ...col, bookIds: [...ids, book.id], bookCount: (col.bookCount ?? 0) + 1 };
        }
        if (!ids.includes(book.id)) return col;
        return {
          ...col,
          bookIds: ids.filter((id) => id !== book.id),
          bookCount: Math.max(0, (col.bookCount ?? 1) - 1),
        };
      }),
    );
  }, [book.id]);

  const handleToggle = useCallback(async (col: Collection) => {
    if (pendingId) return;
    const joined = isBookInCollection(col, book.id);
    setPendingId(col.id);
    setFeedback(null);
    try {
      const api = getApiClient();
      if (joined) {
        await api.removeBookFromCollection(col.id, book.id);
        markMembership(col.id, false);
        setFeedback(`已从「${col.name}」移出`);
      } else {
        await api.addBookToCollection(col.id, book.id);
        markMembership(col.id, true);
        setFeedback(`已加入「${col.name}」`);
      }
      onChanged?.();
    } catch (err) {
      if (!joined && getApiErrorStatus(err) === 409) {
        // 已在书单中（其他端加入过）：同步勾选状态，不当作失败
        markMembership(col.id, true);
        setFeedback(`《${book.title}》已在「${col.name}」中`);
        onChanged?.();
      } else {
        Alert.alert('提示', getApiErrorMessage(err, joined ? '移出失败' : '添加失败'));
      }
    } finally {
      setPendingId(null);
    }
  }, [pendingId, book.id, book.title, markMembership, onChanged]);

  const handleCreateAndAdd = useCallback(async () => {
    const name = newName.trim();
    if (!name) {
      Alert.alert('提示', '请输入书单名称');
      return;
    }
    if (creating) return;
    setCreating(true);
    setFeedback(null);
    try {
      const api = getApiClient();
      const createRes = await api.createCollection({ name });
      if (!createRes.success || !createRes.data) {
        Alert.alert('提示', createRes.message || createRes.error || '创建书单失败');
        return;
      }
      const created = createRes.data;
      try {
        await api.addBookToCollection(created.id, book.id);
      } catch (err) {
        // 新建的书单不会 409，其他错误按失败处理
        if (getApiErrorStatus(err) !== 409) throw err;
      }
      setCollections((prev) => [
        { ...created, bookIds: [book.id], bookCount: 1 },
        ...prev,
      ]);
      setNewName('');
      setShowCreate(false);
      Keyboard.dismiss();
      setFeedback(`已创建「${name}」并加入`);
      onChanged?.();
    } catch (err) {
      Alert.alert('提示', getApiErrorMessage(err, '创建书单失败'));
    } finally {
      setCreating(false);
    }
  }, [newName, creating, book.id, onChanged]);

  return (
    <View style={styles.overlay}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭" />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.avoider}
      >
        <View style={[styles.sheet, { backgroundColor: theme.colors.background }]}>
          <View style={[styles.handle, { backgroundColor: theme.colors.border }]} />
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: theme.colors.text }]}>添加到书单</Text>
              <Text
                style={[styles.subtitle, { color: theme.colors.textSecondary }]}
                numberOfLines={1}
              >
                {book.title}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeButton} accessibilityLabel="关闭">
              <Ionicons name="close" size={24} color={theme.colors.textSecondary} />
            </TouchableOpacity>
          </View>

          {feedback ? (
            <Text style={[styles.feedback, { color: theme.colors.success }]}>{feedback}</Text>
          ) : null}

          {loading ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="small" color={theme.colors.primary} />
            </View>
          ) : loadError ? (
            <View style={styles.centerBox}>
              <Text style={{ color: theme.colors.textSecondary }}>{loadError}</Text>
              <TouchableOpacity onPress={loadCollections} style={{ marginTop: spacing.sm }}>
                <Text style={{ color: theme.colors.primary }}>点击重试</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <ScrollView
              style={styles.list}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {collections.length === 0 ? (
                <Text style={[styles.empty, { color: theme.colors.textSecondary }]}>
                  还没有书单，在下方新建一个吧
                </Text>
              ) : (
                collections.map((col) => {
                  const checked = isBookInCollection(col, book.id);
                  const pending = pendingId === col.id;
                  return (
                    <TouchableOpacity
                      key={col.id}
                      style={[styles.row, { borderBottomColor: theme.colors.border }]}
                      onPress={() => handleToggle(col)}
                      disabled={!!pendingId || creating}
                      activeOpacity={0.7}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked }}
                    >
                      <Ionicons
                        name={checked ? 'checkmark-circle' : 'ellipse-outline'}
                        size={24}
                        color={checked ? theme.colors.primary : theme.colors.textSecondary}
                      />
                      <View style={styles.rowInfo}>
                        <Text
                          style={[styles.rowName, { color: theme.colors.text }]}
                          numberOfLines={1}
                        >
                          {col.name}
                        </Text>
                        <Text style={[styles.rowMeta, { color: theme.colors.textSecondary }]}>
                          {checked ? `已加入 · 共 ${col.bookCount ?? 0} 本` : `共 ${col.bookCount ?? 0} 本`}
                        </Text>
                      </View>
                      {pending ? (
                        <ActivityIndicator size="small" color={theme.colors.primary} />
                      ) : checked ? (
                        <Text style={[styles.toggleHint, { color: theme.colors.primary }]}>
                          点击移出
                        </Text>
                      ) : null}
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
          )}

          {showCreate ? (
            <View style={styles.createRow}>
              <TextInput
                style={[
                  styles.input,
                  {
                    color: theme.colors.text,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface,
                  },
                ]}
                placeholder="新书单名称"
                placeholderTextColor={theme.colors.textSecondary}
                value={newName}
                onChangeText={setNewName}
                maxLength={50}
                autoFocus
                returnKeyType="done"
                onSubmitEditing={handleCreateAndAdd}
              />
              <TouchableOpacity
                style={[
                  styles.createConfirm,
                  { backgroundColor: theme.colors.primary },
                  creating && { opacity: 0.5 },
                ]}
                onPress={handleCreateAndAdd}
                disabled={creating}
              >
                {creating ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Text style={styles.createConfirmText}>创建并添加</Text>
                )}
              </TouchableOpacity>
            </View>
          ) : null}

          <TouchableOpacity
            style={[styles.newButton, { borderColor: theme.colors.border }]}
            onPress={() => setShowCreate((v) => !v)}
            disabled={creating}
          >
            <Ionicons
              name={showCreate ? 'remove' : 'add'}
              size={20}
              color={theme.colors.primary}
            />
            <Text style={[styles.newButtonText, { color: theme.colors.primary }]}>
              {showCreate ? '收起新建' : '新建书单'}
            </Text>
          </TouchableOpacity>
          <Text style={[styles.hint, { color: theme.colors.textSecondary }]}>
            点击书单即可加入，再点一次移出；可连续加入多个书单
          </Text>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

/** 独立弹出版本：内部是 Modal + 面板，适配书库/搜索/作者页等无其他 Modal 冲突的页面 */
export function AddToCollectionSheet({
  visible,
  book,
  onClose,
  onChanged,
}: AddToCollectionSheetProps) {
  return (
    <Modal
      visible={visible && !!book}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      {visible && book ? (
        <AddToCollectionPanel book={book} onClose={onClose} onChanged={onChanged} />
      ) : null}
    </Modal>
  );
}

function createStyles(theme: ReturnType<typeof getTheme>) {
  return StyleSheet.create({
    overlay: {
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
    handle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: borderRadius.full,
      marginBottom: spacing.sm,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: spacing.xs,
    },
    title: {
      fontSize: fontSizes.lg,
      fontWeight: '600',
    },
    subtitle: {
      fontSize: fontSizes.xs,
      marginTop: 2,
    },
    closeButton: {
      width: 40,
      height: 40,
      alignItems: 'center',
      justifyContent: 'center',
    },
    feedback: {
      fontSize: fontSizes.xs,
      marginBottom: spacing.xs,
    },
    list: {
      maxHeight: 340,
    },
    centerBox: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: spacing.lg,
      gap: spacing.xs,
    },
    empty: {
      textAlign: 'center',
      paddingVertical: spacing.lg,
      fontSize: fontSizes.sm,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: spacing.sm + 2,
      borderBottomWidth: StyleSheet.hairlineWidth,
      gap: spacing.sm,
    },
    rowInfo: {
      flex: 1,
    },
    rowName: {
      fontSize: fontSizes.md,
      fontWeight: '500',
    },
    rowMeta: {
      fontSize: fontSizes.xs,
      marginTop: 2,
    },
    toggleHint: {
      fontSize: 11,
    },
    createRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: spacing.sm,
    },
    input: {
      flex: 1,
      borderWidth: 1,
      borderRadius: borderRadius.md,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
      fontSize: fontSizes.md,
    },
    createConfirm: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderRadius: borderRadius.md,
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: 96,
    },
    createConfirmText: {
      color: '#fff',
      fontSize: fontSizes.sm,
      fontWeight: '600',
    },
    newButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderRadius: borderRadius.md,
      paddingVertical: spacing.sm + 2,
      marginTop: spacing.md,
    },
    newButtonText: {
      fontSize: fontSizes.sm,
      fontWeight: '500',
    },
    hint: {
      fontSize: 11,
      textAlign: 'center',
      marginTop: spacing.sm,
    },
  });
}
