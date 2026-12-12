import { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from './firebase';
import { useAuth } from './FirebaseProvider';
import { ItemDoc, toDateSafe } from '../types/schema';
import { formatUserError, logFirestoreError, OperationType } from './utils';

export interface FavoriteItemRef {
  id: string;
  item_id: string;
  item_title: string;
  created_at: unknown;
}

export function useStudentFavorites() {
  const { user, profile } = useAuth();
  const [favorites, setFavorites] = useState<FavoriteItemRef[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [errorMsg, setErrorMsg] = useState('');
  const favoriteIds = useMemo(() => new Set(favorites.map((favorite) => favorite.id)), [favorites]);
  const isStudent = profile?.role === 'student' && profile.status === 'active';

  useEffect(() => {
    if (!user || !isStudent) {
      setFavorites([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const unsubscribe = onSnapshot(
      collection(db, 'users', user.uid, 'favorites'),
      (snapshot) => {
        setFavorites(
          snapshot.docs
            .map((favoriteDoc) => {
              const data = favoriteDoc.data();
              return {
                id: favoriteDoc.id,
                item_id: favoriteDoc.id,
                item_title:
                  typeof data.item_title === 'string' ? data.item_title : 'Vật phẩm yêu thích',
                created_at: data.created_at,
              };
            })
            .sort((a, b) => {
              return toDateSafe(b.created_at).getTime() - toDateSafe(a.created_at).getTime();
            })
        );
        setErrorMsg('');
        setLoading(false);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, `users/${user.uid}/favorites`);
        setErrorMsg(formatUserError(error, 'Không thể tải danh sách yêu thích.'));
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [user, isStudent]);

  const toggleFavorite = async (item: ItemDoc) => {
    if (!user || !isStudent || savingIds.has(item.id)) return;

    setErrorMsg('');
    setSavingIds((current) => new Set(current).add(item.id));
    try {
      const favoriteRef = doc(db, 'users', user.uid, 'favorites', item.id);
      await runTransaction(db, async (transaction) => {
        const favoriteSnapshot = await transaction.get(favoriteRef);
        if (favoriteSnapshot.exists()) {
          transaction.delete(favoriteRef);
        } else {
          transaction.set(favoriteRef, {
            item_id: item.id,
            item_title: item.title,
            created_at: serverTimestamp(),
          });
        }
      });
    } catch (error) {
      logFirestoreError(error, OperationType.WRITE, `users/${user.uid}/favorites/${item.id}`);
      setErrorMsg(formatUserError(error, 'Không thể cập nhật danh sách yêu thích.'));
    } finally {
      setSavingIds((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  };

  const removeFavorite = async (itemId: string) => {
    if (!user || !isStudent || savingIds.has(itemId)) return;

    setErrorMsg('');
    setSavingIds((current) => new Set(current).add(itemId));
    try {
      await deleteDoc(doc(db, 'users', user.uid, 'favorites', itemId));
    } catch (error) {
      logFirestoreError(error, OperationType.WRITE, `users/${user.uid}/favorites/${itemId}`);
      setErrorMsg(formatUserError(error, 'Không thể cập nhật danh sách yêu thích.'));
    } finally {
      setSavingIds((current) => {
        const next = new Set(current);
        next.delete(itemId);
        return next;
      });
    }
  };

  return {
    favorites,
    favoriteIds,
    loading,
    savingIds,
    errorMsg,
    toggleFavorite,
    removeFavorite,
    isStudent,
  };
}
