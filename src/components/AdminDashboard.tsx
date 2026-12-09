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
import { useAuth } from '../lib/FirebaseProvider';
import {
  adjustTrustScoreByAdmin,
  createManagedAccount,
  deleteManagedAccount,
  moderateItemWithBatch,
  seedDefaultMasterData,
  setManagerSupportChatPermissionByAdmin,
  setContactBlacklist,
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
  HoldDoc,
  isRootBootstrapAdminEmail,
  ItemDoc,
  MeetupLocationDoc,
  normalizeItemDoc,
  normalizeHoldDoc,
  normalizePhoneNumber,
  normalizeUserDoc,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  ROLE_SHORT_LABELS,
  SubjectDoc,
  toDateSafe,
  UserProfile,
  UserRole,
} from '../types/schema';
import {
  ShieldCheck,
  CheckCircle2,
  XCircle,
  BookOpen,
  MapPin,
  Sparkles,
  Plus,
  AlertTriangle,
  EyeOff,
  Lock,
  Unlock,
  Layers,
  AlertCircle,
  Headset,
  MessageCircle,
  Users,
  UserPlus,
  Search,
  Trash2,
  Ban,
  Save,
} from 'lucide-react';
import { cn, formatUserError, logFirestoreError, OperationType, toSlugVi } from '../lib/utils';
import { Messages } from './Messages';
import { HoldChatPanel } from './HoldChatPanel';

interface BlacklistedContact {
  id: string;
  kind: 'email' | 'phone';
  value: string;
  reason: string;
}

