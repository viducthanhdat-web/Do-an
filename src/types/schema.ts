export type UserRole = 'student' | 'manager' | 'admin';
export type UserStatus = 'active' | 'suspended' | 'banned';

export interface UserProfile {
  uid: string;
  student_id_code: string;
  email: string;
  full_name: string;
  phone_number: string;
  avatar_url: string;
  role: UserRole;
  can_manage_support_chats?: boolean;
  account_deleted?: boolean;
  is_blacklisted?: boolean;
  current_trust_score: number;
  status: UserStatus;
  suspended_until?: any | null;
  hold_locked_until: any | null;
  last_trust_ref_id?: string | null;
  created_at: any;
  updated_at: any;
}

export type TrustEventType =
  | 'INIT'
  | 'COMPLETE_TX'
  | 'CANCEL_HOLD'
  | 'EXPIRED_HOLD'
  | 'NO_SHOW'
  | 'ADMIN_ADJUST';

export interface TrustHistoryEntry {
  id: string;
  score_change: number;
  balance_after: number;
  event_type: TrustEventType;
  reference_id: string | null;
  description: string;
  created_at: any;
}

export interface CategoryDoc {
  id: string;
  category_name: string;
  description: string;
  display_order: number;
  is_active: boolean;
}

export interface SubjectDoc {
  id: string;
  subject_code: string;
  subject_name: string;
  faculty: string;
  is_active: boolean;
}

export interface MeetupLocationDoc {
  id: string;
  location_name: string;
  campus: string;
  landmark_description: string;
  is_active: boolean;
}

export type ItemType = 'gift' | 'sell';
export type ConditionLevel = 'new_99' | 'used_good' | 'used_acceptable';
export type ItemStatus = 'available' | 'held' | 'completed' | 'hidden';
export type ModerationStatus = 'pending' | 'approved' | 'rejected';

export interface SellerSummary {
  full_name: string;
  trust_score: number;
  avatar_url: string;
}

export interface ItemDoc {
  id: string;
  seller_id: string;
  seller_summary: SellerSummary;
  category_id: string;
  subject_id: string | null;
  subject_name?: string;
  title: string;
  description: string;
  item_type: ItemType;
  price: number;
  condition_level: ConditionLevel;
  image_urls: string[];
  primary_image: string;
  item_status: ItemStatus;
  active_hold_id: string | null;
  moderation_status: ModerationStatus;
  reject_reason?: string | null;
  created_at: any;
  updated_at: any;
}

export interface ModerationLogDoc {
  id: string;
  admin_id: string;
  action: 'approve' | 'reject' | 'hide';
  reason: string;
  created_at: any;
}

export type ItemReportReason =
  | 'incorrect_info'
  | 'spam'
  | 'prohibited'
  | 'suspicious'
  | 'other';

export interface ItemReportDoc {
  id: string;
  item_id: string;
  item_title: string;
  reporter_uid: string;
  reporter_name: string;
  reason: ItemReportReason;
  details: string;
  status: 'open' | 'resolved' | 'dismissed';
  resolved_by_uid: string | null;
  resolution_note: string;
  created_at: any;
  updated_at: any;
}

export type NotificationType =
  | 'item_approved'
  | 'item_rejected'
  | 'item_hidden'
  | 'hold_created'
  | 'meetup_confirmed'
  | 'meetup_rescheduled'
  | 'support_reply'
  | 'transaction_message'
  | 'new_report';

export interface NotificationDoc {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  actor_uid: string;
  resource_id: string;
  created_at: any;
  is_read: boolean;
  read_at?: any;
}

export type HoldStatus = 'active' | 'expired' | 'cancelled' | 'converted';
export type MeetupStatus = 'proposed' | 'confirmed' | 'rescheduled' | 'cancelled' | 'completed';
export type HoldPriceChangeStatus = 'pending' | 'accepted' | 'rejected';

export interface HoldPriceChange {
  proposed_price: number;
  status: HoldPriceChangeStatus;
  proposed_by: string;
  proposed_at: any;
  accepted_at?: any;
  rejected_at?: any;
}

