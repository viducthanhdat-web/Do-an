import React, { useEffect, useState } from 'react';
import {
  collection,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { formatDistanceToNow } from 'date-fns';
import { vi } from 'date-fns/locale';
import { useAuth } from '../lib/FirebaseProvider';
import {
  adjustTrustScoreByAdmin,
  moderateItemWithBatch,
  setStudentAccountStatusByManager,
  setUserAccountStatusByAdmin,
  setUserRoleByAdmin,
  toggleCatalogActiveByAdmin,
  updateStudentAccountByManager,
} from '../lib/exchangeService';
import {
  CATEGORY_LABELS,
  CategoryDoc,
  hasActiveManagerAccess,
  hasStaffAccess,
  hasSupportChatAccess,
  isRootBootstrapAdminEmail,
  ItemDoc,
  ItemReportDoc,
  ItemReportReason,
  MeetupLocationDoc,
  normalizeItemDoc,
  normalizePhoneNumber,
  normalizeUserDoc,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  ROLE_SHORT_LABELS,
  SubjectDoc,
  toDateSafe,
  UserProfile,
  UserRole,
  UserStatus,
} from '../types/schema';
import {
  ShieldCheck,
  CheckCircle2,
  XCircle,
  BookOpen,
  MapPin,
  Plus,
  AlertTriangle,
  EyeOff,
  Unlock,
  Layers,
  AlertCircle,
  Headset,
  MessageCircle,
  Users,
  Search,
  Save,
  Flag,
} from 'lucide-react';
import { cn, formatUserError, logFirestoreError, OperationType, toSlugVi } from '../lib/utils';
import { Messages } from './Messages';
import { Pagination } from './Pagination';
import { usePagination } from '../lib/usePagination';

const USER_STATUS_LABELS: Record<UserStatus, string> = {
  active: 'Đang hoạt động',
  suspended: 'Cấm 7 ngày',
  banned: 'Cấm vĩnh viễn',
};

const ITEM_REPORT_REASON_LABELS: Record<ItemReportReason, string> = {
  incorrect_info: 'Thông tin sai lệch',
  spam: 'Spam / quảng cáo',
  prohibited: 'Vật phẩm không phù hợp',
  suspicious: 'Nghi ngờ lừa đảo',
  other: 'Lý do khác',
};

function formatAccountActionError(error: unknown, fallback: string): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const message = error instanceof Error ? error.message : '';

  if (code === 'permission-denied' || message.includes('Missing or insufficient permissions')) {
    return 'Firebase từ chối thao tác. Hãy kiểm tra tài khoản có quyền Admin; nếu đúng, triển khai Firestore Rules mới bằng `firebase deploy --only firestore:rules` rồi tải lại trang.';
  }
  return formatUserError(error, fallback);
}

