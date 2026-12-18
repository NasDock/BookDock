// @ts-nocheck
import { getApiClient, type Book, type Collection } from "@bookdock/api-client";
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FolderOpen,
  Headphones,
  Heart,
  Plus,
  StickyNote,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { getCoverImageUrl } from "../utils/network";

function BookCover({
  book,
  className = "",
}: {
  book: Book;
  className?: string;
}) {
  const [coverError, setCoverError] = useState(false);
  const coverSrc = getCoverImageUrl(book.coverUrl);
  return (
    <div
      className={`aspect-[2/3] rounded-xl overflow-hidden shadow-lg ${className}`}
    >
      {coverSrc && !coverError ? (
        <img
          src={coverSrc}
          alt={book.title}
          className="w-full h-full object-cover"
          onError={() => setCoverError(true)}
        />
      ) : (
        <div
          className={`w-full h-full flex items-center justify-center bg-gradient-to-br ${getBookGradient(book.title)}`}
        >
          <span className="text-6xl text-white font-bold">
            {book.title.charAt(0)}
          </span>
        </div>
      )}
    </div>
  );
}

function getBookGradient(title: string): string {
  const gradients = [
    "from-blue-400 to-purple-500",
    "from-orange-400 to-red-500",
    "from-green-400 to-teal-500",
    "from-pink-400 to-rose-500",
    "from-cyan-400 to-blue-500",
    "from-amber-400 to-orange-500",
    "from-indigo-400 to-violet-500",
    "from-emerald-400 to-green-500",
  ];
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = title.charCodeAt(i) + ((hash << 5) - hash);
  }
  return gradients[Math.abs(hash) % gradients.length];
}

function parseMetadata(metadata: string | object | undefined | any) {
  if (!metadata) return {};
  if (typeof metadata === "object") return metadata;
  try {
    return JSON.parse(metadata);
  } catch {
    return {};
  }
}