export interface HoldDoc {
  id: string;
  item_id: string;
  item_title: string;
  item_type?: ItemType;
  item_price?: number;
  price_change?: HoldPriceChange;
  primary_image?: string;
  seller_id: string;
  seller_summary?: {
    full_name: string;
    phone_number: string;
  };
  requester_id: string;
  requester_summary?: {
    full_name: string;
    phone_number: string;
  };
  meetup_summary?: {
    meetup_id?: string;
    location_id: string;
    location_name: string;
    proposed_time: any;
    status?: MeetupStatus;
    buyer_confirmed?: boolean;
    note: string;
  };
  hold_duration_hours?: 24 | 48;
  hold_start_time: any;
  hold_expires_at: any;
  hold_status: HoldStatus;
  cancel_reason: string | null;
  last_chat_message_id?: string;
  last_chat_message_sender_uid?: string;
  last_chat_message_at?: any;
  unread_by_requester?: number;
  unread_by_seller?: number;
  created_at: any;
  updated_at: any;
}

export interface MeetupDoc {
  id: string;
  hold_id: string;
  item_id: string;
  seller_id: string;
  buyer_id: string;
  location_id: string;
  location_name: string;
  proposed_time: any;
  status: MeetupStatus;
  note: string;
  created_at: any;
  updated_at: any;
}

export interface TransactionDoc {
  id: string;
  item_id: string;
  item_title: string;
  hold_id: string | null;
  seller_id: string;
  buyer_id: string;
  final_amount: number;
  payment_method: 'cash' | 'bank_transfer' | 'free';
  current_status: 'pending' | 'completed' | 'disputed' | 'cancelled';
  completed_at: any | null;
  created_at: any;
  updated_at: any;
}

export const DEFAULT_CATEGORIES: CategoryDoc[] = [
  { id: 'giao-trinh', category_name: 'Giáo trình', description: 'Giáo trình đại cương & chuyên ngành', display_order: 1, is_active: true },
  { id: 'thiet-bi', category_name: 'Thiết bị', description: 'Máy tính bỏ túi, linh kiện, dụng cụ học tập', display_order: 2, is_active: true },
  { id: 'tai-lieu', category_name: 'Tài liệu ôn thi', description: 'Sổ tay ghi chép, đề cương, tài liệu tham khảo', display_order: 3, is_active: true },
  { id: 'khac', category_name: 'Khác', description: 'Vật phẩm học tập khác trong trường', display_order: 4, is_active: true },
];

export const DEFAULT_SUBJECTS: SubjectDoc[] = [
  { id: 'BAS1201', subject_code: 'BAS1201', subject_name: 'Giải tích 1', faculty: 'Khoa Cơ bản', is_active: true },
  { id: 'BAS1203', subject_code: 'BAS1203', subject_name: 'Đại số tuyến tính', faculty: 'Khoa Cơ bản', is_active: true },
  { id: 'BAS1224', subject_code: 'BAS1224', subject_name: 'Vật lý 1 & Thí nghiệm', faculty: 'Khoa Cơ bản', is_active: true },
  { id: 'INT1340', subject_code: 'INT1340', subject_name: 'Nhập môn Công nghệ phần mềm', faculty: 'Công nghệ thông tin', is_active: true },
  { id: 'INT1313', subject_code: 'INT1313', subject_name: 'Cơ sở dữ liệu', faculty: 'Công nghệ thông tin', is_active: true },
  { id: 'INT1306', subject_code: 'INT1306', subject_name: 'Cấu trúc dữ liệu & Giải thuật', faculty: 'Công nghệ thông tin', is_active: true },
];

export const DEFAULT_MEETUP_LOCATIONS: MeetupLocationDoc[] = [
  { id: 'thu-vien-tang-2', location_name: 'Bàn tròn Thư viện Tầng 2', campus: 'Khuôn viên chính', landmark_description: 'Khu tự học nhóm cạnh quầy thủ thư', is_active: true },
  { id: 'sanh-nha-a', location_name: 'Sảnh Giảng đường Nhà A', campus: 'Khuôn viên chính', landmark_description: 'Ghế đá sảnh chính có camera an ninh', is_active: true },
  { id: 'nha-van-hoa-sv', location_name: 'Nhà Văn hóa Sinh viên', campus: 'Khuôn viên chính', landmark_description: 'Khu bàn sinh hoạt CLB tầng 1', is_active: true },
  { id: 'can-tin-trung-tam', location_name: 'Căn tin Trung tâm', campus: 'Khuôn viên chính', landmark_description: 'Dãy bàn gần cửa ra vào chính', is_active: true },
];