export const AdminDashboard: React.FC = () => {
  const { user, profile } = useAuth();
  const [subTab, setSubTab] = useState<
    'moderation' | 'catalog' | 'support' | 'transactions' | 'users'
  >('moderation');
  const [items, setItems] = useState<ItemDoc[]>([]);
  const [transactionHolds, setTransactionHolds] = useState<HoldDoc[]>([]);
  const [reviewHold, setReviewHold] = useState<HoldDoc | null>(null);
  const [categories, setCategories] = useState<CategoryDoc[]>([]);
  const [subjects, setSubjects] = useState<SubjectDoc[]>([]);
  const [locations, setLocations] = useState<MeetupLocationDoc[]>([]);
  const [usersList, setUsersList] = useState<UserProfile[]>([]);
  const [blacklistedContacts, setBlacklistedContacts] = useState<BlacklistedContact[]>([]);
  const [needsHumanSupportCount, setNeedsHumanSupportCount] = useState(0);
  const [seeding, setSeeding] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [feedbackMsg, setFeedbackMsg] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<UserRole | 'all'>('all');
  const [userDrafts, setUserDrafts] = useState<
    Record<string, { full_name: string; phone_number: string }>
  >({});
  const [newAccount, setNewAccount] = useState({
    email: '',
    password: '',
    fullName: '',
    phoneNumber: '',
    role: 'student' as UserRole,
  });
  const [blacklistContact, setBlacklistContact] = useState({
    kind: 'phone' as 'email' | 'phone',
    value: '',
    reason: '',
  });

  // Add Subject Form
  const [subCode, setSubCode] = useState('');
  const [subName, setSubName] = useState('');
  const [faculty, setFaculty] = useState('Công nghệ thông tin');

  // Add Location Form
  const [locName, setLocName] = useState('');
  const [campus, setCampus] = useState('Khuôn viên chính');
  const [landmark, setLandmark] = useState('');

  const isAdmin = Boolean(profile && profile.role === 'admin' && profile.status === 'active');
  const isManager = hasActiveManagerAccess(profile);
  const isStaff = hasStaffAccess(profile);
  const canManageSupport = hasSupportChatAccess(profile);

  useEffect(() => {
    if (!isStaff && subTab === 'users') {
      setSubTab('moderation');
    }
    if (!canManageSupport && subTab === 'support') {
      setSubTab('moderation');
    }
    if (!isAdmin && subTab === 'transactions') {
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

    let unsubSupport: (() => void) | null = null;
    let unsubUsers: (() => void) | null = null;
    let unsubBlacklist: (() => void) | null = null;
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
    if (isAdmin) {
      unsubBlacklist = onSnapshot(
        collection(db, 'blacklisted_contacts'),
        (snap) => {
          setBlacklistedContacts(
            snap.docs.map((d) => ({
              id: d.id,
              kind: d.data().kind === 'email' ? 'email' : 'phone',
              value: typeof d.data().value === 'string' ? d.data().value : '',
              reason: typeof d.data().reason === 'string' ? d.data().reason : '',
            }))
          );
        },
        (err) => {
          logFirestoreError(err, OperationType.LIST, 'blacklisted_contacts');
          setErrorMsg(formatUserError(err, 'Không thể tải danh sách đen.'));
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
      if (unsubUsers) unsubUsers();
      if (unsubBlacklist) unsubBlacklist();
      if (unsubSupport) unsubSupport();
    };
  }, [isStaff, isAdmin, isManager, canManageSupport]);

  useEffect(() => {
    if (!isAdmin || subTab !== 'transactions') {
      setTransactionHolds([]);
      return;
    }

    return onSnapshot(
      collection(db, 'holds'),
      (snapshot) => {
        const chats = snapshot.docs
          .map((holdDoc) => normalizeHoldDoc(holdDoc.id, holdDoc.data()))
          .sort(
            (a, b) =>
              toDateSafe(b.last_chat_message_at || b.updated_at).getTime() -
              toDateSafe(a.last_chat_message_at || a.updated_at).getTime()
          );
        setTransactionHolds(chats);
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, 'holds');
        setErrorMsg(formatUserError(err, 'Không thể tải các giao dịch có tin nhắn.'));
      }
    );
  }, [isAdmin, subTab]);

  if (!isStaff) {
    return (
      <div className="bg-white border border-slate-200 rounded-3xl p-16 text-center">
        <p className="text-red-600 font-bold">Khu vực chỉ dành cho Quản trị viên (Admin) hoặc Quản lý kiểm duyệt (Manager).</p>
      </div>
    );
  }

  const pendingItems = items.filter((i) => i.moderation_status === 'pending');
  const userCounts = {
    student: usersList.filter((u) => u.role === 'student').length,
    manager: usersList.filter((u) => u.role === 'manager').length,
    admin: usersList.filter((u) => u.role === 'admin').length,
  };
  const filteredUsers = usersList.filter((u) => {
    if (userRoleFilter !== 'all' && u.role !== userRoleFilter) return false;
    const keyword = userSearch.trim().toLowerCase();
    return !keyword ||
      u.full_name.toLowerCase().includes(keyword) ||
      u.email.toLowerCase().includes(keyword) ||
      u.phone_number.toLowerCase().includes(keyword) ||
      u.student_id_code.toLowerCase().includes(keyword);
  });

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey('create-account');
    try {
      await createManagedAccount(newAccount);
      setNewAccount({ email: '', password: '', fullName: '', phoneNumber: '', role: 'student' });
      setFeedbackMsg('Đã tạo tài khoản và cấp role thành công.');
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể tạo tài khoản mới.'));
    } finally {
      setBusyKey(null);
    }
  };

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
      setErrorMsg(formatUserError(err, 'Không thể cập nhật trạng thái tài khoản.'));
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

  const handleToggleSupportAccess = async (target: UserProfile, allowed: boolean) => {
    if (!user) return;
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`support-access-${target.uid}`);
    try {
      await setManagerSupportChatPermissionByAdmin(target.uid, allowed, user.uid);
      setFeedbackMsg(`${allowed ? 'Đã cấp' : 'Đã thu hồi'} quyền hộp thư hỗ trợ cho ${target.full_name}.`);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể cập nhật quyền hộp thư hỗ trợ.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAdjustTrustScore = async (target: UserProfile) => {
    const rawDelta = window.prompt(`Nhập số điểm cộng/trừ cho ${target.full_name}:`, '5');
    if (rawDelta === null) return;
    const delta = Number(rawDelta);
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100) {
      setErrorMsg('Điểm điều chỉnh phải là số nguyên khác 0, tối đa 100 điểm mỗi lần.');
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
      setFeedbackMsg(`Đã điều chỉnh điểm tín nhiệm cho ${target.full_name}.`);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể điều chỉnh điểm tín nhiệm.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleBlacklist = async (kind: 'email' | 'phone', value: string) => {
    const cleanedValue = value.trim();
    if (!cleanedValue) return;
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`blacklist-${kind}-${cleanedValue}`);
    try {
      await setContactBlacklist(kind, cleanedValue, blacklistContact.reason);
      setFeedbackMsg(`Đã đưa ${kind === 'email' ? 'email' : 'số điện thoại'} vào danh sách đen.`);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể cập nhật danh sách đen.'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteAccount = async (target: UserProfile) => {
    if (!window.confirm(`Xóa tài khoản ${target.full_name}? Tài khoản không thể đăng nhập lại.`)) return;
    setErrorMsg('');
    setFeedbackMsg('');
    setBusyKey(`delete-${target.uid}`);
    try {
      await deleteManagedAccount(target.uid);
      setFeedbackMsg(`Đã xóa tài khoản ${target.full_name}.`);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Không thể xóa tài khoản.'));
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

  const handleSeed = async () => {
    setErrorMsg('');
    setFeedbackMsg('');
    setSeeding(true);
    try {
      await seedDefaultMasterData();
      setFeedbackMsg('Đã đồng bộ Danh mục, Môn học & Điểm hẹn mẫu lên Firestore thành công!');
    } catch (err: unknown) {
      setErrorMsg(formatUserError(err, 'Không thể khởi tạo danh mục chuẩn.'));
    } finally {
      setSeeding(false);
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
            {isManager && canManageSupport && (
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700 inline-flex items-center gap-1">
                <Headset size={13} /> Đã được Admin cấp quyền Hộp thư Hỗ trợ
              </span>
            )}
          </div>
          <p className="text-sm text-slate-500 font-medium mt-1">
            {profile ? ROLE_DESCRIPTIONS[profile.role] : ''}
          </p>
        </div>

        <button
          disabled={seeding}
          onClick={handleSeed}
          className="px-4 py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-bold hover:bg-emerald-700 transition-all flex items-center gap-2 self-start"
        >
          <Sparkles size={15} />
          {seeding ? 'Đang khởi tạo...' : 'Khởi tạo Danh mục Chuẩn'}
        </button>
      </div>

      {/* Banner bảo mật dành riêng cho Manager chưa được Admin cấp quyền xem chat */}
      {isManager && !canManageSupport && (
        <div className="p-4 bg-indigo-50 border border-indigo-200 rounded-2xl flex items-start gap-3 text-indigo-900 text-xs">
          <Lock size={18} className="shrink-0 mt-0.5 text-indigo-600" />
          <div className="space-y-0.5">
            <p className="font-bold">Phân quyền Manager (Chế độ bảo mật hội thoại)</p>
            <p className="text-indigo-800">
              Quyền của bạn hiện giới hạn ở Kiểm duyệt bài đăng &amp; Quản lý Danh mục/Môn học/Điểm hẹn. Để đảm bảo bảo mật thông tin sinh viên, Manager mặc định không xem được cuộc trò chuyện của người khác trừ khi được Admin cấp phép trực tiếp.
            </p>
          </div>
        </div>
      )}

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
        {isAdmin && (
          <button
            onClick={() => setSubTab('transactions')}
            className={cn(
              'px-5 py-2.5 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5',
              subTab === 'transactions' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            )}
          >
            <MessageCircle size={14} />
            Giao dịch &amp; trao đổi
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
          {items.length > 0 ? (
            items.map((item) => (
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
              Chưa có bài đăng nào trong hệ thống.
            </div>
          )}
        </div>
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
                Nhấn &ldquo;Khởi tạo Danh mục Chuẩn&rdquo; ở góc trên phải để đồng bộ danh mục mẫu.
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

      {isAdmin && subTab === 'transactions' && (
        reviewHold ? (
          <div className="h-[640px] rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <HoldChatPanel
              hold={reviewHold}
              currentUserId={user?.uid || ''}
              partnerName={`${reviewHold.requester_summary?.full_name || 'Người nhận'} · ${
                reviewHold.seller_summary?.full_name || 'Người đăng'
              }`}
              senderNames={{
                [reviewHold.requester_id]: reviewHold.requester_summary?.full_name || 'Người nhận',
                [reviewHold.seller_id]: reviewHold.seller_summary?.full_name || 'Người đăng',
              }}
              readOnly
              onClose={() => setReviewHold(null)}
            />
          </div>
        ) : (
        <section className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <h3 className="text-sm font-bold text-slate-900">Trao đổi theo giao dịch</h3>
            <p className="text-xs text-slate-500 mt-1">
              Nội dung chỉ được tải khi Admin mở một giao dịch. Manager không có quyền xem các đoạn chat này.
            </p>
          </div>
          {transactionHolds.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-500">
              Chưa có phiên giao dịch nào.
            </div>
          ) : (
            transactionHolds.map((hold) => (
              <article
                key={hold.id}
                className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <p className="font-bold text-slate-900">{hold.item_title}</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Người nhận: {hold.requester_summary?.full_name || 'Sinh viên'} · Người đăng:{' '}
                    {hold.seller_summary?.full_name || 'Sinh viên'}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    {hold.hold_status === 'active' ? 'Đang diễn ra' : 'Đã kết thúc'}
                    {hold.last_chat_message_at
                      ? ` · Tin nhắn gần nhất ${toDateSafe(hold.last_chat_message_at).toLocaleString('vi-VN')}`
                      : ' · Chưa có tin nhắn'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setReviewHold(hold)}
                  className="px-3.5 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-700 inline-flex items-center gap-1.5"
                >
                  <MessageCircle size={14} /> Mở trao đổi
                </button>
              </article>
            ))
          )}
        </section>
        )
      )}

      {isStaff && subTab === 'users' && (
        <div className="space-y-6">
          {isAdmin && (
            <section className="bg-white border border-slate-200 rounded-3xl p-6 space-y-4">
              <h3 className="font-black text-slate-900 flex items-center gap-2">
                <UserPlus size={18} /> Tạo tài khoản mới
              </h3>
              <form onSubmit={handleCreateAccount} className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                <input
                  required
                  type="email"
                  maxLength={254}
                  placeholder="Email"
                  value={newAccount.email}
                  onChange={(e) => setNewAccount({ ...newAccount, email: e.target.value })}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
                />
                <input
                  required
                  type="password"
                  minLength={6}
                  maxLength={128}
                  placeholder="Mật khẩu ban đầu (ít nhất 6 ký tự)"
                  value={newAccount.password}
                  onChange={(e) => setNewAccount({ ...newAccount, password: e.target.value })}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
                />
                <input
                  required
                  maxLength={100}
                  placeholder="Họ và tên"
                  value={newAccount.fullName}
                  onChange={(e) => setNewAccount({ ...newAccount, fullName: e.target.value })}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
                />
                <input
                  required
                  type="tel"
                  placeholder="Số điện thoại (+849...)"
                  value={newAccount.phoneNumber}
                  onChange={(e) => setNewAccount({ ...newAccount, phoneNumber: e.target.value })}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
                />
                <select
                  value={newAccount.role}
                  onChange={(e) => setNewAccount({ ...newAccount, role: e.target.value as UserRole })}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold"
                >
                  <option value="student">Sinh viên</option>
                  <option value="manager">Manager</option>
                  <option value="admin">Admin</option>
                </select>
                <button
                  type="submit"
                  disabled={busyKey === 'create-account'}
                  className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <UserPlus size={16} />
                  {busyKey === 'create-account' ? 'Đang tạo...' : 'Tạo tài khoản'}
                </button>
              </form>
              <p className="text-xs text-slate-500">
                Chỉ Admin được tạo tài khoản và cấp role. Số điện thoại nhập theo định dạng quốc tế, ví dụ +84901234567.
              </p>
            </section>
          )}

          {isAdmin && (
            <section className="bg-white border border-slate-200 rounded-3xl p-6 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-black text-slate-900 flex items-center gap-2">
                  <Ban size={17} className="text-rose-600" /> Danh sách đen
                </h3>
                <span className="text-xs text-slate-500">{blacklistedContacts.length} liên hệ</span>
              </div>
              {blacklistedContacts.length === 0 ? (
                <p className="text-sm text-slate-500">Chưa có email hoặc số điện thoại nào bị chặn.</p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                  {blacklistedContacts.map((contact) => (
                    <div key={contact.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-800">{contact.value}</p>
                        <p className="text-[11px] text-slate-500">
                          {contact.kind === 'email' ? 'Email' : 'Số điện thoại'}
                          {contact.reason ? ` · ${contact.reason}` : ''}
                        </p>
                      </div>
                      <span className="text-[10px] font-black uppercase text-rose-700 bg-rose-50 px-2 py-1 rounded-full">
                        Đã chặn
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(['student', 'manager', 'admin'] as UserRole[])
              .filter((role) => isAdmin || role === 'student')
              .map((role) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => setUserRoleFilter(isAdmin ? role : 'student')}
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
                onClick={() => setUserRoleFilter('all')}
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

          <div className="flex flex-col sm:flex-row gap-3">
            <label className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Tìm theo tên, email, mã SV hoặc số điện thoại"
                className="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-200 rounded-xl text-sm"
              />
            </label>
            {isAdmin && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleBlacklist(blacklistContact.kind, blacklistContact.value);
                }}
                className="flex flex-wrap gap-2"
              >
                <select
                  value={blacklistContact.kind}
                  onChange={(e) =>
                    setBlacklistContact({
                      ...blacklistContact,
                      kind: e.target.value as 'email' | 'phone',
                    })
                  }
                  className="px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-sm"
                >
                  <option value="phone">Số điện thoại</option>
                  <option value="email">Email</option>
                </select>
                <input
                  required
                  type={blacklistContact.kind === 'email' ? 'email' : 'tel'}
                  placeholder={blacklistContact.kind === 'email' ? 'Email cần chặn' : '+849... cần chặn'}
                  value={blacklistContact.value}
                  onChange={(e) => setBlacklistContact({ ...blacklistContact, value: e.target.value })}
                  className="min-w-40 px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-sm"
                />
                <input
                  maxLength={300}
                  placeholder="Lý do (không bắt buộc)"
                  value={blacklistContact.reason}
                  onChange={(e) => setBlacklistContact({ ...blacklistContact, reason: e.target.value })}
                  className="min-w-40 px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-sm"
                />
                <button
                  type="submit"
                  disabled={busyKey?.startsWith('blacklist-')}
                  className="px-3 py-2.5 bg-rose-600 text-white rounded-xl text-sm font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Ban size={15} /> Chặn
                </button>
              </form>
            )}
          </div>

          <div className="space-y-3">
            {filteredUsers.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-500">
                <Users size={24} className="mx-auto mb-2 text-slate-300" />
                Không tìm thấy tài khoản phù hợp.
              </div>
            ) : (
              filteredUsers.map((target) => {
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
                      <span className={cn(
                        'px-2.5 py-1 rounded-full text-[10px] font-black uppercase',
                        target.role === 'admin'
                          ? 'bg-rose-100 text-rose-700'
                          : target.role === 'manager'
                          ? 'bg-indigo-100 text-indigo-700'
                          : 'bg-slate-100 text-slate-600'
                      )}>
                        {ROLE_SHORT_LABELS[target.role]} · {target.status}
                      </span>
                      {target.is_blacklisted && (
                        <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase bg-red-100 text-red-700">
                          Danh sách đen
                        </span>
                      )}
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
                        disabled={isProtected || busyKey === `status-${target.uid}`}
                        onChange={(e) =>
                          handleUpdateAccountStatus(
                            target,
                            e.target.value as 'active' | 'suspended' | 'banned'
                          )
                        }
                        className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold disabled:opacity-50"
                      >
                        <option value="active" disabled={target.is_blacklisted}>
                          Đang hoạt động
                        </option>
                        <option value="suspended">Tạm khóa</option>
                        {isAdmin && <option value="banned">Cấm tài khoản</option>}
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
                          {target.role === 'manager' && (
                            <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                              <input
                                type="checkbox"
                                checked={Boolean(target.can_manage_support_chats)}
                                disabled={isProtected || busyKey === `support-access-${target.uid}`}
                                onChange={(e) => handleToggleSupportAccess(target, e.target.checked)}
                              />
                              Cho phép xem chat hỗ trợ
                            </label>
                          )}
                          <button
                            type="button"
                            disabled={isProtected || busyKey === `trust-${target.uid}`}
                            onClick={() => handleAdjustTrustScore(target)}
                            className="px-3 py-2 bg-amber-50 text-amber-800 rounded-lg text-xs font-bold disabled:opacity-50"
                          >
                            Điều chỉnh điểm
                          </button>
                          <button
                            type="button"
                            disabled={isProtected || busyKey === `blacklist-email-${target.email}`}
                            onClick={() => handleBlacklist('email', target.email)}
                            className="px-3 py-2 bg-rose-50 text-rose-700 rounded-lg text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <Ban size={13} /> Chặn email
                          </button>
                          {target.phone_number && (
                            <button
                              type="button"
                              disabled={isProtected || busyKey === `blacklist-phone-${target.phone_number}`}
                              onClick={() => handleBlacklist('phone', target.phone_number)}
                              className="px-3 py-2 bg-rose-50 text-rose-700 rounded-lg text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <Ban size={13} /> Chặn SĐT
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isProtected || busyKey === `delete-${target.uid}`}
                            onClick={() => handleDeleteAccount(target)}
                            className="px-3 py-2 bg-red-600 text-white rounded-lg text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <Trash2 size={13} /> Xóa tài khoản
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
