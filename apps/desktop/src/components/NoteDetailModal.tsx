import type { Note } from "@bookdock/api-client";
import { BookOpen, Clock, User, X } from "lucide-react";
import { useNavigate } from "react-router-dom";

function formatDate(dateStr: string): string {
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

interface NoteDetailModalProps {
  note: Note | null;
  onClose: () => void;
}

export default function NoteDetailModal({ note, onClose }: NoteDetailModalProps) {
  const navigate = useNavigate();

  if (!note) return null;

  const handleViewBookDetail = () => {
    onClose();
    navigate(`/book/${note.bookId}/detail`);
  };

  const handleOpenReader = () => {
    onClose();
    navigate(`/book/${note.bookId}`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-gray-800 rounded-xl shadow-xl max-w-lg w-full max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 dark:border-gray-700">
          <h2 className="text-lg font-bold text-gray-900 dark:text-white">
            笔记详情
          </h2>
          <button
            onClick={onClose}
            className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
            title="关闭"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-5 overflow-y-auto space-y-5">
          {/* Book info */}
          <div className="flex items-center gap-3">
            <div
              className={`w-12 h-12 rounded-lg flex-shrink-0 flex items-center justify-center bg-gradient-to-br ${
                note.color ? "" : getBookGradient(note.bookTitle || "")
              }`}
              style={note.color ? { background: note.color } : undefined}
            >
              <BookOpen className="w-6 h-6 text-white" />
            </div>
            <div className="flex-1 min-w-0">
              <button
                onClick={handleViewBookDetail}
                className="text-base font-semibold text-gray-900 dark:text-white truncate hover:text-blue-500 transition-colors text-left max-w-full"
                title="查看书籍详情"
              >
                {note.bookTitle || "未知书籍"}
              </button>
              {note.author && (
                <p className="flex items-center gap-1 text-sm text-gray-500 dark:text-gray-400 mt-0.5">
                  <User className="w-3.5 h-3.5" />
                  {note.author}
                </p>
              )}
            </div>
          </div>

          {/* Selected text */}
          <div>
            <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">
              原文摘录
            </p>
            {note.text ? (
              <p className="text-sm text-gray-700 dark:text-gray-300 italic border-l-2 border-amber-400 pl-3 whitespace-pre-wrap break-words">
                {note.text}
              </p>
            ) : (
              <p className="text-sm text-gray-400 dark:text-gray-500">无</p>
            )}
          </div>

          {/* Note content */}
          <div>
            <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">
              笔记内容
            </p>
            {note.note ? (
              <p className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap break-words">
                {note.note}
              </p>
            ) : (
              <p className="text-sm text-gray-400 dark:text-gray-500">无</p>
            )}
          </div>

          {/* Meta */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-gray-400 dark:text-gray-500 pt-3 border-t border-gray-100 dark:border-gray-700">
            <span className="flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              创建于 {formatDate(note.createdAt)}
            </span>
            {note.updatedAt && note.updatedAt !== note.createdAt && (
              <span>更新于 {formatDate(note.updatedAt)}</span>
            )}
            {note.percentage !== undefined && note.percentage !== null && (
              <span>位置 {Math.round(note.percentage)}%</span>
            )}
            {note.cfi && (
              <span className="break-all">CFI: {note.cfi}</span>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-gray-100 dark:border-gray-700">
          <button
            onClick={handleViewBookDetail}
            className="px-4 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
          >
            查看书籍
          </button>
          <button
            onClick={handleOpenReader}
            className="px-4 py-2 rounded-lg text-sm bg-blue-500 hover:bg-blue-600 text-white font-medium transition-colors"
          >
            去阅读
          </button>
        </div>
      </div>
    </div>
  );
}
