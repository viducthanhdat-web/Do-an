import React, { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { Heart } from 'lucide-react';
import { db } from '../lib/firebase';
import { useAuth } from '../lib/FirebaseProvider';
import { FavoriteItemRef, useStudentFavorites } from '../lib/useStudentFavorites';
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  ItemDoc,
  normalizeItemDoc,
} from '../types/schema';
import { formatUserError, logFirestoreError, OperationType } from '../lib/utils';
import { Pagination } from './Pagination';
import { usePagination } from '../lib/usePagination';

interface SavedItemEntry {
  favorite: FavoriteItemRef;
  item: ItemDoc | null;
  error?: string;
}

export const SavedItems: React.FC<{ onSelectItem: (item: ItemDoc) => void }> = ({
  onSelectItem,
}) => {
  const { user, profile } = useAuth();
  const {
    favorites,
    loading: favoritesLoading,
    savingIds,
    errorMsg,
    removeFavorite,
  } = useStudentFavorites();
  const [entries, setEntries] = useState<SavedItemEntry[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (!user || profile?.role !== 'student' || favorites.length === 0) {
      setEntries([]);
      setItemsLoading(false);
      setLoadError('');
      return;
    }

    let cancelled = false;
    setItemsLoading(true);
    setLoadError('');

    Promise.all(
      favorites.map(async (favorite) => {
        try {
          const itemSnapshot = await getDoc(doc(db, 'items', favorite.item_id));
          return {
            favorite,
            item: itemSnapshot.exists()
              ? normalizeItemDoc(itemSnapshot.id, itemSnapshot.data())
              : null,
            error: '',
          };
        } catch (error) {
          logFirestoreError(error, OperationType.GET, `items/${favorite.item_id}`);
          return {
            favorite,
            item: null,
            error: formatUserError(
              error,
              'Không thể tải trạng thái một số vật phẩm yêu thích. Có thể bài đã bị ẩn hoặc quyền đọc bị từ chối.'
            ),
          };
        }
      })
    ).then((nextEntries) => {
      if (cancelled) return;
      setEntries(nextEntries);
      setLoadError(nextEntries.find((entry) => entry.error)?.error || '');
      setItemsLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [user, profile?.role, favorites]);

  const pagination = usePagination(entries);
  const isLoading = favoritesLoading || itemsLoading;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-black text-slate-900">Yêu thích</h2>
        <p className="mt-1 text-sm text-slate-500">
          Những vật phẩm bạn yêu thích. Thao tác này không giữ chỗ hay tạo giao dịch.
        </p>
      </div>

      {(errorMsg || loadError) && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
          {errorMsg || loadError}
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((key) => (
            <div key={key} className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white py-16 text-center">
          <Heart className="mx-auto mb-4 text-slate-300" size={36} />
          <h3 className="font-bold text-slate-900">Chưa có vật phẩm yêu thích</h3>
          <p className="mt-1 text-sm text-slate-500">
            Bấm biểu tượng trái tim trên vật phẩm để thêm vào danh sách yêu thích.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            {pagination.pageItems.map(({ favorite, item }) => {
              const isAvailable =
                item?.moderation_status === 'approved' && item.item_status === 'available';
              const statusLabel = !item
                ? 'Bài đã bị gỡ hoặc không còn công khai'
                : item.moderation_status !== 'approved'
                  ? 'Không còn được duyệt'
                  : item.item_status === 'held'
                    ? 'Đang được giữ chỗ'
                    : item.item_status === 'completed'
                      ? 'Đã trao đổi'
                      : item.item_status === 'hidden'
                        ? 'Đang ẩn'
                        : 'Còn trên sàn';

              return (
                <article
                  key={favorite.id}
                  className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
                >
                  <div className="relative flex h-40 items-center justify-center bg-slate-100">
                    {item?.primary_image ? (
                      <img
                        src={item.primary_image}
                        alt={item.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Heart className="text-slate-300" size={32} />
                    )}
                    <button
                      type="button"
                      disabled={savingIds.has(favorite.item_id)}
                      onClick={() => removeFavorite(favorite.item_id)}
                      aria-label={`Bỏ ${item?.title || favorite.item_title} khỏi yêu thích`}
                      title="Bỏ khỏi yêu thích"
                      className="absolute right-3 top-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-white text-rose-600 shadow hover:bg-rose-50 disabled:opacity-50"
                    >
                      <Heart size={18} fill="currentColor" />
                    </button>
                    {item && (
                      <span className="absolute bottom-3 left-3 rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-bold text-slate-700 shadow-sm">
                        {statusLabel}
                      </span>
                    )}
                  </div>

                  <div className="space-y-3 p-4">
                    <div className="min-h-12">
                      <h3 className="line-clamp-2 font-bold text-slate-900">
                        {item?.title || favorite.item_title}
                      </h3>
                      {item ? (
                        <p className="mt-1 text-xs text-slate-500">
                          {CATEGORY_LABELS[item.category_id] || item.category_id}
                          {' · '}
                          {CONDITION_LABELS[item.condition_level] || item.condition_level}
                        </p>
                      ) : (
                        <p className="mt-1 text-xs text-amber-700">{statusLabel}</p>
                      )}
                    </div>

                    {item && (
                      <div className="flex items-center justify-between border-t border-slate-100 pt-3">
                        <span className="font-extrabold text-slate-900">
                          {item.price === 0 ? 'Tặng miễn phí' : `${item.price.toLocaleString('vi-VN')}đ`}
                        </span>
                        <button
                          type="button"
                          disabled={!isAvailable}
                          onClick={() => onSelectItem(item)}
                          className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                        >
                          {isAvailable ? 'Xem vật phẩm' : 'Không khả dụng'}
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
          <Pagination
            totalItems={entries.length}
            currentPage={pagination.currentPage}
            onPageChange={pagination.setCurrentPage}
          />
        </>
      )}
    </div>
  );
};
