import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useAuth } from '../lib/FirebaseProvider';
import {
  DEFAULT_STUDENT_QUICK_REPLIES,
} from '../lib/chatbotService';
import {
  ensureStudentSupportChat,
  markSupportChatReadByStaff,
  markSupportChatReadByStudent,
  sendStaffReplyToSupport,
  sendStudentMessageToSupport,
  updateSupportChatStatusByStaff,
} from '../lib/supportChatService';
import {
  hasSupportChatAccess,
  normalizeSupportChatDoc,
  normalizeSupportMessageDoc,
  ROLE_SHORT_LABELS,
  SupportChatDoc,
  SupportEscalationReason,
  SupportMessageDoc,
  toDateSafe,
  HoldDoc,
  normalizeHoldDoc,
} from '../types/schema';
import { cn, formatUserError, logFirestoreError, OperationType } from '../lib/utils';
import {
  AlertTriangle,
  Bot,
  CheckCircle,
  CheckCircle2,
  Clock,
  Headset,
  Lock,
  MessageCircle,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  User as UserIcon,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { HoldChatPanel } from './HoldChatPanel';

type StaffFilterTab = 'needs_human' | 'resolved' | 'all';

interface HoldChatPreview {
  sender_uid: string;
  text: string;
  created_at: unknown;
}

const STAFF_QUICK_REPLIES = [
  'Chào bạn, Admin đã kiểm tra và xử lý xong yêu cầu của bạn rồi nhé!',
  'Bạn vui lòng gửi thêm tên vật phẩm hoặc ảnh chụp màn hình để Admin kiểm tra chi tiết nhé.',
  'Trường hợp của bạn đã được ghi nhận và giải quyết xong. Cảm ơn bạn đã dùng UniExchange!',
];

function getEscalationLabel(reason?: SupportEscalationReason | null): string {
  if (reason === 'restricted_scope') return 'Ngoài phạm vi quyền Sinh viên';
  if (reason === 'human_requested') return 'Sinh viên yêu cầu gặp Admin/Manager';
  return 'Câu hỏi lạ (ngoài mẫu Bot)';
}

function formatMsgTime(msg: SupportMessageDoc): string {
  const d = msg.created_at ? toDateSafe(msg.created_at) : new Date(msg.client_ts || Date.now());
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

function formatChatTime(chat: SupportChatDoc): string {
  if (!chat.updated_at) return 'Vừa xong';
  const d = toDateSafe(chat.updated_at);
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

export const Messages: React.FC<{
  onLoginRequest?: () => void;
  embeddedInDashboard?: boolean;
  selectedHoldChatId?: string | null;
  onHoldChatSelect?: (holdId: string | null) => void;
}> = ({
  onLoginRequest,
  embeddedInDashboard = false,
  selectedHoldChatId,
  onHoldChatSelect,
}) => {
  const { user, profile } = useAuth();
  const canManageSupport = hasSupportChatAccess(profile);
  const isUnprivilegedManager =
    profile?.role === 'manager' && profile?.status === 'active' && !canManageSupport;

  // Admin (hoặc Manager được Admin cấp quyền) có thể xem Hộp thư hỗ trợ hoặc chat thử góc nhìn SV
  const [viewMode, setViewMode] = useState<'staff' | 'student'>(
    canManageSupport ? 'staff' : 'student'
  );
  useEffect(() => {
    setViewMode(canManageSupport ? 'staff' : 'student');
  }, [canManageSupport]);

  const effectiveMode: 'staff' | 'student' = canManageSupport
    ? embeddedInDashboard
      ? 'staff'
      : viewMode
    : 'student';

  // --- State cho Chế độ Sinh viên ---
  const [studentChat, setStudentChat] = useState<SupportChatDoc | null>(null);
  const [studentMessages, setStudentMessages] = useState<SupportMessageDoc[]>([]);
  const [studentLoading, setStudentLoading] = useState(true);
  const [requesterHoldChats, setRequesterHoldChats] = useState<HoldDoc[]>([]);
  const [sellerHoldChats, setSellerHoldChats] = useState<HoldDoc[]>([]);
  const [legacyHoldPreviews, setLegacyHoldPreviews] = useState<Record<string, HoldChatPreview>>({});
  const [holdChatsLoading, setHoldChatsLoading] = useState(false);
  const [localSelectedHoldChatId, setLocalSelectedHoldChatId] = useState<string | null>(null);
  const activeHoldChatId =
    selectedHoldChatId === undefined ? localSelectedHoldChatId : selectedHoldChatId;
  const selectHoldChat = (holdId: string | null) => {
    setLocalSelectedHoldChatId(holdId);
    onHoldChatSelect?.(holdId);
  };

  // --- State cho Chế độ Admin / Manager ---
  const [staffChats, setStaffChats] = useState<SupportChatDoc[]>([]);
  const [staffLoading, setStaffLoading] = useState(true);
  const [staffFilter, setStaffFilter] = useState<StaffFilterTab>('needs_human');
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [selectedChatMessages, setSelectedChatMessages] = useState<SupportMessageDoc[]>([]);
  const [searchTerm, setSearchTerm] = useState('');

  // --- State chung ---
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // 1. Khởi tạo & lắng nghe phòng chat riêng của Sinh viên (chatId === user.uid)
  useEffect(() => {
    if (!user || !profile || effectiveMode !== 'student') return;

    let cancelled = false;
    setStudentLoading(true);
    setErrorMsg('');

    ensureStudentSupportChat(profile).catch((err) => {
      if (!cancelled) {
        logFirestoreError(err, OperationType.WRITE, `support_chats/${user.uid}`);
        setErrorMsg(
          formatUserError(
            err,
            'Không thể khởi tạo phòng chat hỗ trợ. Hãy kiểm tra Firestore Rules đã được cập nhật chưa.'
          )
        );
        setStudentLoading(false);
      }
    });

    const unsubChat = onSnapshot(
      doc(db, 'support_chats', user.uid),
      (snap) => {
        if (snap.exists()) {
          const normalized = normalizeSupportChatDoc(snap.id, snap.data());
          setStudentChat(normalized);
          if (normalized.unread_by_student > 0) {
            markSupportChatReadByStudent(user.uid).catch(() => {});
          }
        }
        setStudentLoading(false);
      },
      (err) => {
        logFirestoreError(err, OperationType.GET, `support_chats/${user.uid}`);
        setErrorMsg(formatUserError(err, 'Không thể tải trạng thái phòng chat hỗ trợ.'));
        setStudentLoading(false);
      }
    );

    const unsubMsgs = onSnapshot(
      collection(db, 'support_chats', user.uid, 'messages'),
      (snap) => {
        const list = snap.docs
          .map((d) => normalizeSupportMessageDoc(d.id, d.data()))
          .sort((a, b) => {
            const diff = a.client_ts - b.client_ts;
            if (diff !== 0) return diff;
            return toDateSafe(a.created_at).getTime() - toDateSafe(b.created_at).getTime();
          });
        setStudentMessages(list);
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, `support_chats/${user.uid}/messages`);
        setErrorMsg(formatUserError(err, 'Không thể tải lịch sử tin nhắn hỗ trợ.'));
      }
    );

    return () => {
      cancelled = true;
      unsubChat();
      unsubMsgs();
    };
  }, [user, profile, effectiveMode]);

  useEffect(() => {
    if (!user || profile?.role !== 'student' || effectiveMode !== 'student') {
      setRequesterHoldChats([]);
      setSellerHoldChats([]);
      setHoldChatsLoading(false);
      return;
    }

    setHoldChatsLoading(true);
    let requesterLoaded = false;
    let sellerLoaded = false;
    const markLoaded = (side: 'requester' | 'seller') => {
      if (side === 'requester') requesterLoaded = true;
      else sellerLoaded = true;
      if (requesterLoaded && sellerLoaded) setHoldChatsLoading(false);
    };

    const unsubscribeRequester = onSnapshot(
      query(collection(db, 'holds'), where('requester_id', '==', user.uid)),
      (snapshot) => {
        setRequesterHoldChats(
          snapshot.docs.map((holdDoc) => normalizeHoldDoc(holdDoc.id, holdDoc.data()))
        );
        markLoaded('requester');
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, 'holds');
        setErrorMsg(formatUserError(err, 'Không thể tải tin nhắn giao dịch.'));
        markLoaded('requester');
      }
    );
    const unsubscribeSeller = onSnapshot(
      query(collection(db, 'holds'), where('seller_id', '==', user.uid)),
      (snapshot) => {
        setSellerHoldChats(
          snapshot.docs.map((holdDoc) => normalizeHoldDoc(holdDoc.id, holdDoc.data()))
        );
        markLoaded('seller');
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, 'holds');
        setErrorMsg(formatUserError(err, 'Không thể tải tin nhắn giao dịch.'));
        markLoaded('seller');
      }
    );

    return () => {
      unsubscribeRequester();
      unsubscribeSeller();
    };
  }, [user, profile?.role, effectiveMode]);

  const studentHolds = useMemo(() => {
    const byId = new Map<string, HoldDoc>();
    [...requesterHoldChats, ...sellerHoldChats].forEach((hold) => byId.set(hold.id, hold));
    return Array.from(byId.values());
  }, [requesterHoldChats, sellerHoldChats]);

  const checkedLegacyHoldIds = useRef(new Set<string>());
  useEffect(() => {
    if (!user || profile?.role !== 'student' || effectiveMode !== 'student') return;

    const holdsToCheck = studentHolds.filter((hold) => {
      const key = `${user.uid}:${hold.id}`;
      if (
        hold.hold_status !== 'active' ||
        hold.last_chat_message_id ||
        checkedLegacyHoldIds.current.has(key)
      ) {
        return false;
      }
      checkedLegacyHoldIds.current.add(key);
      return true;
    });
    if (holdsToCheck.length === 0) return;

    let cancelled = false;
    Promise.all(
      holdsToCheck.map(async (hold) => {
        const latest = await getDocs(
          query(
            collection(db, 'holds', hold.id, 'messages'),
            orderBy('created_at', 'desc'),
            limit(1)
          )
        );
        if (latest.empty) return null;
        const data = latest.docs[0].data();
        if (typeof data.sender_uid !== 'string' || typeof data.text !== 'string') return null;
        return [
          hold.id,
          {
            sender_uid: data.sender_uid,
            text: data.text,
            created_at: data.created_at,
          },
        ] as const;
      })
    )
      .then((previews) => {
        if (cancelled) return;
        setLegacyHoldPreviews((current) => ({
          ...current,
          ...Object.fromEntries(previews.filter((preview) => preview !== null)),
        }));
      })
      .catch((err: unknown) => {
        holdsToCheck.forEach((hold) =>
          checkedLegacyHoldIds.current.delete(`${user.uid}:${hold.id}`)
        );
        if (cancelled) return;
        logFirestoreError(err, OperationType.LIST, 'holds/{holdId}/messages');
        setErrorMsg(formatUserError(err, 'Không thể tải lịch sử chat giao dịch.'));
      });

    return () => {
      cancelled = true;
    };
  }, [user, profile?.role, effectiveMode, studentHolds]);

  const studentExchangeChats = useMemo(() => {
    return studentHolds
      .filter((hold) => Boolean(hold.last_chat_message_id || legacyHoldPreviews[hold.id]))
      .sort(
        (a, b) =>
          toDateSafe(b.last_chat_message_at || legacyHoldPreviews[b.id]?.created_at).getTime() -
          toDateSafe(a.last_chat_message_at || legacyHoldPreviews[a.id]?.created_at).getTime()
      );
  }, [studentHolds, legacyHoldPreviews]);

  const activeHoldChat = studentHolds.find((hold) => hold.id === activeHoldChatId) || null;

  useEffect(() => {
    if (selectedHoldChatId !== undefined) {
      setLocalSelectedHoldChatId(selectedHoldChatId);
    }
  }, [selectedHoldChatId]);

  // 2. Lắng nghe toàn bộ danh sách hội thoại cho Admin / Manager được cấp quyền
  useEffect(() => {
    if (!user || !canManageSupport || effectiveMode !== 'staff') return;

    setStaffLoading(true);
    setErrorMsg('');

    const unsub = onSnapshot(
      collection(db, 'support_chats'),
      (snap) => {
        const list = snap.docs
          .map((d) => normalizeSupportChatDoc(d.id, d.data()))
          .sort((a, b) => toDateSafe(b.updated_at).getTime() - toDateSafe(a.updated_at).getTime());
        setStaffChats(list);
        setStaffLoading(false);
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, 'support_chats');
        setErrorMsg(
          formatUserError(
            err,
            'Không thể tải danh sách hộp thư hỗ trợ. Hãy kiểm tra Firestore Rules đã được cập nhật chưa.'
          )
        );
        setStaffLoading(false);
      }
    );

    return () => unsub();
  }, [user, canManageSupport, effectiveMode]);

  const needsHumanCount = useMemo(
    () => staffChats.filter((c) => c.status === 'needs_human').length,
    [staffChats]
  );
  const resolvedCount = useMemo(
    () => staffChats.filter((c) => c.status === 'resolved').length,
    [staffChats]
  );

  const filteredStaffChats = useMemo(() => {
    const keyword = searchTerm.trim().toLowerCase();
    return staffChats.filter((c) => {
      if (staffFilter === 'needs_human' && c.status !== 'needs_human') return false;
      if (staffFilter === 'resolved' && c.status !== 'resolved') return false;
      if (!keyword) return true;
      return (
        c.student_name.toLowerCase().includes(keyword) ||
        c.student_code.toLowerCase().includes(keyword) ||
        c.student_email.toLowerCase().includes(keyword) ||
        c.last_message_text.toLowerCase().includes(keyword) ||
        (c.last_unanswered_question || '').toLowerCase().includes(keyword)
      );
    });
  }, [staffChats, staffFilter, searchTerm]);

  // Tự động chọn hội thoại đầu tiên phù hợp khi mở tab hoặc đổi bộ lọc
  useEffect(() => {
    if (effectiveMode !== 'staff') return;
    if (filteredStaffChats.length === 0) {
      setSelectedChatId(null);
      return;
    }
    const stillVisible = filteredStaffChats.some((c) => c.id === selectedChatId);
    if (!stillVisible) {
      setSelectedChatId(filteredStaffChats[0].id);
    }
  }, [effectiveMode, filteredStaffChats, selectedChatId]);

  const selectedStaffChat = useMemo(
    () => staffChats.find((c) => c.id === selectedChatId) || null,
    [staffChats, selectedChatId]
  );

  // 3. Lắng nghe tin nhắn của hội thoại mà Admin/Manager được cấp quyền đang mở
  useEffect(() => {
    if (!user || !canManageSupport || effectiveMode !== 'staff' || !selectedChatId) {
      setSelectedChatMessages([]);
      return;
    }

    const unsub = onSnapshot(
      collection(db, 'support_chats', selectedChatId, 'messages'),
      (snap) => {
        const list = snap.docs
          .map((d) => normalizeSupportMessageDoc(d.id, d.data()))
          .sort((a, b) => {
            const diff = a.client_ts - b.client_ts;
            if (diff !== 0) return diff;
            return toDateSafe(a.created_at).getTime() - toDateSafe(b.created_at).getTime();
          });
        setSelectedChatMessages(list);
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, `support_chats/${selectedChatId}/messages`);
        setErrorMsg(formatUserError(err, 'Không thể tải chi tiết hội thoại này.'));
      }
    );

    if (selectedStaffChat && selectedStaffChat.unread_by_staff > 0) {
      markSupportChatReadByStaff(selectedChatId).catch(() => {});
    }

    return () => unsub();
  }, [user, canManageSupport, effectiveMode, selectedChatId, selectedStaffChat?.unread_by_staff]);

  const activeMessages = effectiveMode === 'staff' ? selectedChatMessages : studentMessages;

  // Tự cuộn xuống tin nhắn mới nhất
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeMessages.length, selectedChatId, effectiveMode]);

  const studentQuickReplies = useMemo(() => {
    for (let i = studentMessages.length - 1; i >= 0; i--) {
      const m = studentMessages[i];
      if (m.sender_type === 'bot' && m.quick_replies && m.quick_replies.length > 0) {
        return m.quick_replies;
      }
    }
    return DEFAULT_STUDENT_QUICK_REPLIES;
  }, [studentMessages]);

  const handleSendStudentText = async (rawText: string) => {
    if (!profile || sending) return;
    const trimmed = rawText.trim();
    if (!trimmed) return;
    setSending(true);
    setErrorMsg('');
    try {
      await sendStudentMessageToSupport(profile, trimmed, studentChat?.status);
      setInputText('');
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể gửi tin nhắn. Vui lòng thử lại.'));
    } finally {
      setSending(false);
    }
  };

  const handleSendStaffText = async (rawText: string) => {
    if (!profile || !selectedChatId || sending) return;
    const trimmed = rawText.trim();
    if (!trimmed) return;
    setSending(true);
    setErrorMsg('');
    try {
      await sendStaffReplyToSupport(profile, selectedChatId, trimmed);
      setInputText('');
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể gửi phản hồi cho sinh viên.'));
    } finally {
      setSending(false);
    }
  };

  const handleToggleStaffStatus = async () => {
    if (!profile || !selectedStaffChat || updatingStatus) return;
    setUpdatingStatus(true);
    setErrorMsg('');
    try {
      const nextStatus = selectedStaffChat.status === 'needs_human' ? 'resolved' : 'needs_human';
      await updateSupportChatStatusByStaff(profile, selectedStaffChat.id, nextStatus);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể cập nhật trạng thái hội thoại.'));
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (effectiveMode === 'staff') {
        handleSendStaffText(inputText);
      } else {
        handleSendStudentText(inputText);
      }
    }
  };

  // --- Màn hình chưa đăng nhập ---
  if (!user) {
    return (
      <motion.div
        key="messages-guest"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -12 }}
        className="flex items-center justify-center py-8 px-4"
      >
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-10 max-w-md w-full text-center space-y-6">
          <div className="w-20 h-20 rounded-full bg-slate-100 flex items-center justify-center mx-auto">
            <MessageCircle size={36} className="text-slate-600" />
          </div>

          <div>
            <h2 className="text-xl font-bold text-slate-900 mb-2">
              Trợ lý Chatbot & Kênh Hỗ Trợ
            </h2>
            <p className="text-slate-500 text-sm leading-relaxed">
              Đăng nhập bằng tài khoản sinh viên để hỏi đáp tự động với Chatbot về quy trình đăng đồ, giữ chỗ 24–48h, hoặc kết nối trực tiếp với Admin / Manager khi cần hỗ trợ thêm.
            </p>
          </div>

          <button
            onClick={onLoginRequest}
            className="w-full bg-slate-900 hover:bg-slate-800 text-white font-semibold py-3 rounded-xl transition flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-slate-200"
          >
            <MessageCircle size={18} />
            Bắt đầu trò chuyện
          </button>

          <div className="bg-slate-50 rounded-xl p-4 text-left space-y-2 border border-slate-200">
            <p className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <CheckCircle size={14} className="text-emerald-600" />
              Cơ chế phân quyền & hỗ trợ thông minh:
            </p>
            {[
              'Mỗi sinh viên có phòng chat riêng tư, bảo mật thông tin.',
              'Chatbot trả lời tức thì các hướng dẫn sử dụng thuộc quyền Sinh viên.',
              'Câu hỏi lạ hoặc yêu cầu ngoài phạm vi được chuyển riêng cho Admin / Manager vào xử lý.',
            ].map((item, i) => (
              <p key={i} className="text-xs text-slate-500">
                • {item}
              </p>
            ))}
          </div>
        </div>
      </motion.div>
    );
  }

  // --- Đã đăng nhập ---
  return (
    <motion.div
      key="messages-auth"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -12 }}
      className="space-y-4"
    >
      {/* Thanh chuyển chế độ chỉ hiển thị cho Admin hoặc Manager được Admin cấp quyền */}
      {!embeddedInDashboard && canManageSupport && profile && (
        <div className="bg-white border border-slate-200 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <ShieldCheck size={18} />
            </div>
            <div>
              <p className="text-xs font-bold text-slate-900">
                Kênh Hỗ Trợ Phân Quyền ({ROLE_SHORT_LABELS[profile.role]})
              </p>
              <p className="text-[11px] text-slate-500">
                Quản lý hội thoại của Chatbot với sinh viên; tự động đánh dấu Đã xong sau khi bạn phản hồi.
              </p>
            </div>
          </div>

          <div className="inline-flex bg-slate-100 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setViewMode('staff')}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer',
                effectiveMode === 'staff'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              )}
            >
              <Headset size={14} />
              Hộp thư Hỗ trợ
              {needsHumanCount > 0 && (
                <span className="ml-1 px-1.5 py-0.5 text-[10px] rounded-full bg-amber-500 text-white font-bold">
                  {needsHumanCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('student')}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer',
                effectiveMode === 'student'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              )}
            >
              <Bot size={14} />
              Chat thử với Bot (Góc nhìn SV)
            </button>
          </div>
        </div>
      )}

      {/* Thông báo bảo mật cho Manager chưa được Admin cấp quyền xem hộp thư */}
      {isUnprivilegedManager && (
        <div className="bg-indigo-50 border border-indigo-200 text-indigo-900 rounded-2xl px-4 py-3 text-xs flex items-start gap-2.5">
          <Lock size={16} className="text-indigo-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Chế độ bảo mật Manager</p>
            <p className="text-indigo-800 mt-0.5">
              Tài khoản Manager mặc định không có quyền xem cuộc trò chuyện của những người khác để đảm bảo bảo mật. Chỉ Admin mới có thể cấp quyền này cho bạn trong Admin Dashboard. Hiện tại bạn chỉ có thể dùng phòng chat hỗ trợ cá nhân của chính mình.
            </p>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-xs font-medium flex items-center gap-2">
          <AlertTriangle size={16} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Khung chat 2 cột */}
      <div
        className={cn(
          'flex flex-col lg:flex-row bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden',
          embeddedInDashboard ? 'h-[640px]' : 'h-[calc(100vh-11rem)] min-h-[540px]'
        )}
      >
        {/* ================= CỘT TRÁI ================= */}
        <div className="w-full lg:w-80 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col bg-white max-h-64 lg:max-h-none">
          {effectiveMode === 'staff' ? (
            <>
              <div className="p-4 border-b border-slate-100 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="font-bold text-slate-900 flex items-center gap-2 text-sm">
                    <Headset size={16} className="text-indigo-600" />
                    Hộp thư Chatbot & SV
                  </h2>
                  <span className="text-[11px] text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full font-medium">
                    {staffChats.length} hội thoại
                  </span>
                </div>

                {/* 3 tab lọc: Cần hỗ trợ / Đã xong / Tất cả */}
                <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setStaffFilter('needs_human')}
                    className={cn(
                      'py-1.5 px-2 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1 cursor-pointer',
                      staffFilter === 'needs_human'
                        ? 'bg-white text-amber-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    Cần hỗ trợ
                    <span
                      className={cn(
                        'px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none',
                        needsHumanCount > 0
                          ? 'bg-amber-500 text-white'
                          : 'bg-slate-200 text-slate-600'
                      )}
                    >
                      {needsHumanCount}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStaffFilter('resolved')}
                    className={cn(
                      'py-1.5 px-2 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1 cursor-pointer',
                      staffFilter === 'resolved'
                        ? 'bg-white text-emerald-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    Đã xong
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none bg-slate-200 text-slate-600">
                      {resolvedCount}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStaffFilter('all')}
                    className={cn(
                      'py-1.5 px-2 rounded-lg text-[11px] font-semibold transition cursor-pointer',
                      staffFilter === 'all'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    Tất cả
                  </button>
                </div>

                {/* Tìm kiếm */}
                <div className="relative">
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                  />
                  <input
                    type="text"
                    placeholder="Tìm tên SV, MSSV, nội dung..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg outline-none focus:ring-2 focus:ring-slate-300"
                  />
                </div>
              </div>

              <div className="flex-1 overflow-y-auto">
                {staffLoading ? (
                  <p className="text-xs text-slate-400 text-center py-8">
                    Đang tải hộp thư hỗ trợ...
                  </p>
                ) : filteredStaffChats.length === 0 ? (
                  <div className="text-center py-10 px-4 space-y-2">
                    <CheckCircle2 size={28} className="text-emerald-500 mx-auto" />
                    <p className="text-xs font-semibold text-slate-700">
                      {staffFilter === 'needs_human'
                        ? 'Không có câu hỏi nào đang chờ!'
                        : 'Chưa có hội thoại nào trong mục này.'}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {staffFilter === 'needs_human'
                        ? 'Chatbot đã tự động xử lý hoặc Admin/Manager đã phản hồi hết.'
                        : 'Các hội thoại mới sẽ xuất hiện tại đây theo thời gian thực.'}
                    </p>
                  </div>
                ) : (
                  filteredStaffChats.map((conv) => {
                    const isNeedsHuman = conv.status === 'needs_human';
                    return (
                      <button
                        key={conv.id}
                        type="button"
                        onClick={() => setSelectedChatId(conv.id)}
                        className={cn(
                          'w-full flex items-start gap-3 px-4 py-3.5 border-b border-slate-100 transition text-left cursor-pointer',
                          selectedChatId === conv.id ? 'bg-slate-100/90' : 'hover:bg-slate-50',
                          isNeedsHuman && selectedChatId !== conv.id && 'bg-amber-50/40'
                        )}
                      >
                        <div className="relative shrink-0">
                          <div
                            className={cn(
                              'w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm text-white',
                              isNeedsHuman ? 'bg-amber-600' : 'bg-slate-800'
                            )}
                          >
                            {conv.student_name?.[0]?.toUpperCase() || 'S'}
                          </div>
                          {conv.unread_by_staff > 0 && (
                            <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center border-2 border-white">
                              {conv.unread_by_staff}
                            </span>
                          )}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-bold text-slate-900 truncate">
                              {conv.student_name}
                            </span>
                            <span className="text-[10px] text-slate-400 shrink-0">
                              {formatChatTime(conv)}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                            {conv.student_code && (
                              <span className="text-[10px] text-slate-500 font-medium">
                                {conv.student_code}
                              </span>
                            )}
                            {isNeedsHuman ? (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                                <AlertTriangle size={10} />
                                Cần người rep
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">
                                <CheckCircle2 size={10} />
                                {conv.resolved_by === 'staff'
                                  ? `Xong · ${conv.last_handled_by_name || 'Staff'}`
                                  : 'Xong · Bot'}
                              </span>
                            )}
                          </div>

                          {isNeedsHuman && conv.last_unanswered_question ? (
                            <p className="text-[11px] text-amber-900 font-medium truncate mt-1">
                              “{conv.last_unanswered_question}”
                            </p>
                          ) : (
                            <p className="text-[11px] text-slate-500 truncate mt-1">
                              {conv.last_message_text}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            /* Cột trái của Sinh viên: Chỉ 1 phòng chat riêng tư với Bot & Ban Hỗ Trợ */
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                <h2 className="font-bold text-slate-900 flex items-center gap-2 text-sm">
                  <MessageCircle size={16} />
                  Hỗ trợ Sinh viên
                </h2>
                <span className="text-[10px] font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full flex items-center gap-1">
                  <Lock size={10} />
                  Phòng riêng
                </span>
              </div>

              <button
                type="button"
                onClick={() => selectHoldChat(null)}
                className="w-full p-3 text-left shrink-0"
              >
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-full bg-slate-900 text-white flex items-center justify-center shrink-0">
                      <Bot size={20} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900">
                        Trợ lý UniExchange
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Bot tự động &amp; Ban Hỗ Trợ
                      </p>
                    </div>
                  </div>

                  <div className="pt-1 border-t border-slate-200/80 flex items-center justify-between">
                    <span className="text-[11px] text-slate-500">Trạng thái:</span>
                    {studentChat?.status === 'needs_human' ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                        <Clock size={11} />
                        Đang chờ Admin/Manager
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                        <CheckCircle2 size={11} />
                        Bot sẵn sàng hỗ trợ
                      </span>
                    )}
                  </div>
                </div>
              </button>

              {profile?.role === 'student' && (
                <div className="flex-1 min-h-0 border-t border-slate-100 flex flex-col">
                  <div className="px-4 py-3 flex items-center justify-between bg-white shrink-0">
                    <h3 className="text-xs font-bold text-slate-800">Tin nhắn giao dịch</h3>
                    <span className="text-[10px] text-slate-400">{studentExchangeChats.length}</span>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto">
                    {studentExchangeChats.length === 0 ? (
                      <p className="px-4 pb-4 text-[11px] text-slate-400">
                        Tin nhắn với người hẹn sẽ xuất hiện ở đây.
                      </p>
                    ) : (
                      studentExchangeChats.map((hold) => {
                        const legacyPreview = legacyHoldPreviews[hold.id];
                        const lastSenderUid =
                          hold.last_chat_message_sender_uid || legacyPreview?.sender_uid;
                        const lastMessageTime =
                          hold.last_chat_message_at || legacyPreview?.created_at;
                        const partnerName =
                          hold.requester_id === user.uid
                            ? hold.seller_summary?.full_name || 'Người đăng'
                            : hold.requester_summary?.full_name || 'Người nhận';
                        const lastMessageFromMe = lastSenderUid === user.uid;
                        const previewText = hold.last_chat_message_id
                          ? lastMessageFromMe
                            ? 'Tin nhắn gần nhất: Bạn'
                            : `Tin nhắn gần nhất: ${partnerName}`
                          : `${lastMessageFromMe ? 'Bạn: ' : ''}${legacyPreview?.text || ''}`;

                        return (
                          <button
                            key={hold.id}
                            type="button"
                            onClick={() => selectHoldChat(hold.id)}
                            className={cn(
                              'w-full px-4 py-3 border-t border-slate-100 text-left transition',
                              activeHoldChatId === hold.id ? 'bg-blue-50' : 'hover:bg-slate-50'
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-slate-900 truncate">
                                {partnerName}
                              </span>
                              <span className="text-[10px] text-slate-400 shrink-0">
                                {toDateSafe(lastMessageTime).toLocaleTimeString('vi-VN', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                            </div>
                            <p className="text-[10px] text-slate-500 truncate mt-0.5">
                              {hold.item_title}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate mt-1">
                              {previewText}
                            </p>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ================= CỘT PHẢI: KHUNG CHAT ================= */}
        {effectiveMode === 'student' && activeHoldChat ? (
          <HoldChatPanel
            hold={activeHoldChat}
            currentUserId={user.uid}
            partnerName={
              activeHoldChat.requester_id === user.uid
                ? activeHoldChat.seller_summary?.full_name || 'Người đăng'
                : activeHoldChat.requester_summary?.full_name || 'Người nhận'
            }
            onClose={() => selectHoldChat(null)}
          />
        ) : effectiveMode === 'student' && activeHoldChatId ? (
          <div className="flex-1 flex items-center justify-center text-sm text-slate-400 bg-slate-50/50">
            {holdChatsLoading
              ? 'Đang tải cuộc trò chuyện...'
              : 'Không tìm thấy phiên giao dịch hoặc bạn không có quyền truy cập.'}
          </div>
        ) : effectiveMode === 'staff' && !selectedStaffChat ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-400 text-sm p-6 text-center space-y-2 bg-slate-50/50">
            <Headset size={36} className="text-slate-300" />
            <p className="font-semibold text-slate-600">
              Chọn một hội thoại bên trái để xem chi tiết
            </p>
            <p className="text-xs text-slate-400 max-w-sm">
              Các câu hỏi nằm ngoài mẫu trả lời sẵn của Bot sẽ nằm trong mục “Cần hỗ trợ”. Sau khi bạn trả lời, hội thoại sẽ tự động chuyển sang “Đã xong”.
            </p>
          </div>
        ) : (
          <div className="flex-1 flex flex-col min-w-0">
            {/* Header khung chat */}
            <div className="min-h-14 border-b border-slate-200 px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0 bg-white">
              {effectiveMode === 'staff' && selectedStaffChat ? (
                <>
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center font-bold text-sm">
                      {selectedStaffChat.student_name?.[0]?.toUpperCase() || 'S'}
                    </div>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-bold text-slate-900">
                          {selectedStaffChat.student_name}
                        </p>
                        {selectedStaffChat.student_code && (
                          <span className="text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">
                            {selectedStaffChat.student_code}
                          </span>
                        )}
                        <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold">
                          Tín nhiệm {selectedStaffChat.student_trust_score}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {selectedStaffChat.student_email || 'Tài khoản sinh viên'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {selectedStaffChat.status === 'needs_human' ? (
                      <button
                        type="button"
                        onClick={handleToggleStaffStatus}
                        disabled={updatingStatus}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition cursor-pointer disabled:opacity-60"
                      >
                        <CheckCircle2 size={14} />
                        Đánh dấu đã xong
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleToggleStaffStatus}
                        disabled={updatingStatus}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 hover:bg-slate-50 text-slate-700 transition cursor-pointer disabled:opacity-60"
                      >
                        <RotateCcw size={14} />
                        Mở lại cần hỗ trợ
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center">
                      <Bot size={18} />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        Trợ lý UniExchange (Chatbot & Ban Hỗ Trợ)
                      </p>
                      <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
                        Phạm vi Sinh viên · Tín nhiệm {profile?.current_trust_score ?? 100}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => handleSendStudentText('Cho mình gặp nhân viên hỗ trợ')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 hover:bg-slate-50 text-slate-700 transition cursor-pointer disabled:opacity-50"
                  >
                    <Headset size={14} className="text-indigo-600" />
                    Gặp Ban Hỗ Trợ
                  </button>
                </>
              )}
            </div>

            {/* Banner chuyển tiếp cho Staff khi hội thoại đang ở trạng thái Cần hỗ trợ */}
            {effectiveMode === 'staff' && selectedStaffChat?.status === 'needs_human' && (
              <div className="bg-amber-50 border-b border-amber-200 px-5 py-2.5 flex items-start gap-2.5">
                <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-900 space-y-0.5">
                  <p className="font-bold">
                    Cần người hỗ trợ · {getEscalationLabel(selectedStaffChat.escalation_reason)}
                  </p>
                  {selectedStaffChat.last_unanswered_question && (
                    <p className="text-amber-800">
                      Câu hỏi cần rep: “{selectedStaffChat.last_unanswered_question}”
                    </p>
                  )}
                  <p className="text-[11px] text-amber-700">
                    Khi bạn gửi phản hồi bên dưới, hội thoại này sẽ tự động chuyển sang mục “Đã xong”.
                  </p>
                </div>
              </div>
            )}

            {/* Vùng tin nhắn */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 bg-slate-50/70">
              {effectiveMode === 'student' && studentLoading && activeMessages.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-8">
                  Đang kết nối phòng hỗ trợ...
                </p>
              ) : (
                <AnimatePresence initial={false}>
                  {activeMessages.map((msg) => {
                    const isMine =
                      effectiveMode === 'staff'
                        ? msg.sender_type === 'staff'
                        : msg.sender_type === 'student';

                    const isStaffMsg = msg.sender_type === 'staff';
                    const isBotMsg = msg.sender_type === 'bot';

                    return (
                      <motion.div
                        key={msg.id}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        className={cn('flex flex-col', isMine ? 'items-end' : 'items-start')}
                      >
                        <div className="flex items-center gap-1.5 mb-1">
                          {isBotMsg && <Bot size={12} className="text-emerald-600" />}
                          {isStaffMsg && <ShieldCheck size={12} className="text-indigo-600" />}
                          {msg.sender_type === 'student' && !isMine && (
                            <UserIcon size={12} className="text-slate-500" />
                          )}
                          <span className="text-[11px] text-slate-500 font-medium">
                            {msg.sender_name}
                          </span>
                          {isBotMsg && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-bold leading-none">
                              BOT
                            </span>
                          )}
                          {isStaffMsg && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 font-bold leading-none">
                              {msg.sender_role === 'admin' ? 'ADMIN' : 'MANAGER'}
                            </span>
                          )}
                          <span className="text-[10px] text-slate-400">{formatMsgTime(msg)}</span>
                        </div>

                        <div
                          className={cn(
                            'max-w-[78%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-line',
                            isMine
                              ? 'bg-slate-900 text-white rounded-br-sm'
                              : isStaffMsg
                              ? 'bg-indigo-50 border border-indigo-200 text-slate-800 rounded-bl-sm shadow-sm'
                              : msg.needs_human
                              ? 'bg-amber-50 border border-amber-200 text-amber-950 rounded-bl-sm shadow-sm'
                              : 'bg-white border border-slate-200 text-slate-700 rounded-bl-sm shadow-sm'
                          )}
                        >
                          {msg.text}
                        </div>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Thanh gợi ý nhanh */}
            <div className="px-5 py-2 flex gap-2 overflow-x-auto bg-white border-t border-slate-100">
              <span className="text-[11px] text-slate-400 shrink-0 self-center flex items-center gap-1">
                <Sparkles size={12} />
                Gợi ý:
              </span>
              {(effectiveMode === 'staff' ? STAFF_QUICK_REPLIES : studentQuickReplies).map(
                (reply) => (
                  <button
                    key={reply}
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      if (effectiveMode === 'staff') {
                        setInputText(reply);
                      } else {
                        handleSendStudentText(reply);
                      }
                    }}
                    className="shrink-0 text-[11px] border border-slate-200 text-slate-600 rounded-full px-3 py-1 hover:bg-slate-100 transition cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    {reply}
                  </button>
                )
              )}
            </div>

            {/* Ô nhập tin nhắn */}
            <div className="px-5 py-3 border-t border-slate-200 flex items-center gap-3 bg-white shrink-0">
              <input
                type="text"
                disabled={sending}
                placeholder={
                  effectiveMode === 'staff'
                    ? `Nhập phản hồi cho ${selectedStaffChat?.student_name || 'sinh viên'} (gửi xong tự động đánh dấu Đã xong)...`
                    : 'Nhập câu hỏi cho Chatbot UniExchange... (Nhấn Enter để gửi)'
                }
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={handleKeyDown}
                className="flex-1 text-sm border border-slate-200 rounded-xl px-4 py-2.5 outline-none focus:ring-2 focus:ring-slate-300 bg-slate-50 disabled:opacity-60"
              />
              <button
                type="button"
                onClick={() =>
                  effectiveMode === 'staff'
                    ? handleSendStaffText(inputText)
                    : handleSendStudentText(inputText)
                }
                disabled={!inputText.trim() || sending}
                className={cn(
                  'w-10 h-10 rounded-xl flex items-center justify-center transition shrink-0',
                  inputText.trim() && !sending
                    ? 'bg-slate-900 text-white hover:bg-slate-800 cursor-pointer'
                    : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                )}
              >
                <Send size={16} />
              </button>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
};