export const AdminDashboard: React.FC = () => {
  const { user, profile } = useAuth();
  const [subTab, setSubTab] = useState<
    'moderation' | 'reports' | 'catalog' | 'support' | 'users'
  >('moderation');
  const [moderationView, setModerationView] = useState<'pending' | 'history'>('pending');
  const [reportView, setReportView] = useState<'open' | 'closed'>('open');
  const [items, setItems] = useState<ItemDoc[]>([]);
  const [reports, setReports] = useState<ItemReportDoc[]>([]);
  const [categories, setCategories] = useState<CategoryDoc[]>([]);
  const [subjects, setSubjects] = useState<SubjectDoc[]>([]);
  const [locations, setLocations] = useState<MeetupLocationDoc[]>([]);
  const [usersList, setUsersList] = useState<UserProfile[]>([]);
  const [needsHumanSupportCount, setNeedsHumanSupportCount] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [feedbackMsg, setFeedbackMsg] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<UserRole | 'all'>('all');
  const [userStatusFilter, setUserStatusFilter] = useState<UserStatus>('active');
  const [userDrafts, setUserDrafts] = useState<
    Record<string, { full_name: string; phone_number: string }>
  >({});
  // Add Subject Form
  const [subCode, setSubCode] = useState('');
  const [subName, setSubName] = useState('');
  const [faculty, setFaculty] = useState('Công nghệ thông tin');

  // Add Location Form
  const [locName, setLocName] = useState('');
  const [campus, setCampus] = useState('Khuôn viên chính');
  const [landmark, setLandmark] = useState('');

  const pendingItems = items.filter((item) => item.moderation_status === 'pending');
  const reviewedItems = items.filter((item) => item.moderation_status !== 'pending');
  const moderationItems = moderationView === 'pending' ? pendingItems : reviewedItems;
  const moderationPagination = usePagination(moderationItems, 6);
  const openReports = reports
    .filter((report) => report.status === 'open')
    .sort((a, b) => toDateSafe(b.created_at).getTime() - toDateSafe(a.created_at).getTime());
  const closedReports = reports
    .filter((report) => report.status !== 'open')
    .sort((a, b) => toDateSafe(b.updated_at).getTime() - toDateSafe(a.updated_at).getTime());
  const reportPagination = usePagination(reportView === 'open' ? openReports : closedReports, 6);

  const isAdmin = Boolean(profile && profile.role === 'admin' && profile.status === 'active');
  const isManager = hasActiveManagerAccess(profile);
  const isStaff = hasStaffAccess(profile);
  const canManageSupport = hasSupportChatAccess(profile);
  const userCounts = {
    student: usersList.filter((u) => u.role === 'student').length,
    manager: usersList.filter((u) => u.role === 'manager').length,
    admin: usersList.filter((u) => u.role === 'admin').length,
  };
  const matchingUsers = usersList.filter((u) => {
    if (userRoleFilter !== 'all' && u.role !== userRoleFilter) return false;
    const keyword = userSearch.trim().toLowerCase();
    return !keyword ||
      u.full_name.toLowerCase().includes(keyword) ||
      u.email.toLowerCase().includes(keyword) ||
      u.phone_number.toLowerCase().includes(keyword) ||
      u.student_id_code.toLowerCase().includes(keyword);
  });
  const filteredUsers = matchingUsers.filter((u) => u.status === userStatusFilter);
  const userStatusCounts = {
    active: matchingUsers.filter((u) => u.status === 'active').length,
    suspended: matchingUsers.filter((u) => u.status === 'suspended').length,
    banned: matchingUsers.filter((u) => u.status === 'banned').length,
  };
  const userPagination = usePagination(filteredUsers, 6);

  const changeUserRoleFilter = (role: UserRole | 'all') => {
    setUserRoleFilter(role);
    userPagination.setCurrentPage(1);
  };
  const changeUserStatusFilter = (status: UserStatus) => {
    setUserStatusFilter(status);
    userPagination.setCurrentPage(1);
  };

  useEffect(() => {
    if (!isStaff && subTab === 'users') {
      setSubTab('moderation');
    }
    if (!canManageSupport && subTab === 'support') {
      setSubTab('moderation');
    }
  }, [isAdmin, isStaff, canManageSupport, subTab]);

  useEffect(() => {
    if (!isStaff) return;

    const unsubItems = onSnapshot(
      collection(db, 'items'),
      (snap) => {
        const list: ItemDoc[] = [];
        snap.forEach((d) => list.push(normalizeItemDoc(d.id, d.data())));
        list.sort((a, b) => toDateSafe(b.created_at).getTime() - toDateSafe(a.created_at).getTime());
        setItems(list);
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, 'items');
        setErrorMsg(formatUserError(err, 'Không thể tải danh sách bài đăng.'));
      }
    );

    const unsubCat = onSnapshot(
      collection(db, 'categories'),
      (snap) => {
        const list: CategoryDoc[] = [];
        snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<CategoryDoc, 'id'>) }));
        list.sort((a, b) => (a.display_order ?? 99) - (b.display_order ?? 99));
        setCategories(list);
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, 'categories');
      }
    );

    const unsubSub = onSnapshot(
      collection(db, 'subjects'),
      (snap) => {
        const list: SubjectDoc[] = [];
        snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<SubjectDoc, 'id'>) }));
        setSubjects(list);
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, 'subjects');
      }
    );

    const unsubLoc = onSnapshot(
      collection(db, 'meetup_locations'),
      (snap) => {
        const list: MeetupLocationDoc[] = [];
        snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<MeetupLocationDoc, 'id'>) }));
        setLocations(list);
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, 'meetup_locations');
      }
    );

    const unsubReports = onSnapshot(
      collection(db, 'item_reports'),
      (snap) => {
        setReports(
          snap.docs.map((reportDoc) => ({
            id: reportDoc.id,
            ...(reportDoc.data() as Omit<ItemReportDoc, 'id'>),
          }))
        );
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, 'item_reports');
        setErrorMsg(formatUserError(err, 'Không thể tải hàng đợi báo cáo bài đăng.'));
      }
    );

    let unsubSupport: (() => void) | null = null;
    let unsubUsers: (() => void) | null = null;
    if (isAdmin) {
      unsubUsers = onSnapshot(
        collection(db, 'users'),
        (snap) => {
          const list = snap.docs
            .map((d) => normalizeUserDoc(d.id, d.data()))
            .filter((u) => !u.account_deleted)
            .sort((a, b) => a.full_name.localeCompare(b.full_name, 'vi'));
          setUsersList(list);
        },
        (err) => {
          logFirestoreError(err, OperationType.LIST, 'users');
          setErrorMsg(formatUserError(err, 'Không thể tải danh sách tài khoản.'));
        }
      );
    } else if (isManager) {
      unsubUsers = onSnapshot(
        query(collection(db, 'users'), where('role', '==', 'student')),
        (snap) => {
          const list = snap.docs
            .map((d) => normalizeUserDoc(d.id, d.data()))
            .filter((u) => !u.account_deleted)
            .sort((a, b) => a.full_name.localeCompare(b.full_name, 'vi'));
          setUsersList(list);
        },
        (err) => {
          logFirestoreError(err, OperationType.LIST, 'users');
          setErrorMsg(formatUserError(err, 'Không thể tải danh sách Sinh viên.'));
        }
      );
    }
    if (canManageSupport) {
      unsubSupport = onSnapshot(
        query(collection(db, 'support_chats'), where('status', '==', 'needs_human')),
        (snap) => setNeedsHumanSupportCount(snap.size),
        (err) => logFirestoreError(err, OperationType.LIST, 'support_chats')
      );
    } else {
      setNeedsHumanSupportCount(0);
    }

    return () => {
      unsubItems();
      unsubCat();
      unsubSub();
      unsubLoc();
      unsubReports();
      if (unsubUsers) unsubUsers();
      if (unsubSupport) unsubSupport();
    };
  }, [isStaff, isAdmin, isManager, canManageSupport]);

  if (!isStaff) {
    return (
      <div className="bg-white border border-slate-200 rounded-3xl p-16 text-center">
        <p className="text-red-600 font-bold">Khu vực chỉ dành cho Quản trị viên (Admin) hoặc Quản lý kiểm duyệt (Manager).</p>
      </div>
    );
  }

  const handleSaveStudent = async (target: UserProfile) => {
    if (!profile || !user) return;
    const draft = userDrafts[target.uid] || {
      full_name: target.full_name,
      phone_number: target.phone_number,
    };
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`save-user-${target.uid}`);
    try {
      if (profile.role === 'manager') {
        await updateStudentAccountByManager(target.uid, profile, draft.full_name, draft.phone_number);
      } else {
        await updateDoc(doc(db, 'users', target.uid), {
          full_name: draft.full_name.trim(),
          phone_number: normalizePhoneNumber(draft.phone_number),
          updated_at: serverTimestamp(),
        });
      }
      setFeedbackMsg(`Đã cập nhật tài khoản ${target.full_name}.`);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể cập nhật tài khoản.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateAccountStatus = async (
    target: UserProfile,
    status: 'active' | 'suspended' | 'banned'
  ) => {
    if (!user || !profile) return;
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`status-${target.uid}`);
    try {
      if (profile.role === 'manager') {
        await setStudentAccountStatusByManager(
          target.uid,
          status === 'banned' ? 'suspended' : status,
          profile
        );
      } else {
        await setUserAccountStatusByAdmin(target.uid, status, user.uid);
      }
      setFeedbackMsg(`Đã cập nhật trạng thái tài khoản ${target.full_name}.`);
    } catch (err) {
      logFirestoreError(err, OperationType.UPDATE, `users/${target.uid}`);
      setErrorMsg(formatAccountActionError(err, 'Không thể cập nhật trạng thái tài khoản.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleChangeRole = async (target: UserProfile, role: UserRole) => {
    if (!user) return;
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`role-${target.uid}`);
    try {
      await setUserRoleByAdmin(target.uid, role, user.uid);
      setFeedbackMsg(`Đã đổi chức vụ tài khoản ${target.full_name} thành ${ROLE_LABELS[role]}.`);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể thay đổi chức vụ tài khoản.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAdjustTrustScore = async (target: UserProfile) => {
    const rawDelta = window.prompt(
      `Nhập số điểm cần cộng hoặc trừ cho ${target.full_name} (số dương để cộng, số âm để trừ; mỗi lần tối đa ±100, tổng điểm từ 0 đến 200):`,
      '5'
    );
    if (rawDelta === null) return;
    const delta = Number(rawDelta);
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100) {
      setErrorMsg('Điểm điều chỉnh phải là số nguyên từ -100 đến 100, không được bằng 0.');
      return;
    }
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`trust-${target.uid}`);
    try {
      await adjustTrustScoreByAdmin(
        target.uid,
        delta,
        'ADMIN_ADJUST',
        `Admin điều chỉnh ${delta > 0 ? '+' : ''}${delta} điểm tín nhiệm`
      );
      const newScore = Math.max(0, Math.min(200, target.current_trust_score + delta));
      setFeedbackMsg(
        newScore < 50 && delta < 0 && target.status !== 'banned'
          ? `Đã điều chỉnh điểm cho ${target.full_name}; tài khoản bị cấm 7 ngày và chuyển sang mục Cấm 7 ngày.`
          : `Đã điều chỉnh điểm tín nhiệm cho ${target.full_name}.`
      );
    } catch (err) {
      logFirestoreError(err, OperationType.UPDATE, `users/${target.uid}`);
      setErrorMsg(formatAccountActionError(err, 'Không thể điều chỉnh điểm tín nhiệm.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleModerate = async (item: ItemDoc, action: 'approve' | 'reject' | 'hide') => {
    if (!user) return;
    let reason = 'Đạt chuẩn học liệu trường học';
    if (action === 'reject') {
      const input = window.prompt(
        'Nhập lý do từ chối bài đăng để sinh viên chỉnh sửa:',
        'Nội dung/hình ảnh chưa rõ ràng'
      );
      if (input === null) return;
      reason = input;
    } else if (action === 'hide') {
      const input = window.prompt(
        'Nhập lý do ẩn bài đăng vi phạm:',
        'Bài đăng vi phạm nội quy trao đổi hoặc giá không phù hợp'
      );
      if (input === null) return;
      reason = input;
    }
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`mod-${item.id}`);
    try {
      await moderateItemWithBatch(item.id, user.uid, action, reason);
      setFeedbackMsg(
        action === 'approve'
          ? `Đã duyệt bài "${item.title}".`
          : action === 'reject'
          ? `Đã từ chối bài "${item.title}".`
          : `Đã ẩn bài "${item.title}".`
      );
    } catch (err: unknown) {
      setErrorMsg(formatUserError(err, 'Không thể xử lý kiểm duyệt bài đăng.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateReport = async (
    report: ItemReportDoc,
    status: 'resolved' | 'dismissed'
  ) => {
    if (!user || report.status !== 'open') return;
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`report-${report.id}`);
    try {
      await updateDoc(doc(db, 'item_reports', report.id), {
        status,
        resolved_by_uid: user.uid,
        resolution_note: '',
        updated_at: serverTimestamp(),
      });
      setFeedbackMsg(status === 'resolved' ? 'Đã đánh dấu báo cáo là đã xử lý.' : 'Đã bỏ qua báo cáo.');
    } catch (err) {
      logFirestoreError(err, OperationType.UPDATE, `item_reports/${report.id}`);
      setErrorMsg(formatUserError(err, 'Không thể cập nhật trạng thái báo cáo.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = subCode.trim().toUpperCase();
    if (!code || !subName.trim()) return;
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey('add-subject');
    try {
      await setDoc(doc(db, 'subjects', code), {
        subject_code: code,
        subject_name: subName.trim(),
        faculty: faculty.trim(),
        is_active: true,
      });
      setSubCode('');
      setSubName('');
      setFeedbackMsg(`Đã thêm học phần ${code}.`);
    } catch (err: unknown) {
      setErrorMsg(formatUserError(err, 'Không thể thêm môn học mới.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!locName.trim()) return;
    const slug = toSlugVi(locName) || `loc-${Date.now()}`;
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey('add-location');
    try {
      await setDoc(doc(db, 'meetup_locations', slug), {
        location_name: locName.trim(),
        campus: campus.trim(),
        landmark_description: landmark.trim(),
        is_active: true,
      });
      setLocName('');
      setLandmark('');
      setFeedbackMsg(`Đã thêm điểm hẹn "${locName.trim()}".`);
    } catch (err: unknown) {
      setErrorMsg(formatUserError(err, 'Không thể thêm điểm hẹn mới.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleCatalogActive = async (
    col: 'categories' | 'subjects' | 'meetup_locations',
    id: string,
    currentActive: boolean
  ) => {
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`${col}-${id}`);
    try {
      await toggleCatalogActiveByAdmin(col, id, !currentActive);
      setFeedbackMsg(`Đã ${currentActive ? 'vô hiệu hóa' : 'kích hoạt lại'} mục ${id}.`);
    } catch (err: unknown) {
      setErrorMsg(formatUserError(err, 'Không thể cập nhật trạng thái danh mục.'));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3 flex-wrap">
            <h2 className="text-3xl font-black text-slate-900 flex items-center gap-3">
              <ShieldCheck className={isAdmin ? 'text-rose-600' : 'text-indigo-600'} size={32} />
              {isAdmin ? 'Bảng Điều Khiển Quản Trị Hệ Thống' : 'Bảng Điều Khiển Kiểm Duyệt Nội Dung'}
            </h2>
            <span
              className={cn(
                'px-3 py-1 rounded-full text-xs font-black uppercase',
                isAdmin ? 'bg-rose-100 text-rose-700' : 'bg-indigo-100 text-indigo-700'
              )}
            >
              Chức vụ của bạn: {profile ? ROLE_LABELS[profile.role] : ''}
            </span>
          </div>
          <p className="text-sm text-slate-500 font-medium mt-1">
            {profile ? ROLE_DESCRIPTIONS[profile.role] : ''}
          </p>
        </div>

      </div>

      {/* Feedback / Errors */}
      {errorMsg && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-2xl flex items-start gap-2.5 text-red-700 text-sm font-semibold">
          <AlertCircle size={18} className="shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}
      {feedbackMsg && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-start gap-2.5 text-emerald-800 text-sm font-semibold">
          <CheckCircle2 size={18} className="shrink-0 mt-0.5 text-emerald-600" />
          <span>{feedbackMsg}</span>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 p-1.5 bg-slate-200/60 rounded-2xl w-fit">
        <button
          onClick={() => setSubTab('moderation')}
          className={cn(
            'px-5 py-2.5 rounded-xl text-xs font-bold transition-all',
            subTab === 'moderation' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          )}
        >
          Duyệt bài đăng ({pendingItems.length} chờ duyệt)
        </button>
        <button
          onClick={() => setSubTab('reports')}
          className={cn(
            'px-5 py-2.5 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5',
            subTab === 'reports' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          )}
        >
          <Flag size={14} />
          Báo cáo ({openReports.length})
        </button>
        <button
          onClick={() => setSubTab('catalog')}
          className={cn(
            'px-5 py-2.5 rounded-xl text-xs font-bold transition-all',
            subTab === 'catalog' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          )}
        >
          Danh mục, Môn học &amp; Điểm hẹn ({categories.length + subjects.length + locations.length})
        </button>
        {canManageSupport && (
          <button
            onClick={() => setSubTab('support')}
            className={cn(
              'px-5 py-2.5 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5',
              subTab === 'support' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            )}
          >
            <Headset size={14} />
            Hộp thư Hỗ trợ &amp; Chatbot
            {needsHumanSupportCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-white text-[10px] font-black leading-none">
                {needsHumanSupportCount}
              </span>
            )}
          </button>
        )}
        {isStaff && (
          <button
            onClick={() => setSubTab('users')}
            className={cn(
              'px-5 py-2.5 rounded-xl text-xs font-bold transition-all',
              subTab === 'users' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            )}
          >
            {isAdmin ? 'Quản lý tài khoản & Phân quyền' : 'Quản lý Sinh viên'} ({usersList.length})
          </button>
        )}
      </div>

      {/* TAB 1: MODERATION */}
      {subTab === 'moderation' && (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="inline-flex w-fit rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setModerationView('pending')}
                aria-pressed={moderationView === 'pending'}
                className={cn(
                  'rounded-lg px-4 py-2 text-sm font-bold transition',
                  moderationView === 'pending'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                )}
              >
                Chờ duyệt ({pendingItems.length})
              </button>
              <button
                type="button"
                onClick={() => setModerationView('history')}
                aria-pressed={moderationView === 'history'}
                className={cn(
                  'rounded-lg px-4 py-2 text-sm font-bold transition',
                  moderationView === 'history'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                )}
              >
                Lịch sử ({reviewedItems.length})
              </button>
            </div>
            {moderationView === 'history' && (
              <p className="text-xs text-slate-500">Gồm bài đã duyệt và bài bị từ chối.</p>
            )}
          </div>

          {moderationItems.length > 0 ? (
            moderationPagination.pageItems.map((item) => (
              <div
                key={item.id}
                className="bg-white border border-slate-200 rounded-3xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={cn(
                        'px-2.5 py-0.5 rounded-md text-[10px] font-black uppercase',
                        item.moderation_status === 'pending'
                          ? 'bg-amber-100 text-amber-800'
                          : item.moderation_status === 'approved'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-red-100 text-red-800'
                      )}
                    >
                      {item.moderation_status}
                    </span>
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-slate-100 text-slate-600">
                      {item.item_status}
                    </span>
                    <h3 className="font-bold text-slate-900 text-lg">{item.title}</h3>
                    <span className="text-xs font-black text-emerald-700">
                      ({item.price === 0 ? 'Tặng 0đ' : `${item.price.toLocaleString('vi-VN')}đ`})
                    </span>
                  </div>
                  <p className="text-sm text-slate-600">{item.description}</p>
                  <p className="text-xs text-slate-400 font-semibold">
                    Người đăng: {item.seller_summary.full_name} · {CATEGORY_LABELS[item.category_id]} ·{' '}
                    {item.subject_name || item.subject_id}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {item.item_status === 'held' ? (
                    <span className="px-3.5 py-2 bg-amber-50 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold">
                      Đang được sinh viên giữ chỗ (khóa kiểm duyệt)
                    </span>
                  ) : (
                    <>
                      {(item.moderation_status !== 'approved' || item.item_status === 'hidden') &&
                        item.item_status !== 'completed' && (
                          <button
                            disabled={busyKey === `mod-${item.id}`}
                            onClick={() => handleModerate(item, 'approve')}
                            className="px-4 py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-bold hover:bg-emerald-700 flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <CheckCircle2 size={15} /> Duyệt đăng
                          </button>
                        )}
                      {item.moderation_status !== 'rejected' && item.item_status !== 'completed' && (
                        <button
                          disabled={busyKey === `mod-${item.id}`}
                          onClick={() => handleModerate(item, 'reject')}
                          className="px-4 py-2.5 bg-red-50 text-red-600 rounded-xl text-xs font-bold hover:bg-red-100 flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <XCircle size={15} /> Từ chối
                        </button>
                      )}
                      {item.moderation_status === 'approved' && item.item_status === 'available' && (
                        <button
                          disabled={busyKey === `mod-${item.id}`}
                          onClick={() => handleModerate(item, 'hide')}
                          className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-xl text-xs font-bold hover:bg-slate-200 flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <EyeOff size={15} /> Ẩn bài
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))
          ) : (
            <div className="bg-white border border-slate-200 rounded-3xl p-12 text-center text-slate-400 font-bold">
              {moderationView === 'pending'
                ? 'Không có bài đăng đang chờ duyệt.'
                : 'Chưa có bài đăng trong lịch sử kiểm duyệt.'}
            </div>
          )}
          <Pagination
            totalItems={moderationItems.length}
            currentPage={moderationPagination.currentPage}
            onPageChange={moderationPagination.setCurrentPage}
            pageSize={6}
          />
        </div>
      )}

      {subTab === 'reports' && (
        <section className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-xl font-black text-slate-900">Báo cáo bài đăng</h3>
              <p className="mt-1 text-sm text-slate-500">
                Báo cáo được gửi bởi sinh viên; Admin và Manager cùng xem, xử lý hoặc bỏ qua.
              </p>
            </div>
            <div className="inline-flex w-fit rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setReportView('open');
                  reportPagination.setCurrentPage(1);
                }}
                aria-pressed={reportView === 'open'}
                className={cn(
                  'rounded-lg px-3 py-2 text-xs font-bold transition',
                  reportView === 'open' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
                )}
              >
                Chờ xử lý ({openReports.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setReportView('closed');
                  reportPagination.setCurrentPage(1);
                }}
                aria-pressed={reportView === 'closed'}
                className={cn(
                  'rounded-lg px-3 py-2 text-xs font-bold transition',
                  reportView === 'closed' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
                )}
              >
                Đã xử lý ({closedReports.length})
              </button>
            </div>
          </div>

          {reportPagination.pageItems.length > 0 ? (
            <div className="space-y-3">
              {reportPagination.pageItems.map((report) => (
                <article key={report.id} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={cn(
                          'rounded-full px-2.5 py-1 text-[10px] font-black uppercase',
                          report.status === 'open'
                            ? 'bg-amber-100 text-amber-800'
                            : report.status === 'resolved'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-100 text-slate-600'
                        )}>
                          {report.status === 'open' ? 'Chờ xử lý' : report.status === 'resolved' ? 'Đã xử lý' : 'Đã bỏ qua'}
                        </span>
                        <span className="rounded-full bg-rose-50 px-2.5 py-1 text-[10px] font-bold text-rose-700">
                          {ITEM_REPORT_REASON_LABELS[report.reason]}
                        </span>
                        <span className="text-xs text-slate-400">
                          {formatDistanceToNow(toDateSafe(report.created_at), { addSuffix: true, locale: vi })}
                        </span>
                      </div>
                      <h4 className="font-bold text-slate-900">{report.item_title}</h4>
                      <p className="text-xs text-slate-500">Người báo cáo: {report.reporter_name}</p>
                      {report.details && <p className="text-sm leading-relaxed text-slate-700">{report.details}</p>}
                    </div>
                    {report.status === 'open' && (
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busyKey === `report-${report.id}`}
                          onClick={() => void handleUpdateReport(report, 'resolved')}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          <CheckCircle2 size={14} /> Đã xử lý
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === `report-${report.id}`}
                          onClick={() => void handleUpdateReport(report, 'dismissed')}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          <XCircle size={14} /> Bỏ qua
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              ))}
              <Pagination
                totalItems={(reportView === 'open' ? openReports : closedReports).length}
                currentPage={reportPagination.currentPage}
                onPageChange={reportPagination.setCurrentPage}
                pageSize={6}
              />
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-12 text-center text-sm font-medium text-slate-500">
              {reportView === 'open' ? 'Chưa có báo cáo nào cần xử lý.' : 'Chưa có báo cáo đã xử lý.'}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: MASTER DATA (CATEGORIES, SUBJECTS & MEETUP LOCATIONS) */}
      {subTab === 'catalog' && (
        <div className="space-y-8">
          <div className="bg-white border border-slate-200 rounded-3xl p-6 space-y-4">
            <h3 className="font-black text-slate-900 flex items-center gap-2">
              <Layers size={18} /> Danh mục Vật phẩm (`categories`)
            </h3>
            {categories.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                {categories.map((cat) => (
                  <div
                    key={cat.id}
                    className="p-3.5 rounded-2xl border border-slate-200 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 text-sm truncate">{cat.category_name}</p>
                      <p className="text-[11px] text-slate-400 truncate">{cat.description}</p>
                    </div>
                    <button
                      disabled={busyKey === `categories-${cat.id}`}
                      onClick={() => handleToggleCatalogActive('categories', cat.id, cat.is_active)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-[11px] font-black shrink-0',
                        cat.is_active
                          ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200'
                          : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                      )}
                    >
                      {cat.is_active ? 'Đang bật' : 'Đã tắt'}
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 font-semibold">
                Chưa có danh mục nào được cấu hình.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <div className="bg-white border border-slate-200 rounded-3xl p-6 space-y-5">
              <h3 className="font-black text-slate-900 flex items-center gap-2">
                <BookOpen size={18} /> Danh mục Môn học (`subjects`)
              </h3>
              <form onSubmit={handleAddSubject} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  required
                  maxLength={50}
                  placeholder="Mã môn (INT1340)"
                  value={subCode}
                  onChange={(e) => setSubCode(e.target.value)}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase"
                />
                <input
                  required
                  maxLength={200}
                  placeholder="Tên học phần"
                  value={subName}
                  onChange={(e) => setSubName(e.target.value)}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold"
                />
                <button
                  disabled={busyKey === 'add-subject'}
                  type="submit"
                  className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1"
                >
                  <Plus size={14} /> Thêm môn
                </button>
              </form>
              <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                {subjects.map((s) => (
                  <div key={s.id} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                    <div className="min-w-0">
                      <span className="font-bold text-slate-800">
                        {s.subject_code} — {s.subject_name}
                      </span>
                      <p className="text-xs text-slate-400 font-semibold">{s.faculty}</p>
                    </div>
                    <button
                      disabled={busyKey === `subjects-${s.id}`}
                      onClick={() => handleToggleCatalogActive('subjects', s.id, s.is_active)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-[11px] font-black shrink-0',
                        s.is_active
                          ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200'
                          : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                      )}
                    >
                      {s.is_active ? 'Đang bật' : 'Đã tắt'}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-3xl p-6 space-y-5">
              <h3 className="font-black text-slate-900 flex items-center gap-2">
                <MapPin size={18} /> Điểm hẹn An toàn (`meetup_locations`)
              </h3>
              <form onSubmit={handleAddLocation} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  required
                  maxLength={200}
                  placeholder="Tên điểm hẹn"
                  value={locName}
                  onChange={(e) => setLocName(e.target.value)}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold"
                />
                <input
                  maxLength={500}
                  placeholder="Mô tả cột mốc"
                  value={landmark}
                  onChange={(e) => setLandmark(e.target.value)}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium"
                />
                <button
                  disabled={busyKey === 'add-location'}
                  type="submit"
                  className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1"
                >
                  <Plus size={14} /> Thêm điểm
                </button>
              </form>
              <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                {locations.map((l) => (
                  <div key={l.id} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-800">{l.location_name}</p>
                      <p className="text-xs text-slate-400">{l.landmark_description}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-emerald-600 font-bold">{l.campus}</span>
                      <button
                        disabled={busyKey === `meetup_locations-${l.id}`}
                        onClick={() => handleToggleCatalogActive('meetup_locations', l.id, l.is_active)}
                        className={cn(
                          'px-2.5 py-1 rounded-lg text-[11px] font-black',
                          l.is_active
                            ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200'
                            : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                        )}
                      >
                        {l.is_active ? 'Đang bật' : 'Đã tắt'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2.5: SUPPORT CHAT DESK (ADMIN & AUTHORIZED MANAGER ONLY) */}
      {canManageSupport && subTab === 'support' && (
        <div className="space-y-3">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                <MessageCircle size={18} />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-900">
                  Trung tâm xử lý cuộc trò chuyện Chatbot &amp; Sinh viên
                </p>
                <p className="text-xs text-slate-500">
                  {isAdmin
                    ? 'Admin có toàn quyền xem tất cả hội thoại và ủy quyền/thu hồi quyền xem cho từng Manager ở tab Phân quyền.'
                    : 'Bạn đang truy cập hộp thư này theo ủy quyền của Admin. Hãy giữ bí mật nội dung trao đổi của sinh viên.'}
                </p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
              {needsHumanSupportCount} hội thoại cần người hỗ trợ
            </span>
          </div>

          <Messages embeddedInDashboard />
        </div>
      )}

      {isStaff && subTab === 'users' && (
        <div className="space-y-6">
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(['student', 'manager', 'admin'] as UserRole[])
              .filter((role) => isAdmin || role === 'student')
              .map((role) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => changeUserRoleFilter(isAdmin ? role : 'student')}
                  className={cn(
                    'bg-white border rounded-2xl p-4 text-left transition',
                    userRoleFilter === role || (!isAdmin && role === 'student')
                      ? 'border-indigo-400 ring-2 ring-indigo-100'
                      : 'border-slate-200'
                  )}
                >
                  <p className="text-xs text-slate-500 font-semibold">{ROLE_LABELS[role]}</p>
                  <p className="text-2xl font-black text-slate-900 mt-1">
                    {isAdmin ? userCounts[role] : usersList.length}
                  </p>
                </button>
              ))}
            {isAdmin && (
              <button
                type="button"
                onClick={() => changeUserRoleFilter('all')}
                className={cn(
                  'bg-white border rounded-2xl p-4 text-left transition',
                  userRoleFilter === 'all' ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-slate-200'
                )}
              >
                <p className="text-xs text-slate-500 font-semibold">Tất cả tài khoản</p>
                <p className="text-2xl font-black text-slate-900 mt-1">{usersList.length}</p>
              </button>
            )}
          </section>

          {isAdmin && (
            <p className="text-xs text-slate-500">
              Điểm tín nhiệm từ 0 đến 200; mỗi lần điều chỉnh tối đa ±100. Dưới 50 điểm, tài khoản tự bị cấm 7 ngày.
              Hết hạn sẽ hoạt động lại, nhưng vẫn không thể đặt giữ chỗ khi điểm dưới 50.
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="tablist" aria-label="Lọc trạng thái tài khoản">
            {(['active', 'suspended', 'banned'] as UserStatus[]).map((status) => (
              <button
                key={status}
                type="button"
                role="tab"
                aria-selected={userStatusFilter === status}
                onClick={() => changeUserStatusFilter(status)}
                className={cn(
                  'flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition',
                  userStatusFilter === status
                    ? 'border-indigo-400 bg-indigo-50 ring-2 ring-indigo-100'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                )}
              >
                <span className="text-sm font-bold text-slate-700">{USER_STATUS_LABELS[status]}</span>
                <span className="text-lg font-black text-slate-900">{userStatusCounts[status]}</span>
              </button>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <label className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={userSearch}
                onChange={(e) => {
                  setUserSearch(e.target.value);
                  userPagination.setCurrentPage(1);
                }}
                placeholder="Tìm theo tên, email, mã SV hoặc số điện thoại"
                className="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-200 rounded-xl text-sm"
              />
            </label>
          </div>

          <div className="space-y-3">
            {filteredUsers.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-500">
                <Users size={24} className="mx-auto mb-2 text-slate-300" />
                Không có tài khoản {USER_STATUS_LABELS[userStatusFilter].toLowerCase()} phù hợp.
              </div>
            ) : (
              userPagination.pageItems.map((target) => {
                const isProtected =
                  target.uid === user?.uid || isRootBootstrapAdminEmail(target.email);
                const draft = userDrafts[target.uid] || {
                  full_name: target.full_name,
                  phone_number: target.phone_number,
                };
                return (
                  <article
                    key={target.uid}
                    className="bg-white border border-slate-200 rounded-2xl p-4 md:p-5 space-y-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-bold text-slate-900">{target.full_name}</p>
                        <p className="text-xs text-slate-500">{target.email} · {target.student_id_code}</p>
                        {isAdmin && (
                          <p className="text-xs text-slate-500 mt-1">
                            Điểm tín nhiệm: <strong>{target.current_trust_score}</strong>
                          </p>
                        )}
                      </div>
                      <div className="flex flex-col items-start gap-1">
                        <span className={cn(
                          'px-2.5 py-1 rounded-full text-[10px] font-black uppercase',
                          target.role === 'admin'
                            ? 'bg-rose-100 text-rose-700'
                            : target.role === 'manager'
                            ? 'bg-indigo-100 text-indigo-700'
                            : 'bg-slate-100 text-slate-600'
                        )}>
                          {ROLE_SHORT_LABELS[target.role]} · {USER_STATUS_LABELS[target.status]}
                        </span>
                        {target.status === 'suspended' && target.suspended_until && (
                          <span className="text-[11px] text-slate-500">
                            Tự mở: {toDateSafe(target.suspended_until).toLocaleString('vi-VN')}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-2">
                      <input
                        aria-label={`Họ tên ${target.full_name}`}
                        maxLength={100}
                        value={draft.full_name}
                        disabled={isProtected || target.account_deleted}
                        onChange={(e) =>
                          setUserDrafts({
                            ...userDrafts,
                            [target.uid]: { ...draft, full_name: e.target.value },
                          })
                        }
                        className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm disabled:opacity-60"
                      />
                      <input
                        aria-label={`Số điện thoại ${target.full_name}`}
                        maxLength={30}
                        value={draft.phone_number}
                        disabled={isProtected || target.account_deleted}
                        onChange={(e) =>
                          setUserDrafts({
                            ...userDrafts,
                            [target.uid]: { ...draft, phone_number: e.target.value },
                          })
                        }
                        className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm disabled:opacity-60"
                      />
                      <button
                        type="button"
                        disabled={isProtected || busyKey === `save-user-${target.uid}`}
                        onClick={() => handleSaveStudent(target)}
                        className="px-3 py-2 bg-slate-900 text-white rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                      >
                        <Save size={14} /> Lưu hồ sơ
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={target.status}
                        disabled={
                          isProtected ||
                          busyKey === `status-${target.uid}` ||
                          (!isAdmin && target.status === 'banned')
                        }
                        onChange={(e) =>
                          handleUpdateAccountStatus(
                            target,
                            e.target.value as 'active' | 'suspended' | 'banned'
                          )
                        }
                        className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold disabled:opacity-50"
                      >
                        <option value="active">Đang hoạt động</option>
                        <option value="suspended">Cấm 7 ngày</option>
                        {isAdmin && <option value="banned">Cấm vĩnh viễn</option>}
                        {!isAdmin && target.status === 'banned' && (
                          <option value="banned">Cấm vĩnh viễn (chỉ Admin)</option>
                        )}
                      </select>

                      {isAdmin && (
                        <>
                          <select
                            value={target.role}
                            disabled={isProtected || busyKey === `role-${target.uid}`}
                            onChange={(e) => handleChangeRole(target, e.target.value as UserRole)}
                            className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold disabled:opacity-50"
                          >
                            <option value="student">Sinh viên</option>
                            <option value="manager">Manager</option>
                            <option value="admin">Admin</option>
                          </select>
                          {target.role === 'student' && (
                            <button
                              type="button"
                              disabled={isProtected || busyKey === `trust-${target.uid}`}
                              onClick={() => handleAdjustTrustScore(target)}
                              className="px-3 py-2 bg-amber-50 text-amber-800 rounded-lg text-xs font-bold disabled:opacity-50"
                            >
                              Điều chỉnh điểm
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </article>
                );
              })
            )}
            {filteredUsers.length > 0 && (
              <Pagination
                totalItems={filteredUsers.length}
                currentPage={userPagination.currentPage}
                onPageChange={userPagination.setCurrentPage}
                pageSize={6}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
};