export const CONDITION_LABELS: Record<ConditionLevel, string> = {
  new_99: 'Mới 95–99%',
  used_good: 'Tốt (80–90%)',
  used_acceptable: 'Khá (60–75%, có ghi chú)',
};

export const BOOTSTRAP_ADMIN_EMAIL = 'viducthanhdat3@gmail.com';

export function isRootBootstrapAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === BOOTSTRAP_ADMIN_EMAIL;
}

export function normalizePhoneNumber(value: string): string {
  const phone = value.trim();
  if (!phone) return '';
  if (!/^\+?[\d\s()-]+$/.test(phone)) {
    throw new Error('Số điện thoại chỉ được chứa chữ số và ký tự +, dấu cách, dấu ngoặc hoặc dấu gạch ngang.');
  }
  const digits = phone.replace(/[^\d]/g, '');
  const normalized = phone.startsWith('+')
    ? `+${digits}`
    : digits.startsWith('0')
    ? `+84${digits.slice(1)}`
    : digits.startsWith('84')
    ? `+${digits}`
    : '';
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    throw new Error('Số điện thoại không hợp lệ. Hãy dùng định dạng quốc tế, ví dụ +84901234567.');
  }
  return normalized;
}

export function hasActiveManagerAccess(
  profile?: Pick<UserProfile, 'role' | 'status'> | null
): boolean {
  return Boolean(profile && profile.role === 'manager' && profile.status === 'active');
}

export function hasStaffAccess(
  profile?: Pick<UserProfile, 'role' | 'status'> | null
): boolean {
  return Boolean(
    profile &&
      ((profile.role === 'admin' && profile.status === 'active') || hasActiveManagerAccess(profile))
  );
}

export function hasSupportChatAccess(
  profile?: Pick<UserProfile, 'role' | 'status'> | null
): boolean {
  if (!profile || profile.status !== 'active') return false;
  return profile.role === 'admin' || profile.role === 'manager';
}

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin (Quản trị viên)',
  manager: 'Manager (Quản lý kiểm duyệt)',
  student: 'Sinh viên',
};

export const ROLE_SHORT_LABELS: Record<UserRole, string> = {
  admin: 'ADMIN',
  manager: 'MANAGER',
  student: 'SINH VIÊN',
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  admin: 'Toàn quyền hệ thống: quản lý tài khoản và role, kiểm duyệt bài, điểm tín nhiệm và toàn bộ hộp thư hỗ trợ.',
  manager: 'Quản lý nội dung và hồ sơ Sinh viên, đồng thời xử lý hộp thư hỗ trợ cùng Admin. Không được đổi role hoặc điều chỉnh điểm.',
  student: 'Thành viên sàn trao đổi: Đăng chia sẻ học liệu, tìm kiếm, đặt giữ chỗ 24–48h và chỉ xem phòng hỗ trợ cá nhân của chính mình.',
};

export const CATEGORY_LABELS: Record<string, string> = {
  'giao-trinh': 'Giáo trình',
  'thiet-bi': 'Thiết bị',
  'tai-lieu': 'Tài liệu',
  'khac': 'Khác',
  Textbook: 'Giáo trình',
  Equipment: 'Thiết bị',
  Note: 'Tài liệu',
  Other: 'Khác',
};

/**
 * Chuẩn hóa đọc dữ liệu User hỗ trợ tương thích ngược và đồng nhất giữa AuthContext & AdminDashboard
 */
