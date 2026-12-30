import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Book, BookLibraryStats, getApiClient } from '@bookdock/api-client';

const BOOKS_PAGE_SIZE = 100;
/** 书库（书仓）页每页条数：滚动到底部再加载下一页 */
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

// 请求序号：连续切换搜索/筛选时丢弃过期响应，避免旧结果覆盖新结果
let libraryRequestSeq = 0;

interface LibraryState {
  books: Book[];
  isLoading: boolean;
  error: string | null;
  searchQuery: string;
  currentPage: number;
  totalBooks: number;
  selectedBook: Book | null;
  
  // Actions
  fetchBooks: (params?: { page?: number; limit?: number; search?: string }) => Promise<void>;
  addBook: (bookData: Partial<Book>) => Promise<Book | null>;
  updateBook: (id: string, bookData: Partial<Book>) => Promise<void>;
  deleteBook: (id: string) => Promise<void>;
  selectBook: (book: Book | null) => void;
  setSearchQuery: (query: string) => void;
  clearError: () => void;
  updateBookProgress: (bookId: string, progress: number, currentPage?: number) => Promise<void>;

  // 书库（书仓）页分页懒加载状态，独立于推荐页使用的全量 books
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
  /** 重置到第一页并按条件加载（搜索 / 筛选 / 排序变化时调用） */
  fetchLibraryBooks: (query?: LibraryBookQuery) => Promise<void>;
  /** 追加加载下一页 */
  loadMoreLibraryBooks: () => Promise<void>;
}

export const useLibraryStore = create<LibraryState>()(
  persist(
    (set, get) => ({
      books: [],
      isLoading: false,
      error: null,
      searchQuery: '',
      currentPage: 1,
      totalBooks: 0,
      selectedBook: null,

      fetchBooks: async (params) => {
        set({ isLoading: true, error: null });
        
        try {
          const apiClient = getApiClient();
          const { searchQuery, currentPage: page } = get();
          const request = {
            page: params?.page ?? page,
            limit: params?.limit ?? BOOKS_PAGE_SIZE,
            search: params?.search ?? searchQuery,
          };
          const response = await apiClient.getBooks(request);

          if (response.success && response.data) {
            const firstPage = response.data;
            let books = firstPage.books;

            if (!params?.page && firstPage.totalPages > firstPage.page) {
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
            set({ error: response.error || 'Failed to fetch books', isLoading: false });
          }
        } catch (error) {
          set({ error: (error as Error).message, isLoading: false });
        }
      },

      addBook: async (bookData) => {
        try {
          const apiClient = getApiClient();
          const response = await apiClient.addBook(bookData);
          
          if (response.success && response.data) {
            set((state) => ({
              books: [response.data!, ...state.books],
              totalBooks: state.totalBooks + 1,
            }));
            return response.data;
          } else {
            set({ error: response.error || 'Failed to add book' });
            return null;
          }
        } catch (error) {
          set({ error: (error as Error).message });
          return null;
        }
      },

      updateBook: async (id, bookData) => {
        try {
          const apiClient = getApiClient();
          const response = await apiClient.updateBook(id, bookData);
          
          if (response.success && response.data) {
            set((state) => ({
              books: state.books.map((book) =>
                book.id === id ? response.data! : book
              ),
              selectedBook:
                state.selectedBook?.id === id ? response.data : state.selectedBook,
            }));
          }
        } catch (error) {
          set({ error: (error as Error).message });
        }
      },

      deleteBook: async (id) => {
        try {
          const apiClient = getApiClient();
          const response = await apiClient.deleteBook(id);
          
          if (response.success) {
            set((state) => ({
              books: state.books.filter((book) => book.id !== id),
              totalBooks: state.totalBooks - 1,
              selectedBook: state.selectedBook?.id === id ? null : state.selectedBook,
            }));
          }
        } catch (error) {
          set({ error: (error as Error).message });
        }
      },

      selectBook: (book) => {
        set({ selectedBook: book });
      },

      setSearchQuery: (query) => {
        set({ searchQuery: query });
      },

      clearError: () => {
        set({ error: null });
      },

      updateBookProgress: async (bookId, progress, currentPage) => {
        try {
          const apiClient = getApiClient();
          await apiClient.updateReadingProgress(bookId, progress, currentPage);
          
          set((state) => ({
            books: state.books.map((book) =>
              book.id === bookId
                ? { ...book, readingProgress: progress, currentPage }
                : book
            ),
          }));
        } catch (error) {
          console.error('Failed to update reading progress:', error);
        }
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
        // 刷新时保留上一次的列表，等新数据回来整体替换，避免搜索输入过程中列表反复闪空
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
      partialize: (state) => ({
        // Only persist these fields
        selectedBook: state.selectedBook,
      }),
    }
  )
);

// Selectors for optimized re-renders
export const selectBooksByFormat = (books: Book[], format: Book['fileType']) =>
  books.filter((book) => book.fileType === format);

export const selectRecentlyRead = (books: Book[], limit = 5) =>
  books
    .filter((book) => book.lastReadAt)
    .sort((a, b) => {
      const dateA = new Date(a.lastReadAt!).getTime();
      const dateB = new Date(b.lastReadAt!).getTime();
      return dateB - dateA;
    })
    .slice(0, limit);

export const selectBooksByProgress = (books: Book[]) =>
  books
    .filter((book) => book.readingProgress && book.readingProgress > 0 && book.readingProgress < 100)
    .sort((a, b) => (b.readingProgress || 0) - (a.readingProgress || 0));
