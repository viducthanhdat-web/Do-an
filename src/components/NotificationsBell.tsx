import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { Bell, CheckCheck } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { vi } from 'date-fns/locale';
import { db } from '../lib/firebase';
import { cn, formatUserError, logFirestoreError, OperationType } from '../lib/utils';
import { NotificationDoc, toDateSafe, UserProfile } from '../types/schema';

interface NotificationsBellProps {
  userId: string;
  profile: UserProfile;
  setActiveTab: (tab: string) => void;
}

export const NotificationsBell: React.FC<NotificationsBellProps> = ({
  userId,
  profile,
  setActiveTab,
}) => {
  const [notifications, setNotifications] = useState<NotificationDoc[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const isStaff = profile.role === 'admin' || profile.role === 'manager';
  const notificationCollection = useMemo(
    () =>
      isStaff
        ? collection(db, 'staff_notifications')
        : collection(db, 'users', userId, 'notifications'),
    [isStaff, userId]
  );
  const unreadCount = notifications.filter((notification) => !notification.is_read).length;

  useEffect(() => {
    if (!open) return;

    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  useEffect(() => {
    const notificationsQuery = query(
      notificationCollection,
      orderBy('created_at', 'desc'),
      limit(30)
    );
    return onSnapshot(
      notificationsQuery,
      (snapshot) => {
        setNotifications(
          snapshot.docs.map((notificationDoc) => ({
            id: notificationDoc.id,
            ...(notificationDoc.data() as Omit<NotificationDoc, 'id'>),
          }))
        );
        setError('');
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, isStaff ? 'staff_notifications' : `users/${userId}/notifications`);
        setError(formatUserError(err, 'Không thể tải thông báo.'));
      }
    );
  }, [notificationCollection, isStaff, userId]);

  const getTargetTab = (notification: NotificationDoc): string => {
    if (notification.type === 'new_report') return 'admin';
    if (notification.type === 'support_reply') return 'messages';
    if (
      notification.type === 'hold_created' ||
      notification.type === 'meetup_confirmed' ||
      notification.type === 'meetup_rescheduled' ||
      notification.type === 'transaction_message'
    ) {
      return 'my-holds';
    }
    return 'my-items';
  };

  const markRead = async (notification: NotificationDoc) => {
    try {
      if (!notification.is_read) {
        await updateDoc(doc(notificationCollection, notification.id), {
          is_read: true,
          read_at: serverTimestamp(),
        });
      }
      setOpen(false);
      setActiveTab(getTargetTab(notification));
    } catch (err) {
      logFirestoreError(err, OperationType.UPDATE, `notifications/${notification.id}`);
      setError(formatUserError(err, 'Không thể đánh dấu thông báo đã đọc.'));
    }
  };

  const markAllRead = async () => {
    const unread = notifications.filter((notification) => !notification.is_read);
    if (unread.length === 0) return;
    try {
      const batch = writeBatch(db);
      unread.forEach((notification) => {
        batch.update(doc(notificationCollection, notification.id), {
          is_read: true,
          read_at: serverTimestamp(),
        });
      });
      await batch.commit();
    } catch (err) {
      logFirestoreError(err, OperationType.UPDATE, 'notifications');
      setError(formatUserError(err, 'Không thể đánh dấu tất cả thông báo đã đọc.'));
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-label={`Thông báo${unreadCount ? `, ${unreadCount} chưa đọc` : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="relative inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50"
      >
        <Bell size={18} />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-black leading-none text-white">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <section
          aria-label="Danh sách thông báo"
          className="absolute right-0 top-12 z-[70] w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl"
        >
          <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
            <div>
              <h2 className="text-sm font-black text-slate-900">Thông báo</h2>
              <p className="text-[11px] text-slate-500">{unreadCount} chưa đọc</p>
            </div>
            <button
              type="button"
              onClick={() => void markAllRead()}
              disabled={unreadCount === 0}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 hover:text-slate-900 disabled:opacity-40"
            >
              <CheckCheck size={14} /> Đọc mục hiển thị
            </button>
          </header>
          {error && <p className="border-b border-red-100 bg-red-50 px-4 py-2 text-xs text-red-700">{error}</p>}
          <div className="max-h-[min(65vh,28rem)] overflow-y-auto">
            {notifications.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-slate-500">Chưa có thông báo mới.</p>
            ) : (
              notifications.map((notification) => (
                <button
                  type="button"
                  key={notification.id}
                  onClick={() => void markRead(notification)}
                  className={cn(
                    'block w-full border-b border-slate-100 px-4 py-3 text-left transition hover:bg-slate-50',
                    !notification.is_read && 'bg-blue-50/60'
                  )}
                >
                  <span className="flex items-start gap-2">
                    {!notification.is_read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-blue-600" />}
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-bold text-slate-900">{notification.title}</span>
                      <span className="mt-1 line-clamp-2 block text-xs leading-relaxed text-slate-600">
                        {notification.message}
                      </span>
                      <span className="mt-1.5 block text-[10px] font-medium text-slate-400">
                        {formatDistanceToNow(toDateSafe(notification.created_at), { addSuffix: true, locale: vi })}
                      </span>
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
};
