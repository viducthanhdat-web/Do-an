import React, { useEffect, useState } from 'react';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useAuth } from '../lib/FirebaseProvider';
import { cn, formatUserError, logFirestoreError, OperationType } from '../lib/utils';
import { useStudentFavorites } from '../lib/useStudentFavorites';
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  ConditionLevel,
  ItemDoc,
  normalizeItemDoc,
  toDateSafe,
} from '../types/schema';
import {
  Search,
  SlidersHorizontal,
  BookOpen,
  Cpu,
  Clock,
  User as UserIcon,
  ChevronRight,
  Info,
  Gift,
  Award,
  Heart,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { vi } from 'date-fns/locale';
import { motion } from 'motion/react';
import { Pagination } from './Pagination';
import { usePagination } from '../lib/usePagination';

export const Marketplace: React.FC<{ onSelectItem: (item: ItemDoc) => void }> = ({ onSelectItem }) => {
  const { profile } = useAuth();
  const {
    favoriteIds,
    savingIds,
    errorMsg: favoriteError,
    toggleFavorite,
  } = useStudentFavorites();
  const [items, setItems] = useState<ItemDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [priceFilter, setPriceFilter] = useState<'all' | 'gift' | 'sell'>('all');
  const [conditionFilter, setConditionFilter] = useState<'all' | ConditionLevel>('all');
  const [sortBy, setSortBy] = useState<'newest' | 'price-asc' | 'price-desc'>('newest');
  const [filtersOpen, setFiltersOpen] = useState(false);

  useEffect(() => {
    const q = query(
      collection(db, 'items'),
      where('moderation_status', '==', 'approved'),
      where('item_status', '==', 'available')
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const itemsList: ItemDoc[] = [];
        snapshot.forEach((d) => {
          itemsList.push(normalizeItemDoc(d.id, d.data()));
        });
        itemsList.sort((a, b) => toDateSafe(b.created_at).getTime() - toDateSafe(a.created_at).getTime());
        setItems(itemsList);
        setLoadError('');
        setLoading(false);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, 'items');
        setLoadError(formatUserError(error, 'Không thể tải danh sách vật phẩm trên sàn.'));
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, []);

  const filteredItems = items.filter((item) => {
    const keyword = searchTerm.toLowerCase().trim();
    const matchesSearch =
      !keyword ||
      item.title.toLowerCase().includes(keyword) ||
      (item.subject_id || '').toLowerCase().includes(keyword) ||
      (item.subject_name || '').toLowerCase().includes(keyword);

    const matchesCategory = categoryFilter === 'all' || item.category_id === categoryFilter;
    const matchesPrice =
      priceFilter === 'all' ||
      (priceFilter === 'gift' && (item.item_type === 'gift' || item.price === 0)) ||
      (priceFilter === 'sell' && (item.item_type === 'sell' || item.price > 0));
    const matchesCondition = conditionFilter === 'all' || item.condition_level === conditionFilter;

    return matchesSearch && matchesCategory && matchesPrice && matchesCondition;
  });
  const sortedItems = [...filteredItems].sort((a, b) => {
    if (sortBy === 'price-asc') return a.price - b.price;
    if (sortBy === 'price-desc') return b.price - a.price;
    return toDateSafe(b.created_at).getTime() - toDateSafe(a.created_at).getTime();
  });
  const { currentPage, pageItems, setCurrentPage } = usePagination(sortedItems);
  const activeFilterCount =
    Number(categoryFilter !== 'all') +
    Number(priceFilter !== 'all') +
    Number(conditionFilter !== 'all') +
    Number(sortBy !== 'newest');

  const categoryIds = Array.from(new Set(items.map((item) => item.category_id)))
    .sort((a, b) => a.localeCompare(b, 'vi'));
  const categories = [
    { id: 'all', label: 'Tất cả' },
    ...categoryIds.map((id) => ({ id, label: CATEGORY_LABELS[id] || id })),
  ];

  if (loading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div key={i} className="bg-white border border-slate-200 rounded-2xl h-80 animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {loadError && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-2xl text-red-700 text-sm font-semibold">
          {loadError}
        </div>
      )}
      {favoriteError && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-2xl text-red-700 text-sm font-semibold">
          {favoriteError}
        </div>
      )}
      <section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={17} />
            <input
              type="search"
              placeholder="Tìm tên vật phẩm hoặc mã môn..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-10 pr-3 text-sm outline-none transition focus:border-slate-400 focus:ring-2 focus:ring-slate-200"
            />
          </div>
          <button
            type="button"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
            className={cn(
              'inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-bold transition',
              filtersOpen || activeFilterCount > 0
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            )}
          >
            <SlidersHorizontal size={16} />
            Bộ lọc &amp; sắp xếp
            {activeFilterCount > 0 && (
              <span className="rounded-full bg-white px-1.5 py-0.5 text-[10px] font-black text-slate-900">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>

        {filtersOpen && (
          <div className="mt-3 grid grid-cols-1 gap-2 border-t border-slate-100 pt-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-[11px] font-bold text-slate-500">
              Danh mục
              <select
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-slate-200"
              >
                <option value="all">Tất cả danh mục</option>
                {categories.filter((category) => category.id !== 'all').map((category) => (
                  <option key={category.id} value={category.id}>{category.label}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-[11px] font-bold text-slate-500">
              Hình thức
              <select
                value={priceFilter}
                onChange={(e) => {
                  setPriceFilter(e.target.value as 'all' | 'gift' | 'sell');
                  setCurrentPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-slate-200"
              >
                <option value="all">Tất cả hình thức</option>
                <option value="gift">Tặng miễn phí</option>
                <option value="sell">Giá tượng trưng</option>
              </select>
            </label>
            <label className="space-y-1 text-[11px] font-bold text-slate-500">
              Tình trạng
              <select
                value={conditionFilter}
                onChange={(e) => {
                  setConditionFilter(e.target.value as ConditionLevel | 'all');
                  setCurrentPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-slate-200"
              >
                <option value="all">Mọi tình trạng</option>
                <option value="new_99">Mới 95–99%</option>
                <option value="used_good">Tốt (80–90%)</option>
                <option value="used_acceptable">Khá (60–75%)</option>
              </select>
            </label>
            <label className="space-y-1 text-[11px] font-bold text-slate-500">
              Sắp xếp
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as typeof sortBy);
                  setCurrentPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-slate-200"
              >
                <option value="newest">Mới nhất</option>
                <option value="price-asc">Giá thấp đến cao</option>
                <option value="price-desc">Giá cao đến thấp</option>
              </select>
            </label>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setCategoryFilter('all');
                  setPriceFilter('all');
                  setConditionFilter('all');
                  setSortBy('newest');
                  setCurrentPage(1);
                }}
                className="text-left text-xs font-bold text-slate-500 underline underline-offset-2 hover:text-slate-900 sm:col-span-2 lg:col-span-4"
              >
                Đặt lại
              </button>
            )}
          </div>
        )}
      </section>

      <p className="text-xs font-semibold text-slate-500">
        {sortedItems.length} vật phẩm phù hợp
      </p>

      {/* Items Grid */}
      {filteredItems.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-7">
          {pageItems.map((item) => (
            <motion.div
              key={item.id}
              layout
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              onClick={() => onSelectItem(item)}
              className="cursor-pointer group bg-white border border-slate-200 rounded-3xl overflow-hidden hover:border-slate-900 transition-all duration-300 shadow-sm hover:shadow-xl hover:shadow-slate-200/50 flex flex-col"
            >
              <div className="h-48 bg-slate-100 relative overflow-hidden">
                {item.primary_image ? (
                  <img
                    src={item.primary_image}
                    alt={item.title}
                    className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center text-slate-300 gap-2">
                    {item.category_id === 'giao-trinh' ? <BookOpen size={48} /> : <Cpu size={48} />}
                    <span className="text-[11px] font-bold uppercase tracking-widest">
                      {CATEGORY_LABELS[item.category_id] || 'Học liệu'}
                    </span>
                  </div>
                )}

                <div className="absolute top-4 left-4 flex items-center gap-1.5">
                  <span className="px-3 py-1 bg-white/95 backdrop-blur-md rounded-full text-[11px] font-extrabold text-slate-800 shadow-sm">
                    {item.subject_name || item.subject_id || CATEGORY_LABELS[item.category_id]}
                  </span>
                </div>

                {profile?.role === 'student' && profile.status === 'active' && (
                  <button
                    type="button"
                    disabled={savingIds.has(item.id)}
                    onClick={(event) => {
                      event.stopPropagation();
                      void toggleFavorite(item);
                    }}
                    aria-label={favoriteIds.has(item.id) ? 'Bỏ khỏi yêu thích' : 'Thêm vào yêu thích'}
                    title={favoriteIds.has(item.id) ? 'Bỏ khỏi yêu thích' : 'Yêu thích'}
                    className="absolute right-4 top-4 inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-rose-600 shadow-sm transition hover:bg-rose-50 disabled:opacity-50"
                  >
                    <Heart size={17} fill={favoriteIds.has(item.id) ? 'currentColor' : 'none'} />
                  </button>
                )}

                <div className="absolute bottom-4 right-4">
                  <div
                    className={cn(
                      'px-3.5 py-1 rounded-full text-xs font-black shadow-lg',
                      item.price === 0 ? 'bg-emerald-600 text-white' : 'bg-slate-900 text-white'
                    )}
                  >
                    {item.price === 0 ? 'Tặng 0đ' : `${item.price.toLocaleString('vi-VN')}đ`}
                  </div>
                </div>
              </div>

              <div className="p-6 flex-1 flex flex-col">
                <h3 className="text-lg font-bold text-slate-900 line-clamp-1 mb-2">{item.title}</h3>

                <p className="text-sm text-slate-500 line-clamp-2 mb-4 font-medium min-h-[2.5rem]">
                  {item.description || 'Không có ghi chú thêm.'}
                </p>

                <div className="grid grid-cols-2 gap-3 mb-5">
                  <div className="flex items-center gap-2 text-slate-600">
                    <div className="p-1.5 bg-slate-50 rounded-lg">
                      <Info size={14} />
                    </div>
                    <span className="text-xs font-semibold truncate">
                      {CONDITION_LABELS[item.condition_level] || item.condition_level}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-500">
                    <div className="p-1.5 bg-slate-50 rounded-lg">
                      <Clock size={14} />
                    </div>
                    <span className="text-xs font-semibold truncate">
                      {formatDistanceToNow(toDateSafe(item.created_at), { addSuffix: true, locale: vi })}
                    </span>
                  </div>
                </div>

                <div className="mt-auto pt-4 border-t border-slate-100 flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center shrink-0">
                      <UserIcon size={14} className="text-slate-500" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-800 truncate">{item.seller_summary.full_name}</p>
                      <p className="text-[10px] font-bold text-emerald-600 flex items-center gap-0.5">
                        <Award size={10} /> Uy tín: {item.seller_summary.trust_score}
                      </p>
                    </div>
                  </div>

                  <span className="flex items-center gap-1 text-slate-900 font-bold text-sm group-hover:translate-x-1 transition-transform shrink-0">
                    Giữ chỗ
                    <ChevronRight size={16} />
                  </span>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      ) : (
        <div className="text-center py-20 bg-white border border-slate-200 border-dashed rounded-3xl">
          <div className="bg-slate-50 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
            <Search className="text-slate-300" size={32} />
          </div>
          <h3 className="text-xl font-bold text-slate-900 mb-2">Chưa có vật phẩm phù hợp</h3>
          <p className="text-slate-500 font-medium text-sm">
            Hãy thử bỏ bộ lọc hoặc đăng chia sẻ cuốn giáo trình đầu tiên cho môn học này!
          </p>
        </div>
      )}
      <Pagination
        totalItems={filteredItems.length}
        currentPage={currentPage}
        onPageChange={setCurrentPage}
      />
    </div>
  );
};
