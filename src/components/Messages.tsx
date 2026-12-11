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
  removeAccents,
} from '../lib/chatbotService';
import {
  ensureStudentSupportChat,
  markSupportChatReadByStaff,
  markSupportChatReadByStudent,
  deleteOwnSupportMessage,
  sendStaffReplyToSupport,
  sendStudentMessageToSupport,
  updateSupportChatStatusByStaff,
} from '../lib/supportChatService';
import {
  hasSupportChatAccess,
  DELETED_SUPPORT_MESSAGE_TEXT,
  normalizeSupportChatDoc,
  normalizeSupportMessageDoc,
  SupportChatDoc,
  SupportEscalationReason,
  SupportMessageDoc,
  SupportMessageReplyPreview,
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
  Copy,
  Headset,
  MessageCircle,
  RotateCcw,
  Reply,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { HoldChatPanel } from './HoldChatPanel';

type StaffFilterTab = 'needs_human' | 'resolved' | 'all';
type ReplyTarget = SupportMessageReplyPreview & { text: string };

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

function UnreadCountBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      role="status"
      aria-label={`${count} tin nhắn chưa đọc`}
      title={`${count} tin nhắn chưa đọc`}
      className="inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-blue-600 px-1.5 text-[10px] font-bold leading-none text-white"
    >
      {count > 9 ? '9+' : count}
    </span>
  );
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

  const effectiveMode: 'staff' | 'student' = canManageSupport ? 'staff' : 'student';

  // --- State cho Chế độ Sinh viên ---
  const [studentChat, setStudentChat] = useState<SupportChatDoc | null>(null);
  const [studentMessages, setStudentMessages] = useState<SupportMessageDoc[]>([]);
  const [studentLoading, setStudentLoading] = useState(true);
  const [requesterHoldChats, setRequesterHoldChats] = useState<HoldDoc[]>([]);
  const [sellerHoldChats, setSellerHoldChats] = useState<HoldDoc[]>([]);
  const [studentConversationSearch, setStudentConversationSearch] = useState('');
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
  const [replyingTo, setReplyingTo] = useState<ReplyTarget | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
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
          if (activeHoldChatId === null && normalized.unread_by_student > 0) {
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
  }, [user, profile, effectiveMode, activeHoldChatId]);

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

  const filteredStudentExchangeChats = useMemo(() => {
    const keyword = removeAccents(studentConversationSearch);
    if (!keyword) return studentExchangeChats;
    return studentExchangeChats.filter((hold) => {
      const partnerName =
        hold.requester_id === user?.uid
          ? hold.seller_summary?.full_name || 'Người đăng'
          : hold.requester_summary?.full_name || 'Người nhận';
      return removeAccents(partnerName).includes(keyword);
    });
  }, [studentExchangeChats, studentConversationSearch, user?.uid]);

  const activeHoldChat = studentHolds.find((hold) => hold.id === activeHoldChatId) || null;

  useEffect(() => {
    if (selectedHoldChatId !== undefined) {
      setLocalSelectedHoldChatId(selectedHoldChatId);
    }
  }, [selectedHoldChatId]);

  // 2. Lắng nghe toàn bộ danh sách hội thoại cho Admin và Manager đang hoạt động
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

  // 3. Lắng nghe tin nhắn của hội thoại staff đang mở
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
  const replyTargetMessage = replyingTo
    ? activeMessages.find((message) => message.id === replyingTo.message_id)
    : undefined;
  const replyTargetDeleted = replyTargetMessage?.is_deleted === true;
  const replyPreview = replyingTo
    ? {
        message_id: replyingTo.message_id,
        sender_name: replyingTo.sender_name,
      }
    : null;
  const replyPreviewText = replyTargetDeleted
    ? DELETED_SUPPORT_MESSAGE_TEXT
    : replyTargetMessage?.text || replyingTo?.text || '';

  useEffect(() => {
    setReplyingTo(null);
    setInputText('');
  }, [effectiveMode, selectedChatId, activeHoldChatId]);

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
  const visibleStudentQuickReplies =
    profile?.role === 'student'
      ? studentQuickReplies
      : studentQuickReplies.filter((reply) => !reply.toLowerCase().includes('gặp ban hỗ trợ'));

  const handleSendStudentText = async (rawText: string) => {
    if (!profile || sending) return;
    const trimmed = rawText.trim();
    if (!trimmed) return;
    setSending(true);
    setErrorMsg('');
    try {
      await sendStudentMessageToSupport(profile, trimmed, studentChat?.status, replyPreview);
      setInputText('');
      setReplyingTo(null);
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
      await sendStaffReplyToSupport(profile, selectedChatId, trimmed, replyPreview);
      setInputText('');
      setReplyingTo(null);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể gửi phản hồi cho sinh viên.'));
    } finally {
      setSending(false);
    }
  };

  const handleCopyMessage = async (message: SupportMessageDoc) => {
    if (message.is_deleted) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Trình duyệt hiện không hỗ trợ sao chép vào clipboard.');
      }
      await navigator.clipboard.writeText(message.text);
      setCopiedMessageId(message.id);
      window.setTimeout(() => {
        setCopiedMessageId((current) => (current === message.id ? null : current));
      }, 1500);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể sao chép tin nhắn. Hãy thử lại.'));
    }
  };

  const handleDeleteMessage = async (message: SupportMessageDoc) => {
    if (!profile || !selectedChatId && effectiveMode === 'staff') return;
    if (message.sender_uid !== profile.uid || message.sender_type === 'bot') return;
    const confirmed = window.confirm(
      'Xóa tin nhắn này cho cả hai bên? Nội dung sẽ được thay bằng “Tin nhắn đã bị xóa”.'
    );
    if (!confirmed) return;

    setErrorMsg('');
    try {
      const chatId = effectiveMode === 'staff' ? selectedChatId : profile.uid;
      if (!chatId) return;
      await deleteOwnSupportMessage(profile, chatId, message.id);
      if (replyingTo?.message_id === message.id) setReplyingTo(null);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể xóa tin nhắn. Vui lòng thử lại.'));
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

              <div className="flex-1 overflow-y-auto p-2 space-y-2 bg-slate-50/50">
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
                    const isUnread = conv.unread_by_staff > 0;
                    return (
                      <button
                        key={conv.id}
                        type="button"
                        onClick={() => setSelectedChatId(conv.id)}
                        className={cn(
                          'w-full flex items-start gap-3 rounded-xl border px-3 py-3.5 transition text-left cursor-pointer',
                          selectedChatId === conv.id
                            ? 'border-blue-300 bg-blue-50 shadow-sm'
                            : isNeedsHuman
                            ? 'border-amber-200 bg-amber-50/60 hover:bg-amber-50'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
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
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-1">
                            <span
                              className={cn(
                                'text-xs text-slate-900 truncate',
                                isUnread ? 'font-extrabold' : 'font-medium'
                              )}
                            >
                              {conv.student_name}
                            </span>
                            <span className="flex items-center gap-1.5 shrink-0">
                              <span className="text-[10px] text-slate-400">
                                {formatChatTime(conv)}
                              </span>
                              <UnreadCountBadge count={conv.unread_by_staff} />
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
                            <p
                              className={cn(
                                'text-[11px] truncate mt-1',
                                isUnread ? 'text-amber-900 font-semibold' : 'text-amber-800'
                              )}
                            >
                              “{conv.last_unanswered_question}”
                            </p>
                          ) : (
                            <p
                              className={cn(
                                'text-[11px] truncate mt-1',
                                isUnread ? 'text-slate-800 font-semibold' : 'text-slate-500'
                              )}
                            >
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
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold text-slate-900">
                          Trợ lý UniExchange
                        </p>
                        <UnreadCountBadge count={studentChat?.unread_by_student ?? 0} />
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Bot tự động &amp; Ban Hỗ Trợ
                      </p>
                    </div>
                  </div>

                </div>
              </button>

              {profile?.role === 'student' && (
                <div className="flex-1 min-h-0 border-t border-slate-100 flex flex-col">
                  <div className="px-4 py-3 flex items-center justify-between bg-white shrink-0">
                    <h3 className="text-xs font-bold text-slate-800">Tin nhắn giao dịch</h3>
                    <span className="text-[10px] text-slate-400">{filteredStudentExchangeChats.length}</span>
                  </div>
                  <div className="relative px-2 pb-2 bg-white shrink-0">
                    <Search
                      size={14}
                      className="absolute left-5 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      type="search"
                      value={studentConversationSearch}
                      onChange={(event) => setStudentConversationSearch(event.target.value)}
                      placeholder="Tìm tên người đối thoại..."
                      aria-label="Tìm tên người đối thoại"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-xs outline-none focus:ring-2 focus:ring-slate-300"
                    />
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2 bg-slate-50/50">
                    {studentExchangeChats.length === 0 ? (
                      <p className="px-4 pb-4 text-[11px] text-slate-400">
                        Tin nhắn với người hẹn sẽ xuất hiện ở đây.
                      </p>
                    ) : filteredStudentExchangeChats.length === 0 ? (
                      <p className="px-4 pb-4 text-[11px] text-slate-400">
                        Không tìm thấy người đối thoại phù hợp.
                      </p>
                    ) : (
                      filteredStudentExchangeChats.map((hold) => {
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
                        const unreadCount =
                          hold.requester_id === user.uid
                            ? hold.unread_by_requester
                            : hold.unread_by_seller;
                        const legacyUnreadCount =
                          unreadCount === undefined && lastSenderUid && !lastMessageFromMe ? 1 : 0;
                        const conversationUnreadCount =
                          typeof unreadCount === 'number' ? unreadCount : legacyUnreadCount;
                        const isConversationUnread = conversationUnreadCount > 0;

                        return (
                          <button
                            key={hold.id}
                            type="button"
                            onClick={() => selectHoldChat(hold.id)}
                            className={cn(
                              'w-full rounded-xl border p-3 text-left transition shadow-sm',
                              activeHoldChatId === hold.id
                                ? 'border-blue-300 bg-blue-50'
                                : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={cn(
                                  'text-xs text-slate-900 truncate',
                                  isConversationUnread ? 'font-extrabold' : 'font-bold'
                                )}
                              >
                                {partnerName}
                              </span>
                              <span className="flex items-center gap-1.5 shrink-0">
                                <span className="text-[10px] text-slate-400">
                                  {toDateSafe(lastMessageTime).toLocaleTimeString('vi-VN', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                                <UnreadCountBadge count={conversationUnreadCount} />
                              </span>
                            </div>
                            <p className="text-[10px] text-slate-500 truncate mt-0.5">
                              {hold.item_title}
                            </p>
                            <p
                              className={cn(
                                'text-[11px] truncate mt-1',
                                isConversationUnread
                                  ? 'font-semibold text-slate-800'
                                  : 'text-slate-500'
                              )}
                            >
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
                    </div>
                  </div>

                  {profile?.role === 'student' && (
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => handleSendStudentText('Cho mình gặp nhân viên hỗ trợ')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 hover:bg-slate-50 text-slate-700 transition cursor-pointer disabled:opacity-50"
                    >
                      <Headset size={14} className="text-indigo-600" />
                      Gặp Ban Hỗ Trợ
                    </button>
                  )}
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
                    const canDeleteMessage =
                      msg.sender_uid === user.uid &&
                      ((effectiveMode === 'student' &&
                        profile?.role === 'student' &&
                        msg.sender_type === 'student') ||
                        (effectiveMode === 'staff' &&
                          canManageSupport &&
                          msg.sender_type === 'staff'));
                    const quotedMessage = msg.reply_to
                      ? activeMessages.find((message) => message.id === msg.reply_to?.message_id)
                      : undefined;

                    return (
                      <motion.div
                        key={msg.id}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        className={cn('group flex flex-col', isMine ? 'items-end' : 'items-start')}
                      >
                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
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
                          {!msg.is_deleted && (
                            <div className="flex items-center gap-0.5 sm:hidden sm:group-hover:flex sm:group-focus-within:flex">
                              <button
                                type="button"
                                onClick={() => handleCopyMessage(msg)}
                                aria-label="Sao chép tin nhắn"
                                title={copiedMessageId === msg.id ? 'Đã sao chép' : 'Sao chép'}
                                className="w-7 h-7 rounded-full flex items-center justify-center text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                              >
                                {copiedMessageId === msg.id ? (
                                  <CheckCircle2 size={14} className="text-emerald-600" />
                                ) : (
                                  <Copy size={14} />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setReplyingTo({
                                    message_id: msg.id,
                                    sender_name: msg.sender_name,
                                    text: msg.text,
                                  })
                                }
                                aria-label="Trả lời tin nhắn"
                                title="Trả lời"
                                className="w-7 h-7 rounded-full flex items-center justify-center text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                              >
                                <Reply size={14} />
                              </button>
                              {canDeleteMessage && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteMessage(msg)}
                                  aria-label="Xóa tin nhắn của bạn"
                                  title="Xóa cho cả hai bên"
                                  className="w-7 h-7 rounded-full flex items-center justify-center text-slate-500 hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="max-w-[78%]">
                          <div
                            className={cn(
                              'rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-line break-words',
                              isMine
                                ? 'bg-slate-900 text-white rounded-br-sm'
                                : isStaffMsg
                                ? 'bg-indigo-50 border border-indigo-200 text-slate-800 rounded-bl-sm shadow-sm'
                                : msg.needs_human
                                ? 'bg-amber-50 border border-amber-200 text-amber-950 rounded-bl-sm shadow-sm'
                                : 'bg-white border border-slate-200 text-slate-700 rounded-bl-sm shadow-sm',
                              msg.is_deleted && 'italic opacity-75'
                            )}
                          >
                            {msg.reply_to && (
                              <div
                                className={cn(
                                  'mb-2 rounded-lg border-l-2 px-2.5 py-1.5 text-xs',
                                  isMine
                                    ? 'border-white/40 bg-white/10 text-white/80'
                                    : 'border-slate-400 bg-slate-100/80 text-slate-600'
                                )}
                              >
                                <p className="font-semibold">{msg.reply_to.sender_name}</p>
                                <p className="line-clamp-2 opacity-80">
                                  {!quotedMessage
                                    ? 'Tin nhắn gốc không còn khả dụng'
                                    : quotedMessage.is_deleted
                                    ? DELETED_SUPPORT_MESSAGE_TEXT
                                    : quotedMessage.text}
                                </p>
                              </div>
                            )}
                            <p>{msg.is_deleted ? DELETED_SUPPORT_MESSAGE_TEXT : msg.text}</p>
                          </div>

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
              {(effectiveMode === 'staff' ? STAFF_QUICK_REPLIES : visibleStudentQuickReplies).map(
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
            <div className="border-t border-slate-200 bg-white shrink-0">
              {replyPreview && (
                <div className="mx-5 mt-3 flex items-start justify-between gap-3 rounded-lg border-l-2 border-indigo-500 bg-slate-50 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-slate-700">
                      Đang trả lời {replyPreview.sender_name}
                    </p>
                    <p className="text-xs text-slate-500 truncate">{replyPreviewText}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyingTo(null)}
                    disabled={sending}
                    aria-label="Hủy trả lời"
                    title="Hủy trả lời"
                    className="w-7 h-7 shrink-0 rounded-full flex items-center justify-center text-slate-500 hover:bg-slate-200 disabled:opacity-50"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              <div className="px-5 py-3 flex items-center gap-3">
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
          </div>
        )}
      </div>
    </motion.div>
  );
};
