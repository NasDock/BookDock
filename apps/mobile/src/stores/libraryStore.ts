import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import type { Book, BookLibraryStats } from '@bookdock/api-client';
import type { ReaderPosition } from '@bookdock/ebook-reader';
import type { LocalBook, ReadingState } from '../types';
import { getApiClient } from '@bookdock/api-client';
import { useAuthStore } from './authStore';

// Storage keys
const READING_PROGRESS_KEY = 'bookdock-reading-progress';
const BOOKS_PAGE_SIZE = 100;
/** 书库页每页条数：滚动到底部再加载下一页 */
export const LIBRARY_PAGE_SIZE = 200;

export interface LibraryBookQuery {
  search?: string;
  author?: string;
  format?: string;
  progress?: 'all' | 'unread' | 'reading' | 'completed';
  sortBy?: 'addedAt' | 'title' | 'author' | 'lastRead';
  order?: 'asc' | 'desc';
}

function buildLibraryRequest(query: LibraryBookQuery, page: number) {
  return {
    page,
    limit: LIBRARY_PAGE_SIZE,
    search: query.search?.trim() || undefined,
    author: query.author?.trim() || undefined,
    format: query.format && query.format !== 'all' ? query.format : undefined,
    progress: query.progress && query.progress !== 'all' ? query.progress : undefined,
    sortBy: query.sortBy === 'lastRead' ? 'lastRead' : query.sortBy === 'addedAt' ? 'createdAt' : (query.sortBy || 'createdAt'),
    order: query.order || 'desc',
    // 列表页不需要 description / metadata 等大字段，精简后可显著减小分页响应体
    fields: 'summary' as const,
  };
}

// 请求序号：筛选条件连续切换时丢弃过期响应，避免旧结果覆盖新结果
let libraryRequestSeq = 0;

interface LibraryState {
  books: Book[];
  localBooks: LocalBook[];
  isLoading: boolean;
  error: string | null;
  searchQuery: string;
  currentPage: number;
  totalBooks: number;
  selectedBook: Book | null;
  viewMode: 'grid' | 'list';

  // Actions
  setBooks: (books: Book[]) => void;
  setLocalBooks: (books: LocalBook[]) => void;
  addLocalBook: (book: LocalBook) => void;
  removeLocalBook: (bookId: string) => void;
  setSelectedBook: (book: Book | null) => void;
  setSearchQuery: (query: string) => void;
  setViewMode: (mode: 'grid' | 'list') => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  clearError: () => void;

  // Server API
  fetchBooks: (params?: { page?: number; limit?: number; search?: string }) => Promise<void>;
  searchBooks: (query: string) => Promise<Book[]>;

  // Reading progress
  getReadingProgress: (bookId: string) => ReaderPosition | null;
  saveReadingProgress: (bookId: string, position: ReaderPosition) => Promise<void>;
  syncReadingProgress: (bookId: string) => Promise<void>;

  // Local file management
  /** 下载书籍到本地；失败时抛出带具体原因的 Error（HTTP 状态码 / 网络错误） */
  downloadBook: (book: Book) => Promise<string>;
  deleteLocalBook: (bookId: string) => Promise<void>;
  getLocalBookPath: (bookId: string) => string | null;

  // 书库页分页懒加载状态（独立于其他页面依赖的全量 books）
  libraryBooks: Book[];
  libraryTotal: number;
  libraryPage: number;
  libraryHasMore: boolean;
  libraryLoading: boolean;
  libraryLoadingMore: boolean;
  libraryError: string | null;
  /** 仅“加载更多”失败时的错误（首屏/刷新失败写入 libraryError） */
  libraryLoadMoreError: string | null;
  libraryStats: BookLibraryStats | null;
  libraryQuery: LibraryBookQuery;
  /** 重置到第一页并按条件加载（筛选变化 / 下拉刷新时调用） */
  fetchLibraryBooks: (query?: LibraryBookQuery) => Promise<void>;
  /** 追加加载下一页 */
  loadMoreLibraryBooks: () => Promise<void>;
}

