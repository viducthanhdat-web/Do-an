import {
  collection,
  doc,
  getDoc,
  increment,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';
import {
  BotReplyResult,
  DEFAULT_STUDENT_QUICK_REPLIES,
  getBotReply,
} from './chatbotService';
import {
  hasSupportChatAccess,
  SupportChatStatus,
  UserProfile,
} from '../types/schema';

const BOT_DISPLAY_NAME = 'Trợ lý UniExchange (Bot)';

/**
 * Đảm bảo mỗi sinh viên có 1 phòng chat hỗ trợ riêng với Bot/Admin (chatId === profile.uid).
 */
export async function ensureStudentSupportChat(profile: UserProfile): Promise<void> {
  const chatRef = doc(db, 'support_chats', profile.uid);
  const snap = await getDoc(chatRef);
  if (snap.exists()) return;

  const welcomeMsgRef = doc(db, 'support_chats', profile.uid, 'messages', 'welcome');
  const nowServer = serverTimestamp();
  const nowMs = Date.now();
  const welcomeText =
    'Xin chào! Mình là trợ lý tự động của UniExchange. Bạn có thể hỏi về cách đăng đồ, giữ chỗ 24–48h, điểm hẹn an toàn hoặc điểm tín nhiệm. Các câu hỏi ngoài mẫu hoặc khiếu nại sẽ được chuyển tới Admin/Manager hỗ trợ trực tiếp.';

  const batch = writeBatch(db);
  batch.set(chatRef, {
    student_id: profile.uid,
    student_name: profile.full_name || 'Sinh viên',
    student_email: profile.email || '',
    student_code: profile.student_id_code || '',
    student_trust_score: profile.current_trust_score ?? 100,
    status: 'resolved',
    resolved_by: 'bot',
    last_handled_by_uid: null,
    last_handled_by_name: null,
    last_handled_by_role: null,
    escalation_reason: null,
    last_unanswered_question: null,
    last_message_text: welcomeText,
    last_message_sender: 'bot',
    unread_by_staff: 0,
    unread_by_student: 0,
    created_at: nowServer,
    updated_at: nowServer,
  });

  batch.set(welcomeMsgRef, {
    chat_id: profile.uid,
    sender_type: 'bot',
    sender_uid: null,
    sender_name: BOT_DISPLAY_NAME,
    sender_role: 'bot',
    text: welcomeText,
    intent_id: 'greeting',
    needs_human: false,
    quick_replies: DEFAULT_STUDENT_QUICK_REPLIES,
    client_ts: nowMs,
    created_at: nowServer,
  });

  await batch.commit();
}

/**
 * Sinh viên gửi tin nhắn cho Chatbot:
 * - Tự động ghi tin nhắn SV + tin nhắn phản hồi của Bot trong cùng 1 batch.
 * - Nếu Bot không xử lý được / ngoài phạm vi quyền SV -> chuyển status thành 'needs_human'.
 * - Nếu Bot xử lý được và phòng chat đang ở 'resolved' -> giữ 'resolved' (bot).
 *   Nếu phòng chat đang chờ người thật ('needs_human'), vẫn giữ nguyên 'needs_human' để không bị mất khỏi hàng đợi.
 */
export async function sendStudentMessageToSupport(
  profile: UserProfile,
  text: string,
  currentChatStatus?: SupportChatStatus
): Promise<BotReplyResult> {
  if (profile.status !== 'active') {
    throw new Error('Tài khoản đang bị tạm khóa, không thể gửi tin nhắn hỗ trợ.');
  }

  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 1000) {
    throw new Error('Nội dung tin nhắn phải từ 1 đến 1000 ký tự.');
  }

  await ensureStudentSupportChat(profile);

  const reply = getBotReply(trimmed);
  const nowServer = serverTimestamp();
  const nowMs = Date.now();

  const chatRef = doc(db, 'support_chats', profile.uid);
  const messagesCol = collection(db, 'support_chats', profile.uid, 'messages');
  const studentMsgRef = doc(messagesCol);
  const botMsgRef = doc(messagesCol);

  const batch = writeBatch(db);

  batch.set(studentMsgRef, {
    chat_id: profile.uid,
    sender_type: 'student',
    sender_uid: profile.uid,
    sender_name: profile.full_name || 'Sinh viên',
    sender_role: 'student',
    text: trimmed,
    intent_id: null,
    needs_human: !reply.handled,
    quick_replies: [],
    client_ts: nowMs,
    created_at: nowServer,
  });

  batch.set(botMsgRef, {
    chat_id: profile.uid,
    sender_type: 'bot',
    sender_uid: null,
    sender_name: BOT_DISPLAY_NAME,
    sender_role: 'bot',
    text: reply.answer,
    intent_id: reply.intentId,
    needs_human: !reply.handled,
    quick_replies: reply.quickReplies ?? [],
    client_ts: nowMs + 1,
    created_at: nowServer,
  });

  const keepNeedsHuman = !reply.handled || currentChatStatus === 'needs_human';

  const chatPatch: Record<string, any> = {
    student_name: profile.full_name || 'Sinh viên',
    student_email: profile.email || '',
    student_code: profile.student_id_code || '',
    student_trust_score: profile.current_trust_score ?? 100,
    last_message_text: reply.answer,
    last_message_sender: 'bot',
    unread_by_student: 0,
    updated_at: nowServer,
  };

  if (!reply.handled) {
    chatPatch.status = 'needs_human';
    chatPatch.resolved_by = null;
    chatPatch.escalation_reason = reply.escalationReason ?? 'unmatched';
    chatPatch.last_unanswered_question = trimmed;
    chatPatch.unread_by_staff = increment(1);
  } else if (!keepNeedsHuman) {
    chatPatch.status = 'resolved';
    chatPatch.resolved_by = 'bot';
    chatPatch.escalation_reason = null;
    chatPatch.last_unanswered_question = null;
  }

  batch.update(chatRef, chatPatch);
  await batch.commit();

  return reply;
}