export function normalizeUserDoc(
  uid: string,
  raw: any,
  fallback?: {
    email?: string | null;
    displayName?: string | null;
    phoneNumber?: string | null;
    photoURL?: string | null;
    emailVerified?: boolean;
  }
): UserProfile {
  const email = raw?.email ?? fallback?.email ?? '';
  const isDefaultAdmin =
    email.trim().toLowerCase() === BOOTSTRAP_ADMIN_EMAIL &&
    (raw?.role === 'admin' || Boolean(fallback?.emailVerified));
  const resolvedRole: UserRole =
    raw?.role === 'admin' || isDefaultAdmin
      ? 'admin'
      : raw?.role === 'manager'
      ? 'manager'
      : 'student';
  return {
    uid,
    student_id_code:
      raw?.student_id_code ||
      email?.split('@')[0]?.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12) ||
      'SV00000',
    email,
    full_name: raw?.full_name || raw?.displayName || fallback?.displayName || 'Sinh viên',
    phone_number: raw?.phone_number ?? raw?.phoneNumber ?? fallback?.phoneNumber ?? '',
    avatar_url: raw?.avatar_url ?? raw?.photoURL ?? fallback?.photoURL ?? '',
    role: resolvedRole,
    account_deleted: Boolean(raw?.account_deleted),
    is_blacklisted: Boolean(raw?.is_blacklisted),
    can_manage_support_chats:
      resolvedRole === 'admin'
        ? true
        : resolvedRole === 'manager' &&
          (raw?.status || 'active') === 'active' &&
          Boolean(raw?.can_manage_support_chats),
    current_trust_score:
      typeof raw?.current_trust_score === 'number'
        ? raw.current_trust_score
        : typeof raw?.trustScore === 'number'
        ? raw.trustScore
        : 100,
    status: raw?.status || 'active',
    suspended_until: raw?.suspended_until ?? null,
    hold_locked_until: raw?.hold_locked_until ?? null,
    last_trust_ref_id: raw?.last_trust_ref_id ?? null,
    created_at: raw?.created_at || raw?.createdAt || null,
    updated_at: raw?.updated_at || raw?.updatedAt || null,
  };
}

/**
 * Chuẩn hóa đọc dữ liệu Hold hỗ trợ tương thích ngược
 */
export function normalizeHoldDoc(id: string, raw: any): HoldDoc {
  const startRaw = raw.hold_start_time || raw.created_at || raw.createdAt;
  const expiresRaw = raw.hold_expires_at || raw.expiresAt;
  const durationHours =
    startRaw && expiresRaw
      ? Math.round((toDateSafe(expiresRaw).getTime() - toDateSafe(startRaw).getTime()) / 3600000) <= 25
        ? 24
        : 48
      : undefined;
  const itemPrice = typeof raw.item_price === 'number' ? raw.item_price : undefined;
  const itemType: ItemType | undefined =
    raw.item_type === 'sell' || (itemPrice !== undefined && itemPrice > 0)
      ? 'sell'
      : raw.item_type === 'gift' || itemPrice === 0
      ? 'gift'
      : undefined;

  return {
    id,
    item_id: raw.item_id || raw.itemId || '',
    item_title: raw.item_title || raw.itemTitle || 'Vật phẩm học tập',
    item_type: itemType,
    item_price: itemPrice,
    price_change: raw.price_change || undefined,
    primary_image: raw.primary_image || '',
    seller_id: raw.seller_id || raw.sellerId || '',
    seller_summary: raw.seller_summary || {
      full_name: raw.sellerName || 'Người đăng',
      phone_number: '',
    },
    requester_id: raw.requester_id || raw.requesterId || '',
    requester_summary: raw.requester_summary || {
      full_name: raw.requesterName || 'Người nhận',
      phone_number: '',
    },
    meetup_summary: raw.meetup_summary
      ? {
          meetup_id: raw.meetup_summary.meetup_id || id,
          location_id: raw.meetup_summary.location_id || '',
          location_name: raw.meetup_summary.location_name || 'Thư viện',
          proposed_time: raw.meetup_summary.proposed_time || startRaw,
          status: raw.meetup_summary.status || 'proposed',
          buyer_confirmed: Boolean(raw.meetup_summary.buyer_confirmed),
          note: raw.meetup_summary.note || '',
        }
      : {
          meetup_id: id,
          location_id: '',
          location_name: raw.meetupPoint || 'Thư viện',
          proposed_time: startRaw,
          status: 'proposed',
          buyer_confirmed: false,
          note: '',
        },
    hold_duration_hours: durationHours,
    hold_start_time: startRaw,
    hold_expires_at: expiresRaw,
    hold_status: raw.hold_status || (raw.status === 'completed' ? 'converted' : raw.status) || 'active',
    cancel_reason: raw.cancel_reason ?? null,
    last_chat_message_id: raw.last_chat_message_id || undefined,
    last_chat_message_sender_uid: raw.last_chat_message_sender_uid || undefined,
    last_chat_message_at: raw.last_chat_message_at ?? undefined,
    unread_by_requester:
      typeof raw.unread_by_requester === 'number' ? raw.unread_by_requester : undefined,
    unread_by_seller:
      typeof raw.unread_by_seller === 'number' ? raw.unread_by_seller : undefined,
    created_at: raw.created_at || raw.createdAt,
    updated_at: raw.updated_at || raw.created_at,
  };
}