export const useLibraryStore = create<LibraryState>()(
  persist(
    (set, get) => ({
      books: [],
      localBooks: [],
      isLoading: false,
      error: null,
      searchQuery: '',
      currentPage: 1,
      totalBooks: 0,
      selectedBook: null,
      viewMode: 'grid',

      setBooks: (books) => set({ books }),

      setLocalBooks: (localBooks) => set({ localBooks }),

      addLocalBook: (book) => set((state) => {
        const exists = state.localBooks.find((b) => b.id === book.id);
        if (exists) {
          return { localBooks: state.localBooks.map((b) => b.id === book.id ? book : b) };
        }
        return { localBooks: [...state.localBooks, book] };
      }),

      removeLocalBook: (bookId) => set((state) => ({
        localBooks: state.localBooks.filter((b) => b.id !== bookId),
      })),

      setSelectedBook: (book) => set({ selectedBook: book }),

      setSearchQuery: (query) => set({ searchQuery: query }),

      setViewMode: (mode) => set({ viewMode: mode }),

      setLoading: (isLoading) => set({ isLoading }),

      setError: (error) => set({ error }),

      clearError: () => set({ error: null }),

      // Server API
      fetchBooks: async (params = {}) => {
        set({ isLoading: true, error: null });
        try {
          const apiClient = getApiClient();
          const request = {
            ...params,
            limit: params.limit ?? BOOKS_PAGE_SIZE,
            page: params.page ?? 1,
          };
          const response = await apiClient.getBooks(request);
          if (response.success && response.data) {
            const firstPage = response.data;
            let books = firstPage.books;

            if (!params.page && firstPage.totalPages > firstPage.page) {
              const remainingPages = Array.from(
                { length: firstPage.totalPages - firstPage.page },
                (_, index) => firstPage.page + index + 1,
              );
              const pageResponses = await Promise.all(
                remainingPages.map((nextPage) =>
                  apiClient.getBooks({ ...request, page: nextPage }),
                ),
              );

              books = [
                ...books,
                ...pageResponses.flatMap((pageResponse) =>
                  pageResponse.success && pageResponse.data
                    ? pageResponse.data.books
                    : [],
                ),
              ];
            }

            set({
              books,
              totalBooks: firstPage.total,
              currentPage: firstPage.page,
              isLoading: false,
            });
          } else {
            set({ error: response.error || 'Failed to load books', isLoading: false });
          }
        } catch (error) {
          set({ error: (error as Error).message || 'Network error', isLoading: false });
        }
      },

      searchBooks: async (query) => {
        try {
          const apiClient = getApiClient();
          const response = await apiClient.getBooks({ search: query, limit: BOOKS_PAGE_SIZE });
          if (response.success && response.data) {
            const firstPage = response.data;
            if (firstPage.totalPages <= firstPage.page) {
              return firstPage.books;
            }

            const pageResponses = await Promise.all(
              Array.from(
                { length: firstPage.totalPages - firstPage.page },
                (_, index) => firstPage.page + index + 1,
              ).map((page) => apiClient.getBooks({ search: query, limit: BOOKS_PAGE_SIZE, page })),
            );

            return [
              ...firstPage.books,
              ...pageResponses.flatMap((pageResponse) =>
                pageResponse.success && pageResponse.data
                  ? pageResponse.data.books
                  : [],
              ),
            ];
          }
          return [];
        } catch {
          return [];
        }
      },

      getReadingProgress: (_bookId) => {
        return null;
      },

      saveReadingProgress: async (bookId, position) => {
        try {
          const apiClient = getApiClient();
          await apiClient.updateReadingProgress(
            bookId,
            position.percentage,
            position.currentPage,
            position.scrollOffset
          );

          const key = `${READING_PROGRESS_KEY}_${bookId}`;
          const progressData: ReadingState = {
            bookId,
            position,
            lastReadAt: new Date().toISOString(),
          };
          await AsyncStorage.setItem(key, JSON.stringify(progressData));
        } catch (error) {
          console.error('Failed to save reading progress:', error);
        }
      },

      syncReadingProgress: async (bookId) => {
        try {
          const apiClient = getApiClient();
          const response = await apiClient.getReadingProgress(bookId);
          if (response.success && response.data) {
            const key = `${READING_PROGRESS_KEY}_${bookId}`;
            const progressData: ReadingState = {
              bookId,
              position: {
                percentage: response.data.progressPct,
                currentPage: response.data.currentChapter,
                scrollOffset: response.data.scrollOffset,
              },
              lastReadAt: new Date().toISOString(),
            };
            await AsyncStorage.setItem(key, JSON.stringify(progressData));
          }
        } catch (error) {
          console.error('Failed to sync reading progress:', error);
        }
      },

      downloadBook: async (book) => {
        const apiClient = getApiClient();
        const booksDir = `${FileSystem.documentDirectory}books/`;

        // Create directory
        const dirInfo = await FileSystem.getInfoAsync(booksDir);
        if (!dirInfo.exists) {
          await FileSystem.makeDirectoryAsync(booksDir, { intermediates: true });
        }

        // 本地文件名只用书籍 id + 清洗后的扩展名：
        // 书名可能含有 / # ? % 等字符或超长，直接拼进路径会导致原生层
        // 解析/写入失败（这也是之前下载经常失败的主因）。这里与鸿蒙端保持一致。
        const ext =
          (book.fileType || book.format || 'epub')
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '') || 'epub';
        const localPath = `${booksDir}${book.id}.${ext}`;

        // 已下载且文件有效则直接复用
        const fileInfo = await FileSystem.getInfoAsync(localPath);
        if (fileInfo.exists && !fileInfo.isDirectory && fileInfo.size > 0) {
          const localBook: LocalBook = {
            ...book,
            localPath,
            isDownloaded: true,
            lastSyncedAt: new Date().toISOString(),
          };
          get().addLocalBook(localBook);
          return localPath;
        }
        // 清理上次失败残留的空文件/半截文件
        if (fileInfo.exists) {
          await FileSystem.deleteAsync(localPath, { idempotent: true });
        }

        // 交给原生下载器流式写入文件：避免 fetch blob + FileReader + base64
        // 在 RN 里把整本书读进内存（大书容易失败/OOM），同时能拿到 HTTP 状态码。
        const token = useAuthStore.getState().token || '';
        const url = `${apiClient.baseURL}/books/${book.id}/download`;

        let result: FileSystem.FileSystemDownloadResult;
        try {
          result = await FileSystem.downloadAsync(url, localPath, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          console.error('Failed to download book:', error);
          throw new Error(`网络请求失败：${reason}`);
        }

        if (result.status !== 200) {
          // downloadAsync 会把非 2xx 的响应体也写进本地文件，先读出服务端
          // 返回的错误信息（如 404 的具体缺失路径），再清理文件。
          let serverMessage = '';
          try {
            const raw = await FileSystem.readAsStringAsync(localPath);
            try {
              const parsed = JSON.parse(raw);
              if (parsed && typeof parsed.message === 'string') {
                serverMessage = parsed.message;
              }
            } catch {
              serverMessage = raw.trim().slice(0, 200);
            }
          } catch {
            // 忽略读取错误体失败
          }
          await FileSystem.deleteAsync(localPath, { idempotent: true }).catch(() => {});
          const hint =
            result.status === 401 || result.status === 403
              ? '登录状态已失效，请重新登录'
              : result.status === 404
                ? '服务器上找不到该书籍文件'
                : '服务器返回异常';
          console.error('Failed to download book: HTTP', result.status, serverMessage);
          throw new Error(
            serverMessage
              ? `HTTP ${result.status}：${serverMessage}`
              : `HTTP ${result.status}，${hint}`,
          );
        }

        const downloadedInfo = await FileSystem.getInfoAsync(localPath);
        if (!downloadedInfo.exists || downloadedInfo.isDirectory || downloadedInfo.size <= 0) {
          await FileSystem.deleteAsync(localPath, { idempotent: true }).catch(() => {});
          throw new Error('下载的文件为空');
        }

        const localBook: LocalBook = {
          ...book,
          localPath,
          isDownloaded: true,
          lastSyncedAt: new Date().toISOString(),
        };

        get().addLocalBook(localBook);
        return localPath;
      },

      deleteLocalBook: async (bookId) => {
        try {
          const localBook = get().localBooks.find((b) => b.id === bookId);
          if (localBook?.localPath) {
            const fileInfo = await FileSystem.getInfoAsync(localBook.localPath);
            if (fileInfo.exists) {
              await FileSystem.deleteAsync(localBook.localPath);
            }
          }
          get().removeLocalBook(bookId);
        } catch (error) {
          console.error('Failed to delete local book:', error);
        }
      },

      getLocalBookPath: (bookId) => {
        const localBook = get().localBooks.find((b) => b.id === bookId);
        return localBook?.localPath || null;
      },

      // ─── 书库页分页懒加载 ───────────────────────────────────────────────
      libraryBooks: [],
      libraryTotal: 0,
      libraryPage: 1,
      libraryHasMore: false,
      libraryLoading: false,
      libraryLoadingMore: false,
      libraryError: null,
      libraryLoadMoreError: null,
      libraryStats: null,
      libraryQuery: {},

      fetchLibraryBooks: async (query) => {
        const seq = ++libraryRequestSeq;
        const requestQuery = query ?? get().libraryQuery;
        // 刷新时保留上一次的列表，等新数据回来整体替换，避免切换筛选时列表反复闪空
        set({
          libraryQuery: requestQuery,
          libraryLoading: true,
          libraryLoadingMore: false,
          libraryError: null,
          libraryLoadMoreError: null,
        });

        try {
          const apiClient = getApiClient();
          const response = await apiClient.getBooks(buildLibraryRequest(requestQuery, 1));
          if (seq !== libraryRequestSeq) return; // 已有更新的请求，丢弃
          if (response.success && response.data) {
            const data = response.data;
            set({
              libraryBooks: data.books,
              libraryTotal: data.total,
              libraryPage: data.page,
              libraryHasMore: data.page < data.totalPages,
              libraryStats: data.stats ?? get().libraryStats,
              libraryLoading: false,
            });
          } else {
            set({
              libraryError: response.error || '加载书库失败',
              libraryLoading: false,
            });
          }
        } catch (error) {
          if (seq !== libraryRequestSeq) return;
          set({
            libraryError: (error as Error).message || '网络错误',
            libraryLoading: false,
          });
        }
      },

      loadMoreLibraryBooks: async () => {
        const {
          libraryLoading,
          libraryLoadingMore,
          libraryHasMore,
          libraryPage,
          libraryQuery,
          libraryBooks,
        } = get();
        if (libraryLoading || libraryLoadingMore || !libraryHasMore) return;

        const seq = libraryRequestSeq;
        const nextPage = libraryPage + 1;
        set({ libraryLoadingMore: true, libraryLoadMoreError: null });

        try {
          const apiClient = getApiClient();
          const response = await apiClient.getBooks(buildLibraryRequest(libraryQuery, nextPage));
          if (seq !== libraryRequestSeq) return; // 期间查询已重置，丢弃
          if (response.success && response.data) {
            const data = response.data;
            // 翻页期间数据变动可能造成重复，按 id 去重追加
            const seen = new Set(libraryBooks.map((b) => b.id));
            const appended = data.books.filter((b) => !seen.has(b.id));
            set({
              libraryBooks: [...libraryBooks, ...appended],
              libraryTotal: data.total,
              libraryPage: data.page,
              libraryHasMore: data.page < data.totalPages,
              libraryStats: data.stats ?? get().libraryStats,
              libraryError: null,
              libraryLoadingMore: false,
            });
          } else {
            set({
              libraryLoadMoreError: response.error || '加载更多失败',
              libraryLoadingMore: false,
            });
          }
        } catch (error) {
          if (seq !== libraryRequestSeq) return;
          set({
            libraryLoadMoreError: (error as Error).message || '网络错误',
            libraryLoadingMore: false,
          });
        }
      },
    }),
    {
      name: 'bookdock-library',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        books: state.books,
        localBooks: state.localBooks,
        viewMode: state.viewMode,
      }),
    }
  )
);

// Helper to load reading progress from AsyncStorage
export async function loadReadingProgress(bookId: string): Promise<ReadingState | null> {
  try {
    const key = `${READING_PROGRESS_KEY}_${bookId}`;
    const data = await AsyncStorage.getItem(key);
    if (data) {
      return JSON.parse(data) as ReadingState;
    }
    return null;
  } catch {
    return null;
  }
}