/**
 * Admin hoặc Manager phản hồi sinh viên trong hộp thư hỗ trợ.
 * Khi gửi phản hồi xong, hệ thống tự động đánh dấu hội thoại là 'resolved' (Đã xong).
 */
export async function sendStaffReplyToSupport(
  staffProfile: UserProfile,
  chatId: string,
  text: string
): Promise<void> {
  if (!hasSupportChatAccess(staffProfile)) {
    throw new Error('Chỉ Admin hoặc Manager được Admin cấp quyền xem hộp thư hỗ trợ mới có quyền thực hiện thao tác này.');
  }

  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 2000) {
    throw new Error('Nội dung phản hồi phải từ 1 đến 2000 ký tự.');
  }

  const nowServer = serverTimestamp();
  const chatRef = doc(db, 'support_chats', chatId);
  const staffMsgRef = doc(collection(db, 'support_chats', chatId, 'messages'));

  const batch = writeBatch(db);

  batch.set(staffMsgRef, {
    chat_id: chatId,
    sender_type: 'staff',
    sender_uid: staffProfile.uid,
    sender_name: staffProfile.full_name || 'Quản trị viên',
    sender_role: staffProfile.role,
    text: trimmed,
    intent_id: null,
    needs_human: false,
    quick_replies: [],
    client_ts: Date.now(),
    created_at: nowServer,
  });

  batch.update(chatRef, {
    status: 'resolved',
    resolved_by: 'staff',
    last_handled_by_uid: staffProfile.uid,
    last_handled_by_name: staffProfile.full_name || 'Quản trị viên',
    last_handled_by_role: staffProfile.role,
    escalation_reason: null,
    last_unanswered_question: null,
    last_message_text: trimmed,
    last_message_sender: 'staff',
    unread_by_staff: 0,
    unread_by_student: increment(1),
    updated_at: nowServer,
  });

  await batch.commit();
}

/**
 * Admin / Manager cập nhật thủ công trạng thái hội thoại (Đánh dấu đã xong / Mở lại cần hỗ trợ).
 */
export async function updateSupportChatStatusByStaff(
  staffProfile: UserProfile,
  chatId: string,
  status: SupportChatStatus
): Promise<void> {
  if (!hasSupportChatAccess(staffProfile)) {
    throw new Error('Chỉ Admin hoặc Manager được Admin cấp quyền xem hộp thư hỗ trợ mới có quyền thực hiện thao tác này.');
  }

  const chatRef = doc(db, 'support_chats', chatId);
  if (status === 'resolved') {
    await updateDoc(chatRef, {
      status: 'resolved',
      resolved_by: 'staff',
      last_handled_by_uid: staffProfile.uid,
      last_handled_by_name: staffProfile.full_name || 'Quản trị viên',
      last_handled_by_role: staffProfile.role,
      escalation_reason: null,
      last_unanswered_question: null,
      unread_by_staff: 0,
      updated_at: serverTimestamp(),
    });
    return;
  }

  await updateDoc(chatRef, {
    status: 'needs_human',
    resolved_by: null,
    escalation_reason: 'human_requested',
    updated_at: serverTimestamp(),
  });
}

export async function markSupportChatReadByStudent(studentUid: string): Promise<void> {
  await updateDoc(doc(db, 'support_chats', studentUid), {
    unread_by_student: 0,
  });
}

export async function markSupportChatReadByStaff(chatId: string): Promise<void> {
  await updateDoc(doc(db, 'support_chats', chatId), {
    unread_by_staff: 0,
  });
}