/**
 * Chuẩn hóa đọc dữ liệu Item hỗ trợ tương thích ngược nếu có bản ghi cũ trên Firestore
 */
export function normalizeItemDoc(id: string, raw: any): ItemDoc {
  const legacyCatMap: Record<string, string> = {
    Textbook: 'giao-trinh',
    Equipment: 'thiet-bi',
    Note: 'tai-lieu',
    Other: 'khac',
  };
  const categoryId = raw.category_id || legacyCatMap[raw.category] || 'khac';
  const price = typeof raw.price === 'number' ? raw.price : 0;
  const primaryImage = raw.primary_image ?? raw.imageUrl ?? (Array.isArray(raw.image_urls) ? raw.image_urls[0] : '') ?? '';
  const legacyStatusMap: Record<string, ItemStatus> = {
    available: 'available',
    held: 'held',
    exchanged: 'completed',
    completed: 'completed',
    hidden: 'hidden',
  };

  return {
    id,
    seller_id: raw.seller_id || raw.sellerId || '',
    seller_summary: raw.seller_summary || {
      full_name: raw.sellerName || 'Sinh viên',
      trust_score: 100,
      avatar_url: '',
    },
    category_id: categoryId,
    subject_id: raw.subject_id ?? raw.subject ?? null,
    subject_name: raw.subject_name || raw.subject || raw.subject_id || 'Chưa phân môn',
    title: raw.title || '',
    description: raw.description || '',
    item_type: raw.item_type || (price === 0 ? 'gift' : 'sell'),
    price,
    condition_level: raw.condition_level || 'used_good',
    image_urls: Array.isArray(raw.image_urls) ? raw.image_urls : primaryImage ? [primaryImage] : [],
    primary_image: primaryImage,
    item_status: legacyStatusMap[raw.item_status || raw.status] || 'available',
    active_hold_id: raw.active_hold_id ?? null,
    moderation_status: raw.moderation_status || 'approved',
    reject_reason: raw.reject_reason ?? null,
    created_at: raw.created_at || raw.createdAt || null,
    updated_at: raw.updated_at || raw.updatedAt || null,
  };
}

export function toDateSafe(ts: any): Date {
  if (!ts) return new Date();
  if (ts instanceof Date) return ts;
  if (typeof ts.toDate === 'function') return ts.toDate();
  if (typeof ts.seconds === 'number') return new Date(ts.seconds * 1000);
  const parsed = new Date(ts);
  return isNaN(parsed.getTime()) ? new Date() : parsed;
}

export type SupportChatStatus = 'resolved' | 'needs_human';
export type SupportMessageSenderType = 'student' | 'bot' | 'staff';
export type SupportEscalationReason = 'unmatched' | 'human_requested' | 'restricted_scope';

export interface SupportMessageReplyPreview {
  message_id: string;
  sender_name: string;
}

export const DELETED_SUPPORT_MESSAGE_TEXT = 'Tin nhắn đã bị xóa';

