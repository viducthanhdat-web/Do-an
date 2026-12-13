import React from 'react';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useAuth } from '../lib/FirebaseProvider';
import {
  Library,
  PlusCircle,
  History,
  LogOut,
  LayoutDashboard,
  ShieldCheck,
  Menu,
  Award,
  MessageCircle,
  Heart,
  CheckCircle2
} from 'lucide-react';
import { cn, logFirestoreError, OperationType } from '../lib/utils';
import { motion, AnimatePresence } from 'motion/react';
import { hasActiveManagerAccess, hasSupportChatAccess, ROLE_SHORT_LABELS } from '../types/schema';
import { LoginModal } from './LoginModal';
import { ProfileModal } from './ProfileModal';
import { NotificationsBell } from './NotificationsBell';

interface SidebarItemProps {
  icon: React.ElementType;
  label: string;
  active?: boolean;
  badge?: number;
  onClick: () => void;
}

const SidebarItem = ({ icon: Icon, label, active, badge, onClick }: SidebarItemProps) => (
  <button
    onClick={onClick}
    className={cn(
      'flex items-center gap-3 w-full px-4 py-3 rounded-lg transition-all duration-200',
      active
        ? 'bg-slate-900 text-white shadow-md'
        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    )}
  >
    <Icon size={20} />
    <span className="font-medium flex-1 text-left">{label}</span>
    {typeof badge === 'number' && badge > 0 && (
      <span
        className={cn(
          'px-2 py-0.5 rounded-full text-[11px] font-bold leading-none',
          active ? 'bg-amber-400 text-slate-950' : 'bg-amber-500 text-white'
        )}
        aria-label={`${badge} tin nhắn chưa đọc`}
      >
        {badge > 9 ? '9+' : badge}
      </span>
    )}
  </button>
);