export default function BookDetail() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [book, setBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<{ title: string; index: number }[]>(
    [],
  );
  const [isLoading, setIsLoading] = useState(true);
  const [isFavorite, setIsFavorite] = useState(false);
  const [favoritePending, setFavoritePending] = useState(false);
  const [favoriteToast, setFavoriteToast] = useState<string | null>(null);
  const favoriteToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [descExpanded, setDescExpanded] = useState(false);
  const [showAllChapters, setShowAllChapters] = useState(false);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [showCollectionModal, setShowCollectionModal] = useState(false);
  const [showCreateCollectionModal, setShowCreateCollectionModal] =
    useState(false);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [addingCollectionId, setAddingCollectionId] = useState<string | null>(
    null,
  );
  const [showMoreMenu, setShowMoreMenu] = useState(false);

  // 加载书籍详情
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    async function loadDetails() {
      setIsLoading(true);
      try {
        const api = getApiClient();
        const [bookRes, chapterRes, favRes] = await Promise.all([
          api.getBook(id),
          api.getChapters(id),
          api
            .checkFavorite(id)
            .catch(() => ({ success: false, data: { isFavorite: false } })),
        ]);
        if (!cancelled) {
          if (bookRes.success && bookRes.data) {
            setBook(bookRes.data);
          }
          if (chapterRes.success && chapterRes.data) {
            setChapters(chapterRes.data);
          }
          if (favRes.success && favRes.data) {
            setIsFavorite(favRes.data.isFavorite);
          }
        }
      } catch (err) {
        console.error("Failed to load book details:", err);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    loadDetails();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const handleRead = useCallback(() => {
    if (book) navigate(`/book/${book.id}`);
  }, [navigate, book]);

  const handleTTS = useCallback(async () => {
    if (!book) return;
    // Deep-link straight to the user's last listened chapter so they
    // can resume mid-book without having to scroll back. Falls back to
    // chapter 0 if there's no recorded progress yet.
    try {
      const api = getApiClient();
      const res = await api.getBookLastRead(book.id);
      console.log("[BookDetail] getBookLastRead res:", res);
      const ci =
        res.success && res.data && Number.isFinite(res.data.chapterIndex)
          ? Math.max(0, res.data.chapterIndex)
          : 0;
      console.log("[BookDetail] navigating to ci:", ci);
      navigate(`/book/${book.id}/tts?ci=${ci}&source=detail`);
    } catch (e) {
      console.error("[BookDetail] getBookLastRead error:", e);
      navigate(`/book/${book.id}/tts?ci=0&source=detail`);
    }
  }, [navigate, book]);

  const showFavoriteToast = useCallback((message: string) => {
    if (favoriteToastTimer.current) clearTimeout(favoriteToastTimer.current);
    setFavoriteToast(message);
    favoriteToastTimer.current = setTimeout(() => {
      setFavoriteToast(null);
      favoriteToastTimer.current = null;
    }, 2000);
  }, []);

  useEffect(() => {
    return () => {
      if (favoriteToastTimer.current) clearTimeout(favoriteToastTimer.current);
    };
  }, []);

  const handleToggleFavorite = useCallback(async () => {
    if (!book || favoritePending) return;
    setFavoritePending(true);
    try {
      const api = getApiClient();
      const res = isFavorite
        ? await api.removeFavorite(book.id)
        : await api.addFavorite(book.id);
      if (res.success) {
        const next = !isFavorite;
        setIsFavorite(next);
        showFavoriteToast(next ? "已收藏" : "已取消收藏");
      } else {
        alert(res.message || res.error || "操作失败");
      }
    } catch (err: any) {
      alert(err?.response?.data?.message || "操作失败");
    } finally {
      setFavoritePending(false);
    }
  }, [book, isFavorite, favoritePending, showFavoriteToast]);

  const handleOpenCollectionModal = useCallback(async () => {
    try {
      const api = getApiClient();
      const res = await api.getCollections();
      if (res.success && res.data) {
        setCollections(res.data);
      }
      setShowCollectionModal(true);
    } catch {
      alert("获取书单失败");
    }
  }, []);

  const handleAddToCollection = useCallback(
    async (collectionId: string) => {
      if (!book) return;
      setAddingCollectionId(collectionId);
      try {
        const api = getApiClient();
        const res = await api.addBookToCollection(collectionId, book.id);
        if (res.success) {
          alert("已添加到书单");
          setShowCollectionModal(false);
        } else {
          alert(res.message || "添加失败");
        }
      } catch {
        alert("添加失败");
      } finally {
        setAddingCollectionId(null);
      }
    },
    [book],
  );

  const handleCreateCollection = useCallback(async () => {
    if (!book) return;
    const name = newCollectionName.trim();
    if (!name) {
      alert("请输入书单名称");
      return;
    }
    try {
      const api = getApiClient();
      const createRes = await api.createCollection({ name });
      if (createRes.success && createRes.data) {
        const addRes = await api.addBookToCollection(
          createRes.data.id,
          book.id,
        );
        if (addRes.success) {
          alert("已创建书单并添加书籍");
          setShowCreateCollectionModal(false);
          setShowCollectionModal(false);
          setNewCollectionName("");
        } else {
          alert(addRes.message || "添加失败");
        }
      } else {
        alert(createRes.message || "创建失败");
      }
    } catch {
      alert("操作失败");
    }
  }, [newCollectionName, book]);

  const metadata = useMemo(
    () => parseMetadata((book as any)?.metadata),
    [book],
  );

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-blue-500 border-t-transparent"></div>
      </div>
    );
  }

  if (!book) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900">
        <p className="text-gray-500 dark:text-gray-400">书籍不存在</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {/* Header */}
        <div className="flex items-center justify-between mb-6 relative">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => navigate(-1)}
              className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors flex-shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <h1 className="text-lg font-semibold text-gray-900 dark:text-white truncate">
              {book.title}
            </h1>
          </div>
          <div className="relative">
            <button
              onClick={() => setShowMoreMenu(!showMoreMenu)}
              className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
            >
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                <path d="M10 6a2 2 0 110-4 2 2 0 010 4zM10 12a2 2 0 110-4 2 2 0 010 4zM10 18a2 2 0 110-4 2 2 0 010 4z" />
              </svg>
            </button>
            {showMoreMenu && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setShowMoreMenu(false)}
                />
                <div className="absolute right-0 top-full mt-1 w-44 bg-white dark:bg-gray-800 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700 py-1 z-50">
                  <button
                    onClick={() => {
                      setShowMoreMenu(false);
                      navigate(`/notes?bookId=${book.id}`);
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
                  >
                    <StickyNote className="w-4 h-4 text-gray-500 dark:text-gray-400" />
                    <span className="text-sm text-gray-700 dark:text-gray-200">
                      查看笔记
                    </span>
                  </button>
                  <div className="border-t border-gray-100 dark:border-gray-700" />
                  <button
                    onClick={() => {
                      setShowMoreMenu(false);
                      handleOpenCollectionModal();
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
                  >
                    <FolderOpen className="w-4 h-4 text-gray-500 dark:text-gray-400" />
                    <span className="text-sm text-gray-700 dark:text-gray-200">
                      添加到书单
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* 书籍基本信息 */}
        <div className="flex flex-col sm:flex-row items-start gap-4 sm:gap-6 md:gap-8 mb-8">
          {/* 封面 */}
          <div className="w-32 sm:w-44 md:w-52 flex-shrink-0 self-center sm:self-start">
            <BookCover book={book} />
          </div>

          {/* 信息 */}
          <div className="w-full min-w-0 sm:flex-1 space-y-4">
            {/* 书籍信息 */}
            <div className="space-y-2 pt-1">
              {/* 作者 - 优先使用 authors 数组 */}
              {(book as any).authors?.length > 0 ? (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    作者
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {(book as any).authors.map((a: any) => (
                      <button
                        key={a.id}
                        onClick={() => navigate(`/author/${a.id}`)}
                        className="text-sm text-blue-500 hover:text-blue-600 transition-colors"
                      >
                        {a.name}
                      </button>
                    ))}
                  </div>
                </div>
              ) : book.author ? (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    作者
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {book.author}
                  </span>
                </div>
              ) : null}
              {metadata.tags && metadata.tags.length > 0 && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    标签
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {metadata.tags.join("、")}
                  </span>
                </div>
              )}
              {metadata.category && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    分类
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {Array.isArray(metadata.category)
                      ? metadata.category.join(" > ")
                      : metadata.category}
                  </span>
                </div>
              )}
              {metadata.series && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    丛书
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {metadata.series}
                  </span>
                </div>
              )}
              {book.publisher && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    出版社
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {book.publisher}
                  </span>
                </div>
              )}
              {(book.publishedDate ||
                metadata.publishedDate ||
                metadata.published ||
                metadata.pub_date) && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    出版日期
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {(() => {
                      const date =
                        book.publishedDate ||
                        metadata.publishedDate ||
                        metadata.published ||
                        metadata.pub_date;
                      if (date instanceof Date)
                        return date.toISOString().split("T")[0];
                      if (typeof date === "string") {
                        const d = new Date(date);
                        if (!isNaN(d.getTime()))
                          return d.toISOString().split("T")[0];
                        return date;
                      }
                      return String(date);
                    })()}
                  </span>
                </div>
              )}
              {(book.totalPages || metadata.pages) && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    页数
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {book.totalPages || metadata.pages} 页
                  </span>
                </div>
              )}
              {book.isbn && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    ISBN
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {book.isbn}
                  </span>
                </div>
              )}
              {book.language && book.language !== "zh" && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    语言
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {book.language}
                  </span>
                </div>
              )}
              {book.format && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    格式
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {book.format.toUpperCase()}
                  </span>
                </div>
              )}
              {metadata.rating && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    豆瓣评分
                  </span>
                  <span className="text-sm text-amber-500">
                    ★ {metadata.rating}
                  </span>
                </div>
              )}
              {book.fileSize && (
                <div className="flex items-start gap-3">
                  <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                    文件大小
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    {(book.fileSize / 1024 / 1024).toFixed(1)} MB
                  </span>
                </div>
              )}
              <div className="flex items-start gap-3">
                <span className="text-sm text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                  信息源
                </span>
                {metadata.doubanUrl ? (
                  <a
                    href={metadata.doubanUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm text-blue-500 hover:text-blue-600"
                  >
                    豆瓣 ↗
                  </a>
                ) : (
                  <span className="text-sm text-gray-700 dark:text-gray-300">
                    豆瓣
                  </span>
                )}
              </div>
            </div>

            {/* 操作按钮 */}
            <div className="flex flex-row items-stretch gap-3 pt-2">
              <button
                onClick={handleRead}
                className="flex-1 min-w-0 sm:flex-none sm:w-[200px] md:w-[300px] flex items-center justify-center gap-2 px-6 py-2.5 bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium transition-colors"
              >
                <BookOpen className="w-4 h-4" />
                阅读
              </button>
              <button
                onClick={handleToggleFavorite}
                disabled={favoritePending}
                title={isFavorite ? "取消收藏" : "收藏"}
                aria-label={isFavorite ? "取消收藏" : "收藏"}
                aria-pressed={isFavorite}
                className={`flex items-center justify-center px-3 py-2.5 rounded-lg font-medium transition-colors border disabled:opacity-60 ${
                  isFavorite
                    ? "bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-500 hover:bg-red-100 dark:hover:bg-red-900/30"
                    : "bg-gray-100 dark:bg-gray-700 border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600"
                }`}
              >
                <Heart
                  className={`w-4 h-4 ${isFavorite ? "fill-current" : ""}`}
                />
              </button>
              <button
                onClick={handleTTS}
                className="flex items-center justify-center px-3 py-2.5 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 rounded-lg font-medium transition-colors border border-gray-200 dark:border-gray-600"
                title="听书"
              >
                <Headphones className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* 阅读进度 */}
        {book.readingProgress !== undefined && book.readingProgress > 0 && (
          <div className="bg-white dark:bg-gray-800 rounded-xl p-5 mb-6 shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                阅读进度
              </h2>
              <button
                onClick={handleRead}
                className="px-4 py-1.5 text-sm text-blue-500 border border-blue-500 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors"
              >
                继续阅读
              </button>
            </div>
            <div className="text-4xl font-bold text-blue-500 mb-2">
              {Math.round(book.readingProgress)}%
            </div>
            <div className="h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden mb-2">
              <div
                className="h-full bg-blue-500 rounded-full transition-all"
                style={{ width: `${book.readingProgress}%` }}
              />
            </div>
            {book.currentPage !== undefined && (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                上次阅读到：第 {book.currentPage} 页
              </p>
            )}
          </div>
        )}

        {/* 内容简介 */}
        {(book.description || metadata.summary) && (
          <div className="bg-white dark:bg-gray-800 rounded-xl p-5 mb-6 shadow-sm">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">
              内容简介
            </h2>
            <p
              className={`text-gray-700 dark:text-gray-300 leading-relaxed ${
                descExpanded ? "" : "line-clamp-5"
              }`}
            >
              {book.description || metadata.summary}
            </p>
            <button
              onClick={() => setDescExpanded(!descExpanded)}
              className="flex items-center gap-1 mt-3 text-blue-500 hover:text-blue-600 text-sm font-medium"
            >
              {descExpanded ? (
                <>
                  收起 <ChevronUp className="w-4 h-4" />
                </>
              ) : (
                <>
                  展开 <ChevronDown className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        )}

        {/* 作者简介 */}
        {metadata.authorIntro && (
          <div className="bg-white dark:bg-gray-800 rounded-xl p-5 mb-6 shadow-sm">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">
              作者简介
            </h2>
            <div className="flex flex-col sm:flex-row gap-4">
              <div className="w-14 h-14 rounded-full bg-blue-500 flex items-center justify-center flex-shrink-0 self-center sm:self-start">
                <span className="text-xl font-bold text-white">
                  {book.author?.charAt(0) || "?"}
                </span>
              </div>
              <div className="flex-1">
                <h3 className="font-semibold text-gray-900 dark:text-white mb-1 text-center sm:text-left">
                  {book.author}
                </h3>
                <p className="text-sm text-gray-600 dark:text-gray-400 leading-relaxed line-clamp-4">
                  {metadata.authorIntro}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* 目录 */}
        {chapters.length > 0 && (
          <div className="bg-white dark:bg-gray-800 rounded-xl p-5 mb-6 shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                目录
              </h2>
              <span className="text-sm text-gray-500 dark:text-gray-400">
                共 {chapters.length} 章
              </span>
            </div>
            <div className="space-y-1">
              {(showAllChapters ? chapters : chapters.slice(0, 5)).map(
                (chapter, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-3 py-2.5 px-3 hover:bg-gray-50 dark:hover:bg-gray-700/50 rounded-lg cursor-pointer transition-colors"
                    onClick={handleRead}
                  >
                    <span className="text-sm text-gray-400 w-8">
                      {idx + 1}.
                    </span>
                    <span className="flex-1 text-gray-800 dark:text-gray-200 truncate">
                      {chapter.title}
                    </span>
                    {idx < (book.currentPage || 0) && (
                      <span className="text-xs text-green-500">已读</span>
                    )}
                    <ChevronRight className="w-4 h-4 text-gray-400" />
                  </div>
                ),
              )}
            </div>
            {chapters.length > 5 && (
              <button
                onClick={() => setShowAllChapters(!showAllChapters)}
                className="w-full mt-3 py-2 text-center text-blue-500 hover:text-blue-600 text-sm font-medium transition-colors"
              >
                {showAllChapters ? "收起目录" : "查看全部目录"}
              </button>
            )}
          </div>
        )}
      </div>

      {/* 添加到书单 Modal */}
      {showCollectionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-md mx-4 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-gray-700">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                添加到书单
              </h3>
              <button
                onClick={() => setShowCollectionModal(false)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto">
              {collections.length === 0 ? (
                <p className="text-center py-10 text-gray-500 dark:text-gray-400">
                  暂无书单，点击下方创建
                </p>
              ) : (
                <div className="divide-y divide-gray-100 dark:divide-gray-700">
                  {collections.map((col) => (
                    <button
                      key={col.id}
                      className="w-full flex items-center justify-between px-5 py-3.5 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors text-left"
                      onClick={() => handleAddToCollection(col.id)}
                      disabled={addingCollectionId === col.id}
                    >
                      <div className="flex items-center gap-3">
                        <FolderOpen className="w-5 h-5 text-blue-500" />
                        <span className="text-gray-900 dark:text-white font-medium">
                          {col.name}
                        </span>
                      </div>
                      {addingCollectionId === col.id ? (
                        <div className="animate-spin rounded-full h-4 w-4 border-2 border-blue-500 border-t-transparent" />
                      ) : (
                        <span className="text-sm text-gray-400">
                          {col.bookCount ?? 0} 本
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="px-5 py-4 border-t border-gray-200 dark:border-gray-700">
              <button
                onClick={() => {
                  setShowCollectionModal(false);
                  setShowCreateCollectionModal(true);
                }}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium transition-colors"
              >
                <Plus className="w-4 h-4" />
                新建书单
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 新建书单 Modal */}
      {showCreateCollectionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-md mx-4 p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                新建书单
              </h3>
              <button
                onClick={() => setShowCreateCollectionModal(false)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <input
              type="text"
              placeholder="书单名称"
              value={newCollectionName}
              onChange={(e) => setNewCollectionName(e.target.value)}
              maxLength={50}
              className="w-full px-4 py-2.5 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 mb-4"
            />
            <button
              onClick={handleCreateCollection}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium transition-colors"
            >
              创建并添加
            </button>
          </div>
        </div>
      )}

      {/* 收藏操作提示 */}
      {favoriteToast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 bg-gray-900/90 text-white px-4 py-2 rounded-lg text-sm shadow-lg z-[60] pointer-events-none">
          {favoriteToast}
        </div>
      )}
    </div>
  );
}
