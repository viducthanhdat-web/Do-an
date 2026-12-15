import {
  collection,
  doc,
  DocumentData,
  DocumentReference,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  Transaction,
  updateDoc,
  where,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from './firebase';
import {
  HoldDoc,
  ItemReportReason,
  isRootBootstrapAdminEmail,
  MAX_ACTIVE_HOLDS,
  toDateSafe,
  TrustEventType,
  UserProfile,
  UserRole,
} from '../types/schema';

export interface CreateHoldInput {
  itemId: string;
  requester: UserProfile;
  holdDurationHours: 24 | 48;
  locationId: string;
  locationName: string;
  proposedTime: Date;
  note: string;
}

const LOCK_DURATION_MS = 7 * 24 * 3600 * 1000;
const EXPIRED_HOLD_SKEW_MARGIN_MS = 60 * 1000;
let isReleasingExpiredHolds = false;

export function validateHoldWindow(
  holdDurationHours: number,
  proposedTime: Date,
  nowMs: number = Date.now()
): void {
  if (holdDurationHours !== 24 && holdDurationHours !== 48) {
    throw new Error('Thời hạn giữ chỗ chỉ hỗ trợ 24 giờ hoặc 48 giờ.');
  }
  if (!(proposedTime instanceof Date) || isNaN(proposedTime.getTime())) {
    throw new Error('Thời gian hẹn gặp không hợp lệ.');
  }
  if (proposedTime.getTime() <= nowMs) {
    throw new Error('Thời gian hẹn gặp phải lớn hơn thời điểm hiện tại.');
  }
  const maxAllowedMs = nowMs + holdDurationHours * 3600 * 1000;
  if (proposedTime.getTime() > maxAllowedMs) {
    throw new Error(
      `Thời gian hẹn gặp phải nằm trong khung giữ chỗ ${holdDurationHours} giờ đã chọn (FR-05.2).`
    );
  }
}

function computeDecrementedActiveHoldsCount(
  userData: DocumentData,
  fallbackRemainingCount?: number
): number {
  if (
    typeof userData.active_holds_count === 'number' &&
    Number.isFinite(userData.active_holds_count)
  ) {
    return Math.max(0, Math.trunc(userData.active_holds_count) - 1);
  }
  if (
    typeof fallbackRemainingCount === 'number' &&
    Number.isFinite(fallbackRemainingCount)
  ) {
    return Math.max(0, Math.min(50, Math.trunc(fallbackRemainingCount)));
  }
  return 0;
}

function applyTrustScoreDeltaInTx(params: {
  tx: Transaction;
  userRef: DocumentReference;
  userData: DocumentData;
  delta: number;
  eventType: TrustEventType;
  referenceId: string | null;
  holdRefId?: string | null;
  nextActiveHoldsCount?: number;
  description: string;
  nowServer: ReturnType<typeof serverTimestamp>;
}): void {
  const {
    tx,
    userRef,
    userData,
    delta,
    eventType,
    referenceId,
    holdRefId,
    nextActiveHoldsCount,
    description,
    nowServer,
  } = params;
  const currentScore = userData.current_trust_score ?? 100;
  const newBalance = Math.max(0, Math.min(200, currentScore + delta));
  const appliedDelta = newBalance - currentScore;
  const nowMs = Date.now();
  const currentSuspensionIsActive =
    userData.status === 'suspended' &&
    userData.suspended_until != null &&
    toDateSafe(userData.suspended_until).getTime() > nowMs;
  const shouldSuspendAccount =
    newBalance < 50 &&
    newBalance < currentScore &&
    userData.status !== 'banned';
  const nextStatus = shouldSuspendAccount ? 'suspended' : userData.status ?? 'active';
  const suspendedUntil = shouldSuspendAccount
    ? currentSuspensionIsActive
      ? userData.suspended_until
      : Timestamp.fromDate(new Date(nowMs + LOCK_DURATION_MS))
    : userData.suspended_until ?? null;
  const holdLockedUntil =
    newBalance < 50
      ? delta < 0
        ? Timestamp.fromDate(new Date(nowMs + LOCK_DURATION_MS))
        : userData.hold_locked_until ?? null
      : delta > 0
        ? null
        : userData.hold_locked_until ?? null;

  tx.update(userRef, {
    current_trust_score: newBalance,
    hold_locked_until: holdLockedUntil,
    status: nextStatus,
    suspended_until: suspendedUntil,
    ...(typeof nextActiveHoldsCount === 'number'
      ? { active_holds_count: nextActiveHoldsCount }
      : {}),
    ...(holdRefId ? { last_trust_ref_id: holdRefId } : {}),
    updated_at: nowServer,
  });

  const trustLogRef = holdRefId
    ? doc(db, 'users', userRef.id, 'trust_history', `${eventType}_${holdRefId}`)
    : doc(collection(db, 'users', userRef.id, 'trust_history'));
  tx.set(trustLogRef, {
    score_change: appliedDelta,
    balance_after: newBalance,
    event_type: eventType,
    reference_id: referenceId,
    description,
    created_at: nowServer,
  });
}

export async function createHoldWithTransaction(
  input: CreateHoldInput
): Promise<{ holdId: string; expiresAt: Date }> {
  const { itemId, requester, holdDurationHours, locationId, locationName, proposedTime, note } = input;
  if (requester.role !== 'student') {
    throw new Error('Chỉ tài khoản Sinh viên mới có thể đặt giữ chỗ vật phẩm.');
  }
  validateHoldWindow(holdDurationHours, proposedTime);

  const requesterRef = doc(db, 'users', requester.uid);
  const itemRef = doc(db, 'items', itemId);
  const newHoldRef = doc(collection(db, 'holds'));
  const newMeetupRef = doc(db, 'meetups', newHoldRef.id);

  await releaseExpiredHoldsIfAny().catch(() => 0);

  const existingActiveHoldsSnap = await getDocs(
    query(
      collection(db, 'holds'),
      where('requester_id', '==', requester.uid),
      where('hold_status', '==', 'active')
    )
  );
  if (existingActiveHoldsSnap.size >= MAX_ACTIVE_HOLDS) {
    throw new Error(
      `Bạn đã đạt giới hạn giữ chỗ tối đa ${MAX_ACTIVE_HOLDS} vật phẩm cùng lúc (hiện đang giữ ${existingActiveHoldsSnap.size}/${MAX_ACTIVE_HOLDS}). Vui lòng hoàn tất hoặc hủy bớt phiên đang giữ trước khi đặt thêm.`
    );
  }
  const existingActiveHoldRefs = existingActiveHoldsSnap.docs.map((d) => d.ref);

  return await runTransaction(db, async (tx) => {
    const [reqSnap, itemSnap, ...activeHoldSnaps] = await Promise.all([
      tx.get(requesterRef),
      tx.get(itemRef),
      ...existingActiveHoldRefs.map((ref) => tx.get(ref)),
    ]);

    if (!reqSnap.exists()) {
      throw new Error('Không tìm thấy hồ sơ sinh viên của bạn.');
    }
    const reqData = reqSnap.data();
    const trustScore = reqData.current_trust_score ?? 100;

    if (reqData.status && reqData.status !== 'active') {
      throw new Error('Tài khoản của bạn đang bị tạm ngưng quyền giao dịch.');
    }
    if (trustScore < 50) {
      throw new Error('Điểm tín nhiệm của bạn dưới 50 điểm nên quyền đặt giữ chỗ tạm thời bị khóa (FR-07).');
    }
    if (reqData.hold_locked_until && toDateSafe(reqData.hold_locked_until).getTime() > Date.now()) {
      throw new Error('Tài khoản đang trong thời gian khóa quyền giữ chỗ do vi phạm lịch hẹn.');
    }

    const verifiedActiveCount = activeHoldSnaps.filter(
      (snap) => snap.exists() && snap.data().hold_status === 'active'
    ).length;
    const storedActiveCount =
      typeof reqData.active_holds_count === 'number' && Number.isFinite(reqData.active_holds_count)
        ? Math.max(0, Math.trunc(reqData.active_holds_count))
        : 0;
    const effectiveActiveCount = Math.max(storedActiveCount, verifiedActiveCount);
    if (effectiveActiveCount >= MAX_ACTIVE_HOLDS) {
      throw new Error(
        `Bạn đã đạt giới hạn giữ chỗ tối đa ${MAX_ACTIVE_HOLDS} vật phẩm cùng lúc (hiện đang giữ ${effectiveActiveCount}/${MAX_ACTIVE_HOLDS}). Vui lòng hoàn tất hoặc hủy bớt phiên đang giữ trước khi đặt thêm.`
      );
    }

    if (!itemSnap.exists()) {
      throw new Error('Vật phẩm không còn tồn tại trên hệ thống.');
    }
    const itemData = itemSnap.data();
    const sellerId = itemData.seller_id || itemData.sellerId;

    if (sellerId === requester.uid) {
      throw new Error('Bạn không thể tự đặt giữ chỗ vật phẩm của chính mình.');
    }
    if ((itemData.moderation_status || 'approved') !== 'approved') {
      throw new Error('Vật phẩm này chưa được Admin duyệt công khai.');
    }
    if ((itemData.item_status || itemData.status) !== 'available' || itemData.active_hold_id) {
      throw new Error('Rất tiếc! Món đồ vừa được một sinh viên khác đặt giữ chỗ trước bạn.');
    }

    const sellerRef = doc(db, 'users', sellerId);
    const sellerSnap = await tx.get(sellerRef);
    const sellerData = sellerSnap.exists() ? sellerSnap.data() : null;

    const expiresDate = new Date(Date.now() + holdDurationHours * 3600 * 1000);
    const expiresTimestamp = Timestamp.fromDate(expiresDate);
    const proposedTimestamp = Timestamp.fromDate(proposedTime);
    const nowServer = serverTimestamp();
    const cleanNote = note.trim();
    const itemPrice = typeof itemData.price === 'number' ? itemData.price : 0;
    const itemType = itemData.item_type === 'sell' || itemPrice > 0 ? 'sell' : 'gift';

    tx.set(newHoldRef, {
      item_id: itemId,
      item_title: itemData.title,
      item_type: itemType,
      item_price: itemPrice,
      primary_image: itemData.primary_image || itemData.imageUrl || '',
      seller_id: sellerId,
      seller_summary: {
        full_name: sellerData?.full_name || itemData.seller_summary?.full_name || 'Sinh viên',
      },
      requester_id: requester.uid,
      requester_summary: {
        full_name: reqData.full_name || requester.full_name,
      },
      meetup_summary: {
        meetup_id: newMeetupRef.id,
        location_id: locationId,
        location_name: locationName,
        proposed_time: proposedTimestamp,
        status: 'proposed',
        buyer_confirmed: false,
        note: cleanNote,
      },
      hold_start_time: nowServer,
      hold_expires_at: expiresTimestamp,
      hold_status: 'active',
      cancel_reason: null,
      created_at: nowServer,
      updated_at: nowServer,
    });

    tx.set(doc(db, 'users', sellerId, 'notifications', newHoldRef.id), {
      type: 'hold_created',
      title: 'Có người đặt giữ chỗ',
      message: `${reqData.full_name || requester.full_name} đã đặt "${itemData.title}".`,
      actor_uid: requester.uid,
      resource_id: newHoldRef.id,
      created_at: nowServer,
      is_read: false,
    });

    tx.set(newMeetupRef, {
      hold_id: newHoldRef.id,
      item_id: itemId,
      seller_id: sellerId,
      buyer_id: requester.uid,
      location_id: locationId,
      location_name: locationName,
      proposed_time: proposedTimestamp,
      status: 'proposed',
      note: cleanNote,
      created_at: nowServer,
      updated_at: nowServer,
    });

    tx.update(itemRef, {
      item_status: 'held',
      active_hold_id: newHoldRef.id,
      updated_at: nowServer,
    });

    tx.update(requesterRef, {
      active_holds_count: effectiveActiveCount + 1,
      last_trust_ref_id: newHoldRef.id,
      updated_at: nowServer,
    });

    return { holdId: newHoldRef.id, expiresAt: expiresDate };
  });
}

export async function confirmHoldMeetupWithTransaction(
  hold: HoldDoc,
  actorUid: string
): Promise<void> {
  if (actorUid !== hold.seller_id) {
    throw new Error('Chỉ người đăng vật phẩm (Seller) mới có quyền chốt lịch hẹn.');
  }

  const holdRef = doc(db, 'holds', hold.id);
  const meetupId = hold.meetup_summary?.meetup_id || hold.id;
  const meetupRef = doc(db, 'meetups', meetupId);
  const notificationRef = doc(collection(db, 'users', hold.requester_id, 'notifications'));

  await runTransaction(db, async (tx) => {
    const [holdSnap, meetupSnap] = await Promise.all([tx.get(holdRef), tx.get(meetupRef)]);

    if (!holdSnap.exists() || holdSnap.data().hold_status !== 'active') {
      throw new Error('Phiên giữ chỗ này không còn ở trạng thái đang hoạt động.');
    }

    const holdData = holdSnap.data();
    if (actorUid !== holdData.seller_id) {
      throw new Error('Chỉ người đăng vật phẩm (Seller) mới có quyền chốt lịch hẹn.');
    }

    const nowServer = serverTimestamp();
    const existingSummary = holdData.meetup_summary || {};

    tx.update(holdRef, {
      meetup_summary: {
        ...existingSummary,
        meetup_id: meetupId,
        status: 'confirmed',
      },
      updated_at: nowServer,
    });
    tx.set(notificationRef, {
      type: 'meetup_confirmed',
      title: 'Lịch hẹn đã được chốt',
      message: `Người đăng đã xác nhận lịch hẹn cho "${holdData.item_title}".`,
      actor_uid: actorUid,
      resource_id: hold.id,
      created_at: nowServer,
      is_read: false,
    });

    if (meetupSnap.exists()) {
      tx.update(meetupRef, {
        status: 'confirmed',
        updated_at: nowServer,
      });
    }
  });
}

export async function rescheduleHoldMeetupWithTransaction(params: {
  hold: HoldDoc;
  actorUid: string;
  locationId: string;
  locationName: string;
  proposedTime: Date;
  note: string;
}): Promise<void> {
  const { hold, actorUid, locationId, locationName, proposedTime, note } = params;
  if (!locationName.trim()) {
    throw new Error('Vui lòng chọn điểm hẹn hợp lệ.');
  }
  if (!(proposedTime instanceof Date) || isNaN(proposedTime.getTime())) {
    throw new Error('Thời gian hẹn gặp mới không hợp lệ.');
  }

  const holdRef = doc(db, 'holds', hold.id);
  const meetupId = hold.meetup_summary?.meetup_id || hold.id;
  const meetupRef = doc(db, 'meetups', meetupId);
  const recipientUid = actorUid === hold.seller_id ? hold.requester_id : hold.seller_id;
  const notificationRef = doc(collection(db, 'users', recipientUid, 'notifications'));

  await runTransaction(db, async (tx) => {
    const [holdSnap, meetupSnap] = await Promise.all([tx.get(holdRef), tx.get(meetupRef)]);

    if (!holdSnap.exists() || holdSnap.data().hold_status !== 'active') {
      throw new Error('Phiên giữ chỗ này không còn ở trạng thái đang hoạt động.');
    }

    const holdData = holdSnap.data();
    if (actorUid !== holdData.seller_id && actorUid !== holdData.requester_id) {
      throw new Error('Bạn không có quyền điều chỉnh lịch hẹn của phiên giữ chỗ này.');
    }

    const nowMs = Date.now();
    const expiresMs = toDateSafe(holdData.hold_expires_at).getTime();
    if (proposedTime.getTime() <= nowMs) {
      throw new Error('Thời gian hẹn gặp mới phải lớn hơn thời điểm hiện tại.');
    }
    if (proposedTime.getTime() > expiresMs) {
      throw new Error('Thời gian hẹn gặp mới không được vượt quá thời hạn giữ chỗ hiện tại (FR-05.2).');
    }

    const nowServer = serverTimestamp();
    const proposedTimestamp = Timestamp.fromDate(proposedTime);
    const cleanLocationName = locationName.trim();
    const cleanNote = note.trim();
    const existingSummary = holdData.meetup_summary || {};

    tx.update(holdRef, {
      meetup_summary: {
        ...existingSummary,
        meetup_id: meetupId,
        location_id: locationId,
        location_name: cleanLocationName,
        proposed_time: proposedTimestamp,
        status: 'rescheduled',
        buyer_confirmed: false,
        note: cleanNote,
      },
      updated_at: nowServer,
    });
    tx.set(notificationRef, {
      type: 'meetup_rescheduled',
      title: 'Lịch hẹn đã được thay đổi',
      message: `${holdData.requester_id === actorUid ? 'Người nhận' : 'Người đăng'} đã đổi thời gian hoặc điểm hẹn cho "${holdData.item_title}".`,
      actor_uid: actorUid,
      resource_id: hold.id,
      created_at: nowServer,
      is_read: false,
    });

    if (meetupSnap.exists()) {
      tx.update(meetupRef, {
        location_id: locationId,
        location_name: cleanLocationName,
        proposed_time: proposedTimestamp,
        status: 'rescheduled',
        note: cleanNote,
        updated_at: nowServer,
      });
    }
  });
}

export async function confirmBuyerReceivedWithTransaction(
  hold: HoldDoc,
  actorUid: string
): Promise<void> {
  if (actorUid !== hold.requester_id) {
    throw new Error('Chỉ sinh viên đặt nhận (Requester) mới có thể xác nhận đã nhận đồ.');
  }

  const holdRef = doc(db, 'holds', hold.id);
  const meetupId = hold.meetup_summary?.meetup_id || hold.id;

  await runTransaction(db, async (tx) => {
    const holdSnap = await tx.get(holdRef);
    if (!holdSnap.exists() || holdSnap.data().hold_status !== 'active') {
      throw new Error('Phiên giữ chỗ này không còn ở trạng thái đang hoạt động.');
    }

    const holdData = holdSnap.data();
    if (actorUid !== holdData.requester_id) {
      throw new Error('Chỉ sinh viên đặt nhận (Requester) mới có thể xác nhận đã nhận đồ.');
    }
    if (holdData.price_change?.status === 'pending') {
      throw new Error('Vui lòng xác nhận hoặc từ chối giá mới trước khi báo đã nhận đồ.');
    }

    const existingSummary = holdData.meetup_summary || {};
    tx.update(holdRef, {
      meetup_summary: {
        ...existingSummary,
        meetup_id: meetupId,
        buyer_confirmed: true,
      },
      updated_at: serverTimestamp(),
    });
  });
}

export async function proposeHoldPriceChangeWithTransaction(params: {
  hold: HoldDoc;
  actorUid: string;
  proposedPrice: number;
}): Promise<void> {
  const { hold, actorUid, proposedPrice } = params;
  if (!Number.isInteger(proposedPrice) || proposedPrice < 1 || proposedPrice > 1000000000) {
    throw new Error('Giá mới phải là số nguyên từ 1 đến 1.000.000.000 đồng.');
  }

  const holdRef = doc(db, 'holds', hold.id);
  await runTransaction(db, async (tx) => {
    const holdSnap = await tx.get(holdRef);
    if (!holdSnap.exists() || holdSnap.data().hold_status !== 'active') {
      throw new Error('Phiên giữ chỗ này không còn ở trạng thái đang hoạt động.');
    }

    const holdData = holdSnap.data();
    if (actorUid !== holdData.seller_id) {
      throw new Error('Chỉ người đăng vật phẩm mới có thể đề xuất giá mới.');
    }
    if (holdData.item_type === 'gift' || typeof holdData.item_price !== 'number' || holdData.item_price <= 0) {
      throw new Error('Chỉ có thể điều chỉnh giá của vật phẩm đang bán.');
    }
    if (holdData.meetup_summary?.buyer_confirmed === true) {
      throw new Error('Không thể thay đổi giá sau khi người nhận đã xác nhận nhận đồ.');
    }
    if (proposedPrice === holdData.item_price) {
      throw new Error('Giá đề xuất phải khác giá hiện tại.');
    }

    const nowServer = serverTimestamp();
    tx.update(holdRef, {
      price_change: {
        proposed_price: proposedPrice,
        status: 'pending',
        proposed_by: actorUid,
        proposed_at: nowServer,
      },
      updated_at: nowServer,
    });
  });
}

export async function respondToHoldPriceChangeWithTransaction(params: {
  hold: HoldDoc;
  actorUid: string;
  decision: 'accept' | 'reject';
}): Promise<void> {
  const { hold, actorUid, decision } = params;
  const holdRef = doc(db, 'holds', hold.id);

  await runTransaction(db, async (tx) => {
    const holdSnap = await tx.get(holdRef);
    if (!holdSnap.exists() || holdSnap.data().hold_status !== 'active') {
      throw new Error('Phiên giữ chỗ này không còn ở trạng thái đang hoạt động.');
    }

    const holdData = holdSnap.data();
    if (actorUid !== holdData.requester_id) {
      throw new Error('Chỉ người nhận mới có thể phản hồi đề xuất giá.');
    }
    if (holdData.meetup_summary?.buyer_confirmed === true) {
      throw new Error('Không thể phản hồi giá sau khi đã xác nhận nhận đồ.');
    }

    const priceChange = holdData.price_change;
    if (!priceChange || priceChange.status !== 'pending' || priceChange.proposed_by !== holdData.seller_id) {
      throw new Error('Không có đề xuất giá nào đang chờ xác nhận.');
    }

    const nowServer = serverTimestamp();
    const nextPriceChange =
      decision === 'accept'
        ? {
            proposed_price: priceChange.proposed_price,
            proposed_by: priceChange.proposed_by,
            proposed_at: priceChange.proposed_at,
            status: 'accepted' as const,
            accepted_at: nowServer,
          }
        : {
            proposed_price: priceChange.proposed_price,
            proposed_by: priceChange.proposed_by,
            proposed_at: priceChange.proposed_at,
            status: 'rejected' as const,
            rejected_at: nowServer,
          };
    tx.update(holdRef, {
      ...(decision === 'accept' ? { item_price: priceChange.proposed_price } : {}),
      price_change: nextPriceChange,
      updated_at: nowServer,
    });
  });
}

export async function completeHoldWithTransaction(
  hold: HoldDoc,
  actorUid: string,
  paymentMethod: 'free' | 'cash' | 'bank_transfer' = 'free'
): Promise<void> {
  const holdRef = doc(db, 'holds', hold.id);
  const itemRef = doc(db, 'items', hold.item_id);
  const requesterRef = doc(db, 'users', hold.requester_id);
  const meetupId = hold.meetup_summary?.meetup_id || hold.id;
  const meetupRef = doc(db, 'meetups', meetupId);
  const txRef = doc(collection(db, 'transactions'));
  const statusLogRef = doc(collection(db, 'transactions', txRef.id, 'status_logs'));

  await runTransaction(db, async (tx) => {
    const [holdSnap, itemSnap, reqSnap, meetupSnap] = await Promise.all([
      tx.get(holdRef),
      tx.get(itemRef),
      tx.get(requesterRef),
      tx.get(meetupRef),
    ]);

    if (!holdSnap.exists() || holdSnap.data().hold_status !== 'active') {
      throw new Error('Phiên giữ chỗ này không còn ở trạng thái đang hoạt động.');
    }

    const holdData = holdSnap.data();
    if (actorUid !== holdData.seller_id) {
      throw new Error(
        'Chỉ người đăng vật phẩm (Seller) mới có quyền xác nhận đã bàn giao hoàn tất (FR-06.1).'
      );
    }
    if (holdData.price_change?.status === 'pending') {
      throw new Error('Người nhận cần xác nhận hoặc từ chối giá mới trước khi hoàn tất giao dịch.');
    }
    if (holdData.meetup_summary?.buyer_confirmed !== true) {
      throw new Error(
        'Người nhận cần bấm "Báo đã nhận đồ" trước khi bạn xác nhận bàn giao hoàn tất (FR-06.1).'
      );
    }
    if (!itemSnap.exists() || itemSnap.data().active_hold_id !== hold.id) {
      throw new Error('Vật phẩm không còn gắn với phiên giữ chỗ này.');
    }

    const itemData = itemSnap.data();
    const finalAmount =
      typeof holdData.item_price === 'number'
        ? holdData.item_price
        : typeof itemData.price === 'number'
        ? itemData.price
        : 0;
    const method = finalAmount === 0 ? 'free' : paymentMethod === 'free' ? 'cash' : paymentMethod;
    const nowServer = serverTimestamp();

    tx.update(holdRef, {
      hold_status: 'converted',
      updated_at: nowServer,
    });

    if (itemSnap.exists()) {
      tx.update(itemRef, {
        item_status: 'completed',
        active_hold_id: null,
        updated_at: nowServer,
      });
    }

    if (meetupSnap.exists()) {
      tx.update(meetupRef, {
        status: 'completed',
        updated_at: nowServer,
      });
    }

    tx.set(txRef, {
      item_id: hold.item_id,
      item_title: hold.item_title,
      hold_id: hold.id,
      seller_id: hold.seller_id,
      buyer_id: hold.requester_id,
      final_amount: finalAmount,
      payment_method: method,
      current_status: 'completed',
      completed_at: nowServer,
      created_at: nowServer,
      updated_at: nowServer,
    });

    tx.set(statusLogRef, {
      from_status: 'pending',
      to_status: 'completed',
      changed_by: actorUid,
      reason: 'Người đăng xác nhận đã bàn giao vật phẩm thành công tại điểm hẹn',
      timestamp: nowServer,
    });

    if (reqSnap.exists()) {
      const reqData = reqSnap.data();
      applyTrustScoreDeltaInTx({
        tx,
        userRef: requesterRef,
        userData: reqData,
        delta: 5,
        eventType: 'COMPLETE_TX',
        referenceId: txRef.id,
        holdRefId: hold.id,
        nextActiveHoldsCount: computeDecrementedActiveHoldsCount(reqData),
        description: `Cộng 5 điểm uy tín khi hoàn tất nhận vật phẩm: ${hold.item_title}`,
        nowServer,
      });
    }
  });
}
export async function cancelHoldWithTransaction(
  hold: HoldDoc,
  actorUid: string,
  reason: string
): Promise<void> {
  const holdRef = doc(db, 'holds', hold.id);
  const itemRef = doc(db, 'items', hold.item_id);
  const requesterRef = doc(db, 'users', hold.requester_id);
  const meetupId = hold.meetup_summary?.meetup_id || hold.id;
  const meetupRef = doc(db, 'meetups', meetupId);

  let fallbackRemainingForRequester: number | undefined;
  if (actorUid === hold.requester_id) {
    try {
      const activeSnap = await getDocs(
        query(
          collection(db, 'holds'),
          where('requester_id', '==', hold.requester_id),
          where('hold_status', '==', 'active')
        )
      );
      fallbackRemainingForRequester = activeSnap.docs.filter((d) => d.id !== hold.id).length;
    } catch {
      fallbackRemainingForRequester = undefined;
    }
  }

  await runTransaction(db, async (tx) => {
    const [holdSnap, itemSnap, reqSnap, meetupSnap] = await Promise.all([
      tx.get(holdRef),
      tx.get(itemRef),
      tx.get(requesterRef),
      tx.get(meetupRef),
    ]);

    if (!holdSnap.exists() || holdSnap.data().hold_status !== 'active') {
      throw new Error('Lịch hẹn đã kết thúc hoặc đã được hủy trước đó.');
    }

    const holdData = holdSnap.data();
    if (actorUid !== holdData.seller_id && actorUid !== holdData.requester_id) {
      throw new Error('Bạn không có quyền hủy phiên giữ chỗ này.');
    }
    const penalizeRequester = actorUid === holdData.requester_id;
    const nowServer = serverTimestamp();

    tx.update(holdRef, {
      hold_status: 'cancelled',
      cancel_reason: reason.trim() || 'Người dùng chủ động hủy lịch hẹn',
      updated_at: nowServer,
    });

    if (
      itemSnap.exists() &&
      (!itemSnap.data().active_hold_id || itemSnap.data().active_hold_id === hold.id)
    ) {
      tx.update(itemRef, {
        item_status: 'available',
        active_hold_id: null,
        updated_at: nowServer,
      });
    }

    if (meetupSnap.exists()) {
      tx.update(meetupRef, {
        status: 'cancelled',
        updated_at: nowServer,
      });
    }

    if (reqSnap.exists()) {
      const reqData = reqSnap.data();
      const nextActiveHoldsCount = computeDecrementedActiveHoldsCount(
        reqData,
        fallbackRemainingForRequester
      );
      if (penalizeRequester) {
        applyTrustScoreDeltaInTx({
          tx,
          userRef: requesterRef,
          userData: reqData,
          delta: -10,
          eventType: 'CANCEL_HOLD',
          referenceId: hold.id,
          holdRefId: hold.id,
          nextActiveHoldsCount,
          description: `Trừ 10 điểm do hủy giữ chỗ vật phẩm: ${hold.item_title}`,
          nowServer,
        });
      } else {
        tx.update(requesterRef, {
          active_holds_count: nextActiveHoldsCount,
          last_trust_ref_id: hold.id,
          updated_at: nowServer,
        });
      }
    }
  });
}

export async function releaseExpiredHoldsIfAny(): Promise<number> {
  if (isReleasingExpiredHolds) return 0;
  isReleasingExpiredHolds = true;

  try {

    const safeCutoff = Timestamp.fromMillis(Date.now() - EXPIRED_HOLD_SKEW_MARGIN_MS);
    const q = query(
      collection(db, 'holds'),
      where('hold_status', '==', 'active'),
      where('hold_expires_at', '<=', safeCutoff),
      limit(20)
    );

    const snap = await getDocs(q);
    let releasedCount = 0;

    for (const holdDoc of snap.docs) {
      try {
        await runTransaction(db, async (tx) => {
          const freshHold = await tx.get(holdDoc.ref);
          if (!freshHold.exists() || freshHold.data().hold_status !== 'active') return;

          const data = freshHold.data();
          const itemRef = doc(db, 'items', data.item_id);
          const reqRef = doc(db, 'users', data.requester_id);
          const meetupId =
            typeof data.meetup_summary?.meetup_id === 'string' && data.meetup_summary.meetup_id
              ? data.meetup_summary.meetup_id
              : holdDoc.id;
          const meetupRef = doc(db, 'meetups', meetupId);

          const [itemSnap, reqSnap, meetupSnap] = await Promise.all([
            tx.get(itemRef),
            tx.get(reqRef),
            tx.get(meetupRef),
          ]);
          const nowServer = serverTimestamp();

          tx.update(holdDoc.ref, {
            hold_status: 'expired',
            cancel_reason: 'Tự động giải phóng do quá hạn giữ chỗ 24-48h',
            updated_at: nowServer,
          });

          if (itemSnap.exists() && itemSnap.data().active_hold_id === holdDoc.id) {
            tx.update(itemRef, {
              item_status: 'available',
              active_hold_id: null,
              updated_at: nowServer,
            });
          }

          if (meetupSnap.exists()) {
            tx.update(meetupRef, {
              status: 'cancelled',
              updated_at: nowServer,
            });
          }

          if (reqSnap.exists()) {
            const reqData = reqSnap.data();
            applyTrustScoreDeltaInTx({
              tx,
              userRef: reqRef,
              userData: reqData,
              delta: -10,
              eventType: 'EXPIRED_HOLD',
              referenceId: holdDoc.id,
              holdRefId: holdDoc.id,
              nextActiveHoldsCount: computeDecrementedActiveHoldsCount(reqData),
              description: `Trừ 10 điểm do quá hạn giữ chỗ 24-48h: ${data.item_title}`,
              nowServer,
            });
          }
        });
        releasedCount++;
      } catch {

      }
    }
    return releasedCount;
  } finally {
    isReleasingExpiredHolds = false;
  }
}

export function validateRoleAssignment(params: {
  actorRole: UserRole;
  actorStatus?: string;
  actorUid: string;
  targetUid: string;
  targetEmail: string;
  targetStatus: string;
  nextRole: UserRole;
}): void {
  const { actorRole, actorStatus = 'active', actorUid, targetUid, targetEmail, targetStatus, nextRole } =
    params;
  if (actorRole !== 'admin' || actorStatus !== 'active') {
    throw new Error('Chỉ Quản trị viên (Admin) đang hoạt động mới có quyền bổ nhiệm hoặc xóa quyền Manager.');
  }
  if (actorUid === targetUid) {
    throw new Error('Bạn không thể tự thay đổi chức vụ của chính mình.');
  }
  if (isRootBootstrapAdminEmail(targetEmail)) {
    throw new Error('Không thể thay đổi hoặc xóa quyền của Admin gốc hệ thống.');
  }
  if (!['student', 'manager', 'admin'].includes(nextRole)) {
    throw new Error('Chức vụ được chọn không hợp lệ.');
  }
  if (nextRole !== 'student' && targetStatus !== 'active') {
    throw new Error(
      'Tài khoản này đang bị tạm khóa nên không thể bổ nhiệm làm Manager/Admin. Hãy mở khóa tài khoản trước.'
    );
  }
}

export async function moderateItemWithBatch(
  itemId: string,
  adminUid: string,
  action: 'approve' | 'reject' | 'hide',
  reason: string
): Promise<void> {
  const itemRef = doc(db, 'items', itemId);
  const logRef = doc(collection(db, 'items', itemId, 'moderation_logs'));
  const cleanReason = reason.trim().slice(0, 500);

  await runTransaction(db, async (tx) => {
    const itemSnap = await tx.get(itemRef);
    if (!itemSnap.exists()) {
      throw new Error('Bài đăng không còn tồn tại trên hệ thống.');
    }
    const itemData = itemSnap.data();
    const sellerId = itemData.seller_id || itemData.sellerId;
    if (typeof sellerId !== 'string' || !sellerId) {
      throw new Error('Bài đăng không có thông tin người đăng hợp lệ.');
    }
    if (itemData.item_status === 'held' || itemData.item_status === 'completed') {
      throw new Error(
        'Không thể thay đổi kiểm duyệt khi vật phẩm đang được sinh viên giữ chỗ hoặc đã trao đổi hoàn tất.'
      );
    }

    const nowServer = serverTimestamp();
    if (action === 'approve') {
      tx.update(itemRef, {
        moderation_status: 'approved',
        item_status: 'available',
        reject_reason: null,
        updated_at: nowServer,
      });
    } else if (action === 'reject') {
      tx.update(itemRef, {
        moderation_status: 'rejected',
        reject_reason: cleanReason || 'Không đạt tiêu chuẩn kiểm duyệt nội dung trường học',
        updated_at: nowServer,
      });
    } else {
      tx.update(itemRef, {
        item_status: 'hidden',
        reject_reason: cleanReason || 'Đã ẩn bởi Ban kiểm duyệt',
        updated_at: nowServer,
      });
    }

    tx.set(logRef, {
      admin_id: adminUid,
      action,
      reason: cleanReason,
      created_at: nowServer,
    });

    const notificationType =
      action === 'approve' ? 'item_approved' : action === 'reject' ? 'item_rejected' : 'item_hidden';
    const notificationMessage =
      action === 'approve'
        ? `Bài đăng "${itemData.title}" đã được duyệt và công khai.`
        : action === 'reject'
          ? `Bài đăng "${itemData.title}" đã bị từ chối.${cleanReason ? ` Lý do: ${cleanReason}` : ''}`
          : `Bài đăng "${itemData.title}" đã bị ẩn.${cleanReason ? ` Lý do: ${cleanReason}` : ''}`;
    tx.set(doc(db, 'users', sellerId, 'notifications', logRef.id), {
      type: notificationType,
      title: action === 'approve' ? 'Bài đăng đã được duyệt' : action === 'reject' ? 'Bài đăng bị từ chối' : 'Bài đăng đã bị ẩn',
      message: notificationMessage.slice(0, 500),
      actor_uid: adminUid,
      resource_id: itemId,
      created_at: nowServer,
      is_read: false,
    });
  });
}

export async function reportItem(
  itemId: string,
  reporter: UserProfile,
  reason: ItemReportReason,
  details: string
): Promise<void> {
  if (reporter.role !== 'student' || reporter.status !== 'active') {
    throw new Error('Chỉ sinh viên đang hoạt động mới có thể báo cáo bài đăng.');
  }
  const cleanDetails = details.trim().slice(0, 500);
  const reportRef = doc(db, 'item_reports', `${itemId}_${reporter.uid}`);
  const staffNotificationRef = doc(db, 'staff_notifications', reportRef.id);
  const itemRef = doc(db, 'items', itemId);

  await runTransaction(db, async (tx) => {
    const [itemSnap, reportSnap] = await Promise.all([tx.get(itemRef), tx.get(reportRef)]);
    if (!itemSnap.exists()) {
      throw new Error('Bài đăng không còn tồn tại.');
    }
    if (itemSnap.data().seller_id === reporter.uid) {
      throw new Error('Bạn không thể báo cáo bài đăng của chính mình.');
    }
    if (itemSnap.data().moderation_status !== 'approved' || itemSnap.data().item_status === 'hidden') {
      throw new Error('Chỉ có thể báo cáo bài đăng đang công khai.');
    }
    if (reportSnap.exists()) {
      throw new Error('Bạn đã gửi báo cáo cho bài đăng này. Admin/Manager đang xử lý.');
    }

    const nowServer = serverTimestamp();
    tx.set(reportRef, {
      item_id: itemId,
      item_title: itemSnap.data().title,
      reporter_uid: reporter.uid,
      reporter_name: reporter.full_name.trim().slice(0, 100) || 'Sinh viên',
      reason,
      details: cleanDetails,
      status: 'open',
      resolved_by_uid: null,
      resolution_note: '',
      created_at: nowServer,
      updated_at: nowServer,
    });
    tx.set(staffNotificationRef, {
      type: 'new_report',
      title: 'Báo cáo bài đăng mới',
      message: `${reporter.full_name.trim() || 'Sinh viên'} đã báo cáo "${itemSnap.data().title}".`,
      actor_uid: reporter.uid,
      resource_id: reportRef.id,
      created_at: nowServer,
      is_read: false,
    });
  });
}

export async function setUserAccountStatusByAdmin(
  targetUid: string,
  status: 'active' | 'suspended' | 'banned',
  actorUid?: string
): Promise<void> {
  const targetRef = doc(db, 'users', targetUid);

  await runTransaction(db, async (tx) => {
    const targetSnap = await tx.get(targetRef);
    if (!targetSnap.exists()) {
      throw new Error('Không tìm thấy hồ sơ người dùng trên Firestore.');
    }
    const raw = targetSnap.data();
    if (actorUid && actorUid === targetUid) {
      throw new Error('Bạn không thể tự khóa tài khoản của chính mình.');
    }
    if (isRootBootstrapAdminEmail(raw.email)) {
      throw new Error('Không thể khóa tài khoản Admin gốc của hệ thống.');
    }

    const patch: Record<string, unknown> = {
      status,
      suspended_until:
        status === 'suspended'
          ? Timestamp.fromDate(new Date(Date.now() + LOCK_DURATION_MS))
          : null,
      updated_at: serverTimestamp(),
    };
    // Nếu khóa tài khoản đang giữ chức vụ Manager thì tự động thu hồi về Sinh viên & tắt quyền xem chat
    if (status !== 'active') {
      patch.can_manage_support_chats = false;
      if (raw.role === 'manager') {
        patch.role = 'student';
      }
    }
    tx.update(targetRef, patch);
  });
}

export async function reactivateExpiredSuspensionIfNeeded(targetUid: string): Promise<boolean> {
  const targetRef = doc(db, 'users', targetUid);

  return runTransaction(db, async (tx) => {
    const targetSnap = await tx.get(targetRef);
    if (!targetSnap.exists()) return false;

    const target = targetSnap.data();
    const suspendedUntil = target.suspended_until;
    if (
      target.status !== 'suspended' ||
      !suspendedUntil ||
      typeof suspendedUntil.toMillis !== 'function' ||
      suspendedUntil.toMillis() > Date.now()
    ) {
      return false;
    }

    tx.update(targetRef, {
      status: 'active',
      suspended_until: null,
      updated_at: serverTimestamp(),
    });
    return true;
  });
}

export async function updateStudentAccountByManager(
  targetUid: string,
  profile: UserProfile,
  fullName: string
): Promise<void> {
  if (profile.role !== 'manager' || profile.status !== 'active') {
    throw new Error('Chỉ Manager đang hoạt động mới được quản lý tài khoản Sinh viên.');
  }
  const cleanName = fullName.trim();
  if (!cleanName || cleanName.length > 100) {
    throw new Error('Họ tên không hợp lệ.');
  }

  await updateDoc(doc(db, 'users', targetUid), {
    full_name: cleanName,
    updated_at: serverTimestamp(),
  });
}

export async function setStudentAccountStatusByManager(
  targetUid: string,
  status: 'active' | 'suspended',
  profile: UserProfile
): Promise<void> {
  if (profile.role !== 'manager' || profile.status !== 'active') {
    throw new Error('Chỉ Manager đang hoạt động mới được quản lý tài khoản Sinh viên.');
  }
  await updateDoc(doc(db, 'users', targetUid), {
    status,
    suspended_until:
      status === 'suspended'
        ? Timestamp.fromDate(new Date(Date.now() + LOCK_DURATION_MS))
        : null,
    updated_at: serverTimestamp(),
  });
}

export async function setUserRoleByAdmin(
  targetUid: string,
  role: UserRole,
  actorUid?: string
): Promise<void> {
  const targetRef = doc(db, 'users', targetUid);

  await runTransaction(db, async (tx) => {
    const targetSnap = await tx.get(targetRef);
    if (!targetSnap.exists()) {
      throw new Error(
        'Không tìm thấy hồ sơ người dùng trên Firestore (tài khoản cần đăng nhập ít nhất 1 lần để khởi tạo hồ sơ).'
      );
    }

    const raw = targetSnap.data();
    const targetEmail = typeof raw.email === 'string' ? raw.email : '';
    const targetStatus = typeof raw.status === 'string' ? raw.status : 'active';

    validateRoleAssignment({
      actorRole: 'admin',
      actorStatus: 'active',
      actorUid: actorUid || '',
      targetUid,
      targetEmail,
      targetStatus,
      nextRole: role,
    });

    const nowServer = serverTimestamp();
    const repairPatch: Record<string, unknown> = {
      role,
      can_manage_support_chats: false,
      updated_at: nowServer,
    };

    if (typeof raw.student_id_code !== 'string') {
      repairPatch.student_id_code =
        targetEmail.split('@')[0]?.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12) || 'SV00000';
    }
    if (typeof raw.full_name !== 'string' || !raw.full_name.trim()) {
      repairPatch.full_name = 'Sinh viên';
    }
    if (typeof raw.current_trust_score !== 'number') {
      repairPatch.current_trust_score = 100;
    }
    if (typeof raw.status !== 'string') {
      repairPatch.status = 'active';
    }
    if (!raw.created_at) {
      repairPatch.created_at = nowServer;
    }

    tx.update(targetRef, repairPatch);
  });
}

export async function toggleCatalogActiveByAdmin(
  collectionName: 'categories' | 'subjects' | 'meetup_locations',
  docId: string,
  isActive: boolean
): Promise<void> {
  await updateDoc(doc(db, collectionName, docId), {
    is_active: isActive,
  });
}

export async function adjustTrustScoreByAdmin(
  targetUid: string,
  delta: number,
  eventType: 'NO_SHOW' | 'ADMIN_ADJUST',
  description: string,
  referenceId: string | null = null
): Promise<void> {
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100) {
    throw new Error('Điểm điều chỉnh phải là số nguyên từ -100 đến 100, không được bằng 0.');
  }

  const userRef = doc(db, 'users', targetUid);

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists()) throw new Error('Không tìm thấy sinh viên.');
    if (snap.data().role !== 'student') throw new Error('Chỉ được điều chỉnh điểm của Sinh viên.');

    applyTrustScoreDeltaInTx({
      tx,
      userRef,
      userData: snap.data(),
      delta,
      eventType,
      referenceId,
      description: description.trim(),
      nowServer: serverTimestamp(),
    });
  });
}
