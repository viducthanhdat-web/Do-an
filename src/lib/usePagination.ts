import { useEffect, useState } from 'react';

export function usePagination<T>(items: readonly T[], pageSize = 6) {
  const [currentPage, setCurrentPage] = useState(1);
  const totalPages = Math.ceil(items.length / pageSize);
  const safePage = Math.min(currentPage, Math.max(totalPages, 1));

  useEffect(() => {
    if (currentPage !== safePage) setCurrentPage(safePage);
  }, [currentPage, safePage]);

  return {
    currentPage: safePage,
    totalPages,
    pageItems: items.slice((safePage - 1) * pageSize, safePage * pageSize),
    setCurrentPage,
  };
}
