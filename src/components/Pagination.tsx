import React from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';

interface PaginationProps {
  totalItems: number;
  currentPage: number;
  onPageChange: (page: number) => void;
  pageSize?: number;
}

export const Pagination: React.FC<PaginationProps> = ({
  totalItems,
  currentPage,
  onPageChange,
  pageSize = 6,
}) => {
  const totalPages = Math.ceil(totalItems / pageSize);
  if (totalPages <= 1) return null;

  const firstVisiblePage = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
  const visiblePages = Array.from(
    { length: Math.min(totalPages, 5) },
    (_, index) => firstVisiblePage + index
  );
  const firstItem = (currentPage - 1) * pageSize + 1;
  const lastItem = Math.min(currentPage * pageSize, totalItems);

  const buttonClass =
    'inline-flex h-9 min-w-9 items-center justify-center rounded-lg border px-2 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <nav
      aria-label="Phân trang"
      className="flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="text-xs font-semibold text-slate-500">
        Hiển thị {firstItem}–{lastItem} / {totalItems}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-label="Đến trang đầu"
          title="Đến trang đầu"
          disabled={currentPage === 1}
          onClick={() => onPageChange(1)}
          className={`${buttonClass} border-slate-200 text-slate-600 hover:bg-slate-50`}
        >
          <ChevronsLeft size={16} />
        </button>
        <button
          type="button"
          aria-label="Trang trước"
          title="Trang trước"
          disabled={currentPage === 1}
          onClick={() => onPageChange(currentPage - 1)}
          className={`${buttonClass} border-slate-200 text-slate-600 hover:bg-slate-50`}
        >
          <ChevronLeft size={16} />
        </button>
        {visiblePages.map((page) => (
          <button
            key={page}
            type="button"
            aria-label={`Trang ${page}`}
            aria-current={page === currentPage ? 'page' : undefined}
            disabled={page === currentPage}
            onClick={() => onPageChange(page)}
            className={`${buttonClass} ${
              page === currentPage
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {page}
          </button>
        ))}
        <button
          type="button"
          aria-label="Trang tiếp theo"
          title="Trang tiếp theo"
          disabled={currentPage === totalPages}
          onClick={() => onPageChange(currentPage + 1)}
          className={`${buttonClass} border-slate-200 text-slate-600 hover:bg-slate-50`}
        >
          <ChevronRight size={16} />
        </button>
        <button
          type="button"
          aria-label="Đến trang cuối"
          title="Đến trang cuối"
          disabled={currentPage === totalPages}
          onClick={() => onPageChange(totalPages)}
          className={`${buttonClass} border-slate-200 text-slate-600 hover:bg-slate-50`}
        >
          <ChevronsRight size={16} />
        </button>
      </div>
    </nav>
  );
};
