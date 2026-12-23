import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { getApiClient, type Note } from "@bookdock/api-client";
import type { RootStackParamList } from "../navigation/types";
import { useThemeStore } from "../stores";
import { borderRadius, fontSizes, getTheme, spacing } from "../utils/theme";

interface NoteDetailModalProps {
  note: Note | null;
  onClose: () => void;
}

function formatDate(dateStr?: string): string {
  if (!dateStr) return "-";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function NoteDetailModal({ note, onClose }: NoteDetailModalProps) {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === "dark");
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [opening, setOpening] = useState<"detail" | "reader" | null>(null);

  if (!note) return null;

  const openBook = async (target: "detail" | "reader") => {
    if (opening) return;
    setOpening(target);
    try {
      const res = await getApiClient().getBook(note.bookId);
      if (!res.success || !res.data) {
        throw new Error(res.message || "获取书籍失败");
      }
      onClose();
      if (target === "detail") {
        navigation.navigate("BookDetails", { book: res.data });
      } else {
        navigation.navigate("Reader", { book: res.data });
      }
    } catch (error: any) {
      Alert.alert(
        "提示",
        error?.response?.data?.message || error?.message || "获取书籍失败",
      );
    } finally {
      setOpening(null);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity
          style={StyleSheet.absoluteFill}
          activeOpacity={1}
          onPress={onClose}
        />
        <View
          style={[styles.card, { backgroundColor: theme.colors.surface }]}
        >
          {/* Header */}
          <View style={styles.header}>
            <Text style={[styles.title, { color: theme.colors.text }]}>
              笔记详情
            </Text>
            <TouchableOpacity onPress={onClose} style={styles.closeButton}>
              <Ionicons name="close" size={22} color={theme.colors.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
          >
            {/* Book info */}
            <View style={styles.bookRow}>
              <View
                style={[
                  styles.bookIcon,
                  { backgroundColor: note.color || theme.colors.primary },
                ]}
              >
                <Ionicons name="book-outline" size={20} color="#fff" />
              </View>
              <View style={styles.bookInfo}>
                <Text
                  style={[styles.bookTitle, { color: theme.colors.text }]}
                  numberOfLines={2}
                >
                  {note.bookTitle || "未知书籍"}
                </Text>
                <Text
                  style={[styles.bookAuthor, { color: theme.colors.textSecondary }]}
                  numberOfLines={1}
                >
                  {note.author || "未知作者"}
                </Text>
              </View>
            </View>

            {/* Selected text */}
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary }]}>
                原文摘录
              </Text>
              <View
                style={[
                  styles.quoteBox,
                  {
                    backgroundColor: theme.colors.background,
                    borderLeftColor: theme.colors.primary,
                  },
                ]}
              >
                <Text style={[styles.quoteText, { color: theme.colors.text }]}>
                  {note.text || "无"}
                </Text>
              </View>
            </View>

            {/* Note content */}
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary }]}>
                笔记内容
              </Text>
              <Text style={[styles.noteContent, { color: theme.colors.text }]}>
                {note.note || "无"}
              </Text>
            </View>

            {/* Meta */}
            <View style={[styles.metaBox, { borderTopColor: theme.colors.border }]}>
              <Text style={[styles.metaText, { color: theme.colors.textSecondary }]}>
                创建于 {formatDate(note.createdAt)}
              </Text>
              {note.updatedAt && note.updatedAt !== note.createdAt && (
                <Text style={[styles.metaText, { color: theme.colors.textSecondary }]}>
                  更新于 {formatDate(note.updatedAt)}
                </Text>
              )}
              {note.percentage !== undefined && note.percentage !== null && (
                <Text style={[styles.metaText, { color: theme.colors.textSecondary }]}>
                  位置 {Math.round(note.percentage)}%
                </Text>
              )}
              {note.cfi && (
                <Text style={[styles.metaText, { color: theme.colors.textSecondary }]}>
                  CFI: {note.cfi}
                </Text>
              )}
            </View>
          </ScrollView>

          {/* Footer actions */}
          <View style={[styles.footer, { borderTopColor: theme.colors.border }]}>
            <TouchableOpacity
              style={[styles.footerButton, { backgroundColor: theme.colors.background }]}
              onPress={() => openBook("detail")}
              disabled={!!opening}
            >
              {opening === "detail" ? (
                <ActivityIndicator size="small" color={theme.colors.primary} />
              ) : (
                <Text style={[styles.footerButtonText, { color: theme.colors.text }]}>
                  查看书籍
                </Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.footerButton, { backgroundColor: theme.colors.primary }]}
              onPress={() => openBook("reader")}
              disabled={!!opening}
            >
              {opening === "reader" ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Text style={[styles.footerButtonText, { color: "#fff" }]}>
                  去阅读
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function createStyles(theme: ReturnType<typeof getTheme>) {
  return StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.5)",
      alignItems: "center",
      justifyContent: "center",
      padding: spacing.md,
    },
    card: {
      width: "100%",
      maxWidth: 460,
      maxHeight: "82%",
      borderRadius: borderRadius.lg,
      overflow: "hidden",
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    title: {
      fontSize: fontSizes.lg,
      fontWeight: "700",
    },
    closeButton: {
      width: 32,
      height: 32,
      alignItems: "center",
      justifyContent: "center",
    },
    body: {
      flexGrow: 0,
    },
    bodyContent: {
      padding: spacing.lg,
      gap: spacing.md,
    },
    bookRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.md,
    },
    bookIcon: {
      width: 44,
      height: 44,
      borderRadius: borderRadius.md,
      alignItems: "center",
      justifyContent: "center",
    },
    bookInfo: {
      flex: 1,
    },
    bookTitle: {
      fontSize: fontSizes.md,
      fontWeight: "600",
    },
    bookAuthor: {
      fontSize: fontSizes.sm,
      marginTop: 2,
    },
    section: {
      gap: spacing.xs,
    },
    sectionLabel: {
      fontSize: fontSizes.xs,
      fontWeight: "600",
    },
    quoteBox: {
      padding: spacing.sm,
      borderRadius: borderRadius.sm,
      borderLeftWidth: 3,
    },
    quoteText: {
      fontSize: fontSizes.sm,
      lineHeight: 20,
      fontStyle: "italic",
    },
    noteContent: {
      fontSize: fontSizes.sm,
      lineHeight: 20,
    },
    metaBox: {
      borderTopWidth: 1,
      paddingTop: spacing.sm,
      gap: 4,
    },
    metaText: {
      fontSize: fontSizes.xs,
    },
    footer: {
      flexDirection: "row",
      gap: spacing.sm,
      padding: spacing.md,
      borderTopWidth: 1,
    },
    footerButton: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      minHeight: 42,
      borderRadius: borderRadius.md,
    },
    footerButtonText: {
      fontSize: fontSizes.md,
      fontWeight: "600",
    },
  });
}