export interface SupportChatDoc {
  id: string;
  student_id: string;
  student_name: string;
  student_email: string;
  student_code: string;
  student_trust_score: number;
  status: SupportChatStatus;
  resolved_by: 'bot' | 'staff' | null;
  last_handled_by_uid?: string | null;
  last_handled_by_name?: string | null;
  last_handled_by_role?: UserRole | null;
  escalation_reason?: SupportEscalationReason | null;
  last_unanswered_question?: string | null;
  last_message_text: string;
  last_message_sender: SupportMessageSenderType;
  last_message_id?: string | null;
  unread_by_staff: number;
  unread_by_student: number;
  thanks_acknowledged?: boolean;
  created_at: any;
  updated_at: any;
}

export interface SupportMessageDoc {
  id: string;
  chat_id: string;
  sender_type: SupportMessageSenderType;
  sender_uid: string | null;
  sender_name: string;
  sender_role: UserRole | 'bot';
  text: string;
  intent_id?: string | null;
  needs_human?: boolean;
  quick_replies?: string[];
  reply_to?: SupportMessageReplyPreview | null;
  is_deleted?: boolean;
  deleted_by?: string | null;
  deleted_at?: any;
  client_ts: number;
  created_at: any;
}

export function normalizeSupportChatDoc(id: string, raw: any): SupportChatDoc {
  return {
    id,
    student_id: raw?.student_id || id,
    student_name: raw?.student_name || 'Sinh viên',
    student_email: raw?.student_email || '',
    student_code: raw?.student_code || '',
    student_trust_score:
      typeof raw?.student_trust_score === 'number' ? raw.student_trust_score : 100,
    status: raw?.status === 'needs_human' ? 'needs_human' : 'resolved',
    resolved_by:
      raw?.resolved_by === 'bot' || raw?.resolved_by === 'staff' ? raw.resolved_by : null,
    last_handled_by_uid: raw?.last_handled_by_uid ?? null,
    last_handled_by_name: raw?.last_handled_by_name ?? null,
    last_handled_by_role: raw?.last_handled_by_role ?? null,
    escalation_reason: raw?.escalation_reason ?? null,
    last_unanswered_question: raw?.last_unanswered_question ?? null,
    last_message_text: raw?.last_message_text || '',
    last_message_id: typeof raw?.last_message_id === 'string' ? raw.last_message_id : null,
    last_message_sender:
      raw?.last_message_sender === 'student' ||
      raw?.last_message_sender === 'bot' ||
      raw?.last_message_sender === 'staff'
        ? raw.last_message_sender
        : 'bot',
    unread_by_staff: typeof raw?.unread_by_staff === 'number' ? raw.unread_by_staff : 0,
    unread_by_student: typeof raw?.unread_by_student === 'number' ? raw.unread_by_student : 0,
    created_at: raw?.created_at || null,
    updated_at: raw?.updated_at || raw?.created_at || null,
  };
}

export function normalizeSupportMessageDoc(id: string, raw: any): SupportMessageDoc {
  return {
    id,
    chat_id: raw?.chat_id || '',
    sender_type:
      raw?.sender_type === 'student' ||
      raw?.sender_type === 'bot' ||
      raw?.sender_type === 'staff'
        ? raw.sender_type
        : 'bot',
    sender_uid: raw?.sender_uid ?? null,
    sender_name: raw?.sender_name || 'Trợ lý UniExchange (Bot)',
    sender_role: raw?.sender_role || 'bot',
    text: raw?.text || '',
    intent_id: raw?.intent_id ?? null,
    needs_human: Boolean(raw?.needs_human),
    quick_replies: Array.isArray(raw?.quick_replies) ? raw.quick_replies : [],
    reply_to:
      raw?.reply_to &&
      typeof raw.reply_to.message_id === 'string' &&
      typeof raw.reply_to.sender_name === 'string'
        ? {
            message_id: raw.reply_to.message_id,
            sender_name: raw.reply_to.sender_name,
          }
        : null,
    is_deleted: Boolean(raw?.is_deleted),
    deleted_by: raw?.deleted_by ?? null,
    deleted_at: raw?.deleted_at ?? null,
    client_ts: typeof raw?.client_ts === 'number' ? raw.client_ts : 0,
    created_at: raw?.created_at || null,
  };
}