export const Layout: React.FC<{
  children: React.ReactNode;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  loginOpen: boolean;
  onLoginOpenChange: (open: boolean) => void;
}> = ({ children, activeTab, setActiveTab, loginOpen, onLoginOpenChange }) => {
  const { user, profile, logout } = useAuth();
  const [isSidebarOpen, setIsSidebarOpen] = React.useState(false);
  const isLoginModalOpen = loginOpen;
  const setIsLoginModalOpen = onLoginOpenChange;
  const [isProfileModalOpen, setIsProfileModalOpen] = React.useState(false);
  const [logoutMessage, setLogoutMessage] = React.useState('');
  const [supportBadgeCount, setSupportBadgeCount] = React.useState(0);
  const [requesterHoldUnreadCount, setRequesterHoldUnreadCount] = React.useState(0);
  const [sellerHoldUnreadCount, setSellerHoldUnreadCount] = React.useState(0);
  const [avatarSrcOverride, setAvatarSrcOverride] = React.useState<string | null>(null);
  const canManageSupport = hasSupportChatAccess(profile);
  const avatarUrl = profile?.avatar_url || user?.photoURL || '';
  const visibleAvatarUrl = avatarSrcOverride ?? avatarUrl;

  React.useEffect(() => {
    setAvatarSrcOverride(null);
  }, [profile?.uid, avatarUrl, user?.photoURL]);

  React.useEffect(() => {
    if (!user || !profile) {
      setSupportBadgeCount(0);
      return;
    }

    if (canManageSupport) {
      const unsub = onSnapshot(
        collection(db, 'support_chats'),
        (snap) =>
          setSupportBadgeCount(
            snap.docs.reduce((total, chat) => {
              const unread = chat.data().unread_by_staff;
              return total + (typeof unread === 'number' ? unread : 0);
            }, 0)
          ),
        (err) => logFirestoreError(err, OperationType.LIST, 'support_chats')
      );
      return () => unsub();
    }

    const unsub = onSnapshot(
      doc(db, 'support_chats', user.uid),
      (snap) => {
        const data = snap.data();
        setSupportBadgeCount(typeof data?.unread_by_student === 'number' ? data.unread_by_student : 0);
      },
      (err) => logFirestoreError(err, OperationType.GET, `support_chats/${user.uid}`)
    );
    return () => unsub();
  }, [user, profile, canManageSupport]);

  React.useEffect(() => {
    if (!user || profile?.role !== 'student') {
      setRequesterHoldUnreadCount(0);
      setSellerHoldUnreadCount(0);
      return;
    }

    const unsubscribeRequester = onSnapshot(
      query(collection(db, 'holds'), where('requester_id', '==', user.uid)),
      (snapshot) =>
        setRequesterHoldUnreadCount(
          snapshot.docs.reduce((total, hold) => {
            const data = hold.data();
            const unread = data.unread_by_requester;
            const legacyUnread =
              typeof data.last_chat_message_id === 'string' &&
              typeof data.last_chat_message_sender_uid === 'string' &&
              data.last_chat_message_sender_uid !== user.uid
                ? 1
                : 0;
            return total + (typeof unread === 'number' ? unread : legacyUnread);
          }, 0)
        ),
      (err) => logFirestoreError(err, OperationType.LIST, 'holds')
    );
    const unsubscribeSeller = onSnapshot(
      query(collection(db, 'holds'), where('seller_id', '==', user.uid)),
      (snapshot) =>
        setSellerHoldUnreadCount(
          snapshot.docs.reduce((total, hold) => {
            const data = hold.data();
            const unread = data.unread_by_seller;
            const legacyUnread =
              typeof data.last_chat_message_id === 'string' &&
              typeof data.last_chat_message_sender_uid === 'string' &&
              data.last_chat_message_sender_uid !== user.uid
                ? 1
                : 0;
            return total + (typeof unread === 'number' ? unread : legacyUnread);
          }, 0)
        ),
      (err) => logFirestoreError(err, OperationType.LIST, 'holds')
    );

    return () => {
      unsubscribeRequester();
      unsubscribeSeller();
    };
  }, [user, profile?.role]);

  React.useEffect(() => {
    if (!logoutMessage) return;

    const timer = setTimeout(() => {
      setLogoutMessage('');
    }, 3000);

    return () => clearTimeout(timer);
  }, [logoutMessage]);
  const [loginSuccess, setLoginSuccess] = React.useState(false);

  React.useEffect(() => {
    if (!loginSuccess) return;

    const timer = setTimeout(() => {
      setLoginSuccess(false);
    }, 2500);

    return () => clearTimeout(timer);
  }, [loginSuccess]);

  const navigation = [
    { id: 'marketplace', label: 'Sàn trao đổi', icon: Library },
    ...(user ? [{ id: 'messages', label: 'Tin nhắn', icon: MessageCircle }] : []),
    ...(profile?.role === 'student'
      ? [
          { id: 'saved-items', label: 'Yêu thích', icon: Heart },
          { id: 'my-items', label: 'Đồ của tôi', icon: LayoutDashboard },
          { id: 'my-holds', label: 'Lịch hẹn & Giao dịch', icon: History },
        ]
      : []),
  ];

  if (profile?.role === 'admin' && profile?.status === 'active') {
    navigation.push({ id: 'admin', label: 'Quản trị hệ thống (Admin)', icon: ShieldCheck });
  } else if (hasActiveManagerAccess(profile)) {
    navigation.push({ id: 'admin', label: 'Kiểm duyệt & Danh mục (Manager)', icon: ShieldCheck });
  }

  const trustScore = profile?.current_trust_score ?? 100;

  return (
    <div className="flex h-screen bg-slate-50 overflow-hidden font-sans">
      <AnimatePresence>
        {logoutMessage && (
          <motion.div
            initial={{ opacity: 0, y: -20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.95 }}
            transition={{ duration: 0.25 }}
            className="fixed top-5 right-5 z-[100] flex items-center gap-3 rounded-xl border border-emerald-200 bg-white px-5 py-4 shadow-lg"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-100">
              <ShieldCheck size={20} className="text-emerald-600" />
            </div>

            <div>
              <p className="text-sm font-bold text-slate-900">
                Đăng xuất thành công
              </p>
              <p className="text-xs text-slate-500">
                Bạn đã đăng xuất khỏi UniExchange.
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {isSidebarOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setIsSidebarOpen(false)}
            className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          />
        )}
      </AnimatePresence>

      <motion.aside
        className={cn(
          'fixed inset-y-0 left-0 w-72 bg-white border-r border-slate-200 z-50 flex flex-col lg:relative lg:translate-x-0 transition-transform duration-300',
          !isSidebarOpen && '-translate-x-full'
        )}
      >
        <div className="p-6">
          <div className="flex items-center gap-3 mb-8">
            <div className="bg-slate-900 p-2 rounded-xl">
              <Library className="text-white" size={24} />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 leading-tight">UniExchange</h1>
              <p className="text-xs text-slate-500 font-medium">Thư viện & Sàn trao đổi mở</p>
            </div>
          </div>

          <nav className="space-y-2">
            {navigation.map((item) => (
              <SidebarItem
                key={item.id}
                icon={item.icon}
                label={item.label}
                active={activeTab === item.id}
                badge={
                  item.id === 'messages'
                    ? supportBadgeCount + requesterHoldUnreadCount + sellerHoldUnreadCount
                    : undefined
                }
                onClick={() => {
                  setActiveTab(item.id);
                  setIsSidebarOpen(false);
                }}
              />
            ))}
          </nav>
        </div>

        <div className="mt-auto p-6 border-t border-slate-100">
          {user ? (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => setIsProfileModalOpen(true)}
                className="flex items-center gap-3 p-2.5 w-full text-left rounded-xl hover:bg-slate-50 border border-transparent hover:border-slate-200 transition-all"
              >
                {visibleAvatarUrl ? (
                  <img
                    src={visibleAvatarUrl}
                    className="w-10 h-10 shrink-0 rounded-full border border-slate-200 object-cover"
                    alt="Avatar"
                    onError={() => {
                      if (user?.photoURL && visibleAvatarUrl !== user.photoURL) {
                        setAvatarSrcOverride(user.photoURL);
                      } else {
                        setAvatarSrcOverride('');
                      }
                    }}
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-slate-900 text-white flex items-center justify-center font-bold">
                    {profile?.full_name?.trim().charAt(0).toUpperCase() || 'S'}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="text-sm font-bold text-slate-900 truncate">{profile?.full_name || 'Sinh viên'}</p>
                    {profile && (
                      <span
                        className={cn(
                          'px-1.5 py-0.5 rounded text-[9px] font-black uppercase shrink-0',
                          profile.role === 'admin'
                            ? 'bg-rose-100 text-rose-700'
                            : profile.role === 'manager'
                            ? 'bg-indigo-100 text-indigo-700'
                            : 'bg-slate-100 text-slate-600'
                        )}
                      >
                        {ROLE_SHORT_LABELS[profile.role]}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className="text-[11px] font-bold text-slate-400 uppercase">{profile?.student_id_code}</span>
                    <span className="text-slate-300">·</span>
                    <span
                      className={cn(
                        'text-xs font-extrabold flex items-center gap-0.5',
                        trustScore >= 80
                          ? 'text-emerald-600'
                          : trustScore >= 50
                          ? 'text-amber-600'
                          : 'text-red-600'
                      )}
                    >
                      <Award size={12} /> {trustScore}đ
                    </span>
                  </div>
                </div>
              </button>
              <button
                onClick={async () => {
                  try {
                    await logout();
                    setLogoutMessage('Đã đăng xuất thành công!');
                    setTimeout(() => setLogoutMessage(''), 3000);
                  } catch (error) {
                    console.error('Lỗi đăng xuất:', error);
                  }
                }}
                className="flex items-center gap-3 w-full px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 rounded-lg transition-colors"
              >
                <LogOut size={18} />
                Đăng xuất
              </button>
            </div>
          ) : (
            <button
              onClick={() => setIsLoginModalOpen(true)}
              className="w-full bg-slate-900 text-white py-3 rounded-xl font-semibold hover:bg-slate-800 transition-all shadow-lg shadow-slate-200"
            >
              Đăng nhập
            </button>
          )}
        </div>
      </motion.aside>

      <LoginModal
        isOpen={isLoginModalOpen}
        onClose={() => setIsLoginModalOpen(false)}
        onLoginSuccess={() => setLoginSuccess(true)}
      />
      <AnimatePresence>
        {loginSuccess && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.85, y: 25 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 15 }}
              transition={{ duration: 0.3, ease: 'easeOut' }}
              role="dialog"
              aria-modal="true"
              aria-labelledby="login-success-title"
              className="w-full max-w-md rounded-3xl bg-white p-8 sm:p-10 text-center shadow-2xl"
            >
              <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-emerald-100">
                <CheckCircle2
                  size={46}
                  className="text-emerald-600"
                  strokeWidth={2.5}
                />
              </div>

              <h2
                id="login-success-title"
                className="text-2xl sm:text-3xl font-black text-slate-900"
              >
                Đăng nhập thành công!
              </h2>

              <p className="mt-3 text-base leading-relaxed text-slate-500">
                Chào mừng bạn quay trở lại với UniExchange.
              </p>

              <button
                type="button"
                onClick={() => setLoginSuccess(false)}
                className="mt-7 w-full rounded-xl bg-slate-900 px-6 py-3.5 font-bold text-white shadow-lg transition-all hover:bg-slate-800 active:scale-[0.98]"
              >
                Tiếp tục
              </button>

              <p className="mt-4 text-xs text-slate-400">
                Thông báo sẽ tự động đóng sau ít giây
              </p>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <ProfileModal isOpen={isProfileModalOpen} onClose={() => setIsProfileModalOpen(false)} />

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <header className="h-16 bg-white border-b border-slate-200 flex items-center justify-between px-3 sm:px-6 shrink-0">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <button
              onClick={() => setIsSidebarOpen(true)}
              className="p-2 -ml-2 text-slate-600 lg:hidden hover:bg-slate-100 rounded-lg"
            >
              <Menu size={20} />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-slate-500 sm:text-sm">
              <span className="hidden sm:inline">UniExchange</span>
              <span className="hidden text-slate-300 sm:inline">/</span>
              <span className="truncate text-slate-900 font-semibold sm:max-w-none">
                {activeTab === 'post'
                  ? 'Đăng tin vật phẩm'
                  : navigation.find((n) => n.id === activeTab)?.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {user && profile?.status === 'active' && (
              <NotificationsBell userId={user.uid} profile={profile} setActiveTab={setActiveTab} />
            )}
            {user && profile?.role === 'student' && activeTab !== 'post' && (
              <button
                onClick={() => setActiveTab('post')}
                className="flex shrink-0 items-center gap-2 bg-slate-900 text-white px-3 sm:px-4 py-2 rounded-lg text-sm font-semibold hover:bg-slate-800 transition-all shadow-md shadow-slate-100"
              >
                <PlusCircle size={18} />
                <span className="hidden sm:inline">Đăng tin mới</span>
              </button>
            )}
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-6 lg:p-8">
          <div className="max-w-7xl mx-auto">{children}</div>
        </div>
      </main>
    </div>
  );
};
