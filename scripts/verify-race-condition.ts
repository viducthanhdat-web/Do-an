import assert from 'node:assert/strict';
import { validateHoldWindow, validateRoleAssignment } from '../src/lib/exchangeService';
import { toSlugVi } from '../src/lib/utils';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  hasActiveManagerAccess,
  hasStaffAccess,
  isEduVnEmail,
  isRootBootstrapAdminEmail,
  UserRole,
  UserStatus,
} from '../src/types/schema';

type DocMap = Map<string, { version: number; data: Record<string, any> }>;

interface SimStore {
  users: DocMap;
  items: DocMap;
  holds: DocMap;
  meetups: DocMap;
  transactions: DocMap;
  trustHistory: Array<{ uid: string; logId?: string; data: Record<string, any> }>;
  nextId: number;
}

class OccConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OccConflictError';
  }
}

function createInitialStore(): SimStore {
  const users: DocMap = new Map();
  users.set('seller_01', {
    version: 1,
    data: {
      uid: 'seller_01',
      full_name: 'Nguyễn Văn Seller',
      current_trust_score: 120,
      status: 'active',
      hold_locked_until: null,
    },
  });

  for (let i = 1; i <= 10; i++) {
    const uid = `student_${String(i).padStart(2, '0')}`;
    users.set(uid, {
      version: 1,
      data: {
        uid,
        full_name: `Sinh viên ${i}`,
        current_trust_score: 100,
        status: 'active',
        hold_locked_until: null,
      },
    });
  }

  users.set('student_low_trust', {
    version: 1,
    data: {
      uid: 'student_low_trust',
      full_name: 'Sinh viên Bị Khóa',
      current_trust_score: 45,
      status: 'active',
      hold_locked_until: null,
    },
  });

  const items: DocMap = new Map();
  items.set('item_01', {
    version: 1,
    data: {
      id: 'item_01',
      seller_id: 'seller_01',
      seller_summary: { full_name: 'Nguyễn Văn Seller', trust_score: 120, avatar_url: '' },
      title: 'Giáo trình Cơ sở dữ liệu (Tặng 0đ)',
      price: 0,
      moderation_status: 'approved',
      item_status: 'available',
      active_hold_id: null,
    },
  });

  return {
    users,
    items,
    holds: new Map(),
    meetups: new Map(),
    transactions: new Map(),
    trustHistory: [],
    nextId: 1,
  };
}

type CollectionName = 'users' | 'items' | 'holds' | 'meetups' | 'transactions';

interface SimTx {
  get: (col: CollectionName, id: string) => Promise<Record<string, any> | null>;
  set: (col: CollectionName, id: string, data: Record<string, any>) => void;
  update: (col: CollectionName, id: string, patch: Record<string, any>) => void;
  recordTrustLog: (uid: string, data: Record<string, any>, logId?: string) => void;
}

async function runSimulatedTransaction<T>(
  store: SimStore,
  fn: (tx: SimTx) => Promise<T>,
  maxAttempts = 5
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const readVersions = new Map<string, number>();
    const pendingWrites: Array<() => void> = [];

    const tx: SimTx = {
      async get(col, id) {

        await Promise.resolve();
        const key = `${col}/${id}`;
        const entry = store[col].get(id);
        if (!readVersions.has(key)) {
          readVersions.set(key, entry ? entry.version : 0);
        }
        return entry ? structuredClone(entry.data) : null;
      },
      set(col, id, data) {
        pendingWrites.push(() => {
          const prev = store[col].get(id);
          store[col].set(id, {
            version: (prev?.version ?? 0) + 1,
            data: structuredClone(data),
          });
        });
      },
      update(col, id, patch) {
        pendingWrites.push(() => {
          const prev = store[col].get(id);
          if (!prev) throw new Error(`Document ${col}/${id} does not exist`);
          store[col].set(id, {
            version: prev.version + 1,
            data: { ...structuredClone(prev.data), ...structuredClone(patch) },
          });
        });
      },
      recordTrustLog(uid, data, logId) {
        pendingWrites.push(() => {
          store.trustHistory.push({ uid, logId, data: structuredClone(data) });
        });
      },
    };

    const result = await fn(tx);

    // Pha Commit nguyên tử trong JS event loop: đối chiếu toàn bộ version đã đọc
    let conflicted = false;
    for (const [key, expectedVersion] of readVersions.entries()) {
      const [col, id] = key.split('/') as [CollectionName, string];
      const currentVersion = store[col].get(id)?.version ?? 0;
      if (currentVersion !== expectedVersion) {
        conflicted = true;
        break;
      }
    }

    if (conflicted) {
      if (attempt === maxAttempts) {
        throw new OccConflictError('OCC conflict: quá số lần retry giao dịch.');
      }
      continue;
    }

    for (const apply of pendingWrites) {
      apply();
    }
    return result;
  }

  throw new OccConflictError('Transaction failed after retries.');
}

async function placeHoldInSim(
  store: SimStore,
  params: {
    itemId: string;
    requesterId: string;
    holdDurationHours: 24 | 48;
    proposedTime: Date;
    nowMs?: number;
  }
): Promise<{ holdId: string }> {
  const nowMs = params.nowMs ?? Date.now();
  validateHoldWindow(params.holdDurationHours, params.proposedTime, nowMs);
  const newHoldId = `hold_${String(store.nextId++).padStart(3, '0')}`;

  return await runSimulatedTransaction(store, async (tx) => {
    const [reqData, itemData] = await Promise.all([
      tx.get('users', params.requesterId),
      tx.get('items', params.itemId),
    ]);

    if (!reqData) throw new Error('Không tìm thấy hồ sơ sinh viên.');
    if (reqData.status !== 'active') throw new Error('Tài khoản đang bị tạm khóa.');
    if ((reqData.current_trust_score ?? 100) < 50) {
      throw new Error('Điểm tín nhiệm dưới 50 nên quyền đặt giữ chỗ bị khóa (FR-07).');
    }
    if (!itemData) throw new Error('Vật phẩm không tồn tại.');
    if (itemData.seller_id === params.requesterId) {
      throw new Error('Bạn không thể tự đặt giữ chỗ vật phẩm của chính mình.');
    }
    if (itemData.moderation_status !== 'approved') {
      throw new Error('Vật phẩm chưa được kiểm duyệt.');
    }
    if (itemData.item_status !== 'available' || itemData.active_hold_id !== null) {
      throw new Error('Rất tiếc! Món đồ vừa được một sinh viên khác đặt giữ chỗ trước bạn.');
    }

    await tx.get('users', itemData.seller_id);
    const expiresAt = new Date(nowMs + params.holdDurationHours * 3600 * 1000);

    tx.set('holds', newHoldId, {
      id: newHoldId,
      item_id: params.itemId,
      item_title: itemData.title,
      seller_id: itemData.seller_id,
      requester_id: params.requesterId,
      hold_start_time: new Date(nowMs),
      hold_expires_at: expiresAt,
      hold_status: 'active',
      meetup_summary: {
        meetup_id: newHoldId,
        location_id: 'thu-vien-tang-2',
        location_name: 'Bàn tròn Thư viện Tầng 2',
        proposed_time: params.proposedTime,
        status: 'proposed',
        buyer_confirmed: false,
        note: '',
      },
    });

    tx.set('meetups', newHoldId, {
      hold_id: newHoldId,
      item_id: params.itemId,
      seller_id: itemData.seller_id,
      buyer_id: params.requesterId,
      status: 'proposed',
      proposed_time: params.proposedTime,
    });

    tx.update('items', params.itemId, {
      item_status: 'held',
      active_hold_id: newHoldId,
    });

    return { holdId: newHoldId };
  });
}

function applyTrustDeltaInSim(
  tx: SimTx,
  reqData: Record<string, any>,
  delta: number,
  eventType: 'COMPLETE_TX' | 'CANCEL_HOLD' | 'EXPIRED_HOLD',
  holdRefId: string,
  referenceId: string,
  nowMs = Date.now()
): void {
  const currentScore = reqData.current_trust_score ?? 100;
  const newBalance = Math.max(0, Math.min(200, currentScore + delta));
  const appliedDelta = newBalance - currentScore;

  const userPatch: Record<string, any> = {
    current_trust_score: newBalance,
    last_trust_ref_id: holdRefId,
  };
  if (newBalance < 50) {
    userPatch.hold_locked_until = new Date(nowMs + 7 * 24 * 3600 * 1000);
  }

  tx.update('users', reqData.uid, userPatch);
  tx.recordTrustLog(
    reqData.uid,
    {
      score_change: appliedDelta,
      balance_after: newBalance,
      event_type: eventType,
      reference_id: referenceId,
    },
    `${eventType}_${holdRefId}`
  );
}

async function completeHoldInSim(store: SimStore, holdId: string, actorUid: string): Promise<void> {
  await runSimulatedTransaction(store, async (tx) => {
    const holdData = await tx.get('holds', holdId);
    if (!holdData || holdData.hold_status !== 'active') {
      throw new Error('Phiên giữ chỗ này không còn hoạt động.');
    }
    if (actorUid !== holdData.seller_id) {
      throw new Error('Chỉ người đăng vật phẩm (Seller) mới có quyền xác nhận đã bàn giao hoàn tất (FR-06.1).');
    }

    const [itemData, reqData, meetupData] = await Promise.all([
      tx.get('items', holdData.item_id),
      tx.get('users', holdData.requester_id),
      tx.get('meetups', holdId),
    ]);

    tx.update('holds', holdId, { hold_status: 'converted' });
    if (itemData) {
      tx.update('items', holdData.item_id, {
        item_status: 'completed',
        active_hold_id: null,
      });
    }
    if (meetupData) {
      tx.update('meetups', holdId, { status: 'completed' });
    }

    const txId = `tx_${holdId}`;
    tx.set('transactions', txId, {
      hold_id: holdId,
      item_id: holdData.item_id,
      seller_id: holdData.seller_id,
      buyer_id: holdData.requester_id,
      current_status: 'completed',
    });

    if (reqData) {
      applyTrustDeltaInSim(tx, reqData, 5, 'COMPLETE_TX', holdId, txId);
    }
  });
}

async function cancelHoldInSim(
  store: SimStore,
  holdId: string,
  actorUid: string,
  nowMs = Date.now()
): Promise<void> {
  await runSimulatedTransaction(store, async (tx) => {
    const holdData = await tx.get('holds', holdId);
    if (!holdData || holdData.hold_status !== 'active') {
      throw new Error('Phiên giữ chỗ này không còn hoạt động.');
    }
    if (actorUid !== holdData.requester_id && actorUid !== holdData.seller_id) {
      throw new Error('Bạn không có quyền hủy phiên giữ chỗ này.');
    }

    const [itemData, reqData, meetupData] = await Promise.all([
      tx.get('items', holdData.item_id),
      tx.get('users', holdData.requester_id),
      tx.get('meetups', holdId),
    ]);

    tx.update('holds', holdId, { hold_status: 'cancelled' });
    if (itemData && itemData.active_hold_id === holdId) {
      tx.update('items', holdData.item_id, {
        item_status: 'available',
        active_hold_id: null,
      });
    }
    if (meetupData) {
      tx.update('meetups', holdId, { status: 'cancelled' });
    }

    if (actorUid === holdData.requester_id && reqData) {
      applyTrustDeltaInSim(tx, reqData, -10, 'CANCEL_HOLD', holdId, holdId, nowMs);
    }
  });
}

async function expireHoldInSim(store: SimStore, holdId: string, nowMs = Date.now()): Promise<void> {
  await runSimulatedTransaction(store, async (tx) => {
    const holdData = await tx.get('holds', holdId);
    if (!holdData || holdData.hold_status !== 'active') {
      throw new Error('Phiên giữ chỗ này không còn hoạt động.');
    }
    if (holdData.hold_expires_at.getTime() > nowMs) {
      throw new Error('Phiên giữ chỗ chưa quá hạn.');
    }

    const [itemData, reqData, meetupData] = await Promise.all([
      tx.get('items', holdData.item_id),
      tx.get('users', holdData.requester_id),
      tx.get('meetups', holdId),
    ]);

    tx.update('holds', holdId, { hold_status: 'expired' });
    if (itemData && itemData.active_hold_id === holdId) {
      tx.update('items', holdData.item_id, {
        item_status: 'available',
        active_hold_id: null,
      });
    }
    if (meetupData) {
      tx.update('meetups', holdId, { status: 'cancelled' });
    }

    if (reqData) {
      applyTrustDeltaInSim(tx, reqData, -10, 'EXPIRED_HOLD', holdId, holdId, nowMs);
    }
  });
}

async function main() {
  console.log('=== UniExchange TV1 Automated Verification (WBS 4.2 / NFR-01) ===\n');
  const baseNow = Date.now();
  const validMeetup = new Date(baseNow + 12 * 3600 * 1000);

  // Scenario 1: 10 concurrent hold requests on the exact same item
  const store1 = createInitialStore();
  const concurrentRequests = Array.from({ length: 10 }, (_, idx) =>
    placeHoldInSim(store1, {
      itemId: 'item_01',
      requesterId: `student_${String(idx + 1).padStart(2, '0')}`,
      holdDurationHours: 48,
      proposedTime: validMeetup,
      nowMs: baseNow,
    })
  );

  const results = await Promise.allSettled(concurrentRequests);
  const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ holdId: string }> => r.status === 'fulfilled');
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

  assert.equal(fulfilled.length, 1, `Expected exactly 1 winner, got ${fulfilled.length}`);
  assert.equal(rejected.length, 9, `Expected exactly 9 rejected requests, got ${rejected.length}`);

  const winnerHoldId = fulfilled[0].value.holdId;
  const itemState = store1.items.get('item_01')!.data;
  const holdState = store1.holds.get(winnerHoldId)!.data;
  assert.equal(itemState.item_status, 'held');
  assert.equal(itemState.active_hold_id, winnerHoldId);
  assert.equal(holdState.hold_status, 'active');
  assert.equal(store1.holds.size, 1);
  console.log(`[PASS] Scenario 1: Concurrent Race Condition (10 requests -> 1 winner [${winnerHoldId}], 9 rejected)`);

  // Scenario 2: Self-Reservation Block
  const store2 = createInitialStore();
  await assert.rejects(
    () =>
      placeHoldInSim(store2, {
        itemId: 'item_01',
        requesterId: 'seller_01',
        holdDurationHours: 24,
        proposedTime: validMeetup,
        nowMs: baseNow,
      }),
    /không thể tự đặt giữ chỗ/
  );
  assert.equal(store2.items.get('item_01')!.data.item_status, 'available');
  console.log('[PASS] Scenario 2: Self-Reservation Block (FR-05)');

  // Scenario 3: Trust Score Lock (< 50)
  const store3 = createInitialStore();
  await assert.rejects(
    () =>
      placeHoldInSim(store3, {
        itemId: 'item_01',
        requesterId: 'student_low_trust',
        holdDurationHours: 24,
        proposedTime: validMeetup,
        nowMs: baseNow,
      }),
    /dưới 50/
  );
  assert.equal(store3.holds.size, 0);
  console.log('[PASS] Scenario 3: Trust Score Lock < 50 (FR-07)');

  // Scenario 4: Hold Window Validation (FR-05.2)
  assert.throws(
    () => validateHoldWindow(24, new Date(baseNow + 36 * 3600 * 1000), baseNow),
    /khung giữ chỗ 24 giờ/
  );
  assert.doesNotThrow(() => validateHoldWindow(24, new Date(baseNow + 20 * 3600 * 1000), baseNow));
  console.log('[PASS] Scenario 4: Hold Window Validation (24h rejects +36h, accepts +20h)');

  // Scenario 5: Anti-Self-Completion (FR-06.1)
  const winnerUid = holdState.requester_id;
  await assert.rejects(() => completeHoldInSim(store1, winnerHoldId, winnerUid), /Chỉ người đăng vật phẩm/);
  await completeHoldInSim(store1, winnerHoldId, 'seller_01');
  assert.equal(store1.holds.get(winnerHoldId)!.data.hold_status, 'converted');
  assert.equal(store1.items.get('item_01')!.data.item_status, 'completed');
  assert.equal(store1.users.get(winnerUid)!.data.current_trust_score, 105);
  assert.equal(store1.users.get(winnerUid)!.data.last_trust_ref_id, winnerHoldId);
  console.log('[PASS] Scenario 5: Anti-Self-Completion & Seller Finalization (+5 trust score)');

  // Scenario 6: Cancel Hold & Re-acquisition (CANCEL_HOLD)
  const store6 = createInitialStore();
  const { holdId: cancelHoldId } = await placeHoldInSim(store6, {
    itemId: 'item_01',
    requesterId: 'student_01',
    holdDurationHours: 24,
    proposedTime: validMeetup,
    nowMs: baseNow,
  });
  await assert.rejects(
    () => cancelHoldInSim(store6, cancelHoldId, 'student_02', baseNow),
    /không có quyền hủy/
  );
  await cancelHoldInSim(store6, cancelHoldId, 'student_01', baseNow);
  assert.equal(store6.holds.get(cancelHoldId)!.data.hold_status, 'cancelled');
  assert.equal(store6.items.get('item_01')!.data.item_status, 'available');
  assert.equal(store6.items.get('item_01')!.data.active_hold_id, null);
  assert.equal(store6.meetups.get(cancelHoldId)!.data.status, 'cancelled');
  assert.equal(store6.users.get('student_01')!.data.current_trust_score, 90);
  assert.equal(store6.users.get('student_01')!.data.last_trust_ref_id, cancelHoldId);
  const cancelLog = store6.trustHistory.find((entry) => entry.logId === `CANCEL_HOLD_${cancelHoldId}`);
  assert.ok(cancelLog, 'Expected deterministic CANCEL_HOLD ledger entry');
  assert.equal(cancelLog.data.score_change, -10);
  assert.equal(cancelLog.data.balance_after, 90);

  const { holdId: reacquiredHoldId } = await placeHoldInSim(store6, {
    itemId: 'item_01',
    requesterId: 'student_02',
    holdDurationHours: 24,
    proposedTime: validMeetup,
    nowMs: baseNow,
  });
  assert.equal(store6.items.get('item_01')!.data.item_status, 'held');
  assert.equal(store6.items.get('item_01')!.data.active_hold_id, reacquiredHoldId);
  console.log('[PASS] Scenario 6: Hold Cancellation (-10 trust, deterministic ledger) & Re-acquisition');

  // Scenario 7: Expired Hold Penalty + Auto-Lock (< 50) + Clamped appliedDelta + toSlugVi
  const store7 = createInitialStore();
  store7.users.get('student_03')!.data.current_trust_score = 55;
  const { holdId: expiredHoldId } = await placeHoldInSim(store7, {
    itemId: 'item_01',
    requesterId: 'student_03',
    holdDurationHours: 24,
    proposedTime: validMeetup,
    nowMs: baseNow,
  });
  const afterExpiryMs = baseNow + 24 * 3600 * 1000 + 60_000;
  await expireHoldInSim(store7, expiredHoldId, afterExpiryMs);
  assert.equal(store7.holds.get(expiredHoldId)!.data.hold_status, 'expired');
  assert.equal(store7.items.get('item_01')!.data.item_status, 'available');
  assert.equal(store7.items.get('item_01')!.data.active_hold_id, null);
  assert.equal(store7.meetups.get(expiredHoldId)!.data.status, 'cancelled');
  assert.equal(store7.users.get('student_03')!.data.current_trust_score, 45);
  assert.equal(store7.users.get('student_03')!.data.last_trust_ref_id, expiredHoldId);
  assert.ok(store7.users.get('student_03')!.data.hold_locked_until instanceof Date);
  const expiredLog = store7.trustHistory.find((entry) => entry.logId === `EXPIRED_HOLD_${expiredHoldId}`);
  assert.ok(expiredLog, 'Expected deterministic EXPIRED_HOLD ledger entry');
  assert.equal(expiredLog.data.score_change, -10);
  assert.equal(expiredLog.data.balance_after, 45);
  await assert.rejects(
    () =>
      placeHoldInSim(store7, {
        itemId: 'item_01',
        requesterId: 'student_03',
        holdDurationHours: 24,
        proposedTime: new Date(afterExpiryMs + 12 * 3600 * 1000),
        nowMs: afterExpiryMs,
      }),
    /dưới 50/
  );

  store7.users.get('student_04')!.data.current_trust_score = 198;
  const { holdId: capHoldId } = await placeHoldInSim(store7, {
    itemId: 'item_01',
    requesterId: 'student_04',
    holdDurationHours: 24,
    proposedTime: new Date(afterExpiryMs + 12 * 3600 * 1000),
    nowMs: afterExpiryMs,
  });
  await completeHoldInSim(store7, capHoldId, 'seller_01');
  assert.equal(store7.users.get('student_04')!.data.current_trust_score, 200);
  assert.equal(store7.users.get('student_04')!.data.last_trust_ref_id, capHoldId);
  const capLog = store7.trustHistory.find((entry) => entry.logId === `COMPLETE_TX_${capHoldId}`);
  assert.ok(capLog, 'Expected deterministic COMPLETE_TX ledger entry');
  assert.equal(capLog.data.score_change, 2);
  assert.equal(toSlugVi('Sảnh Giảng Đường Đôi Nhà B'), 'sanh-giang-duong-doi-nha-b');
  console.log('[PASS] Scenario 7: Hold Expiry (< 50 lock), Clamped appliedDelta (+2 at 198->200), & toSlugVi');

  // Scenario 8: Admin Appointing / Revoking Manager & Role Boundary Invariants
  assert.equal(isRootBootstrapAdminEmail('  ViDucThanhDat3@gmail.com '), true);
  assert.equal(isRootBootstrapAdminEmail('manager@gmail.com'), false);

  // 8a. Non-admin (student or manager) cannot appoint or revoke roles
  assert.throws(
    () =>
      validateRoleAssignment({
        actorRole: 'manager',
        actorStatus: 'active',
        actorUid: 'mgr_01',
        targetUid: 'student_01',
        targetEmail: 'sv01@ut.edu.vn',
        targetStatus: 'active',
        nextRole: 'manager',
      }),
    /Chỉ Quản trị viên/
  );
  assert.throws(
    () =>
      validateRoleAssignment({
        actorRole: 'student',
        actorStatus: 'active',
        actorUid: 'student_02',
        targetUid: 'student_01',
        targetEmail: 'sv01@ut.edu.vn',
        targetStatus: 'active',
        nextRole: 'manager',
      }),
    /Chỉ Quản trị viên/
  );

  // 8b. Admin cannot change own role or demote Root Bootstrap Admin
  assert.throws(
    () =>
      validateRoleAssignment({
        actorRole: 'admin',
        actorStatus: 'active',
        actorUid: 'admin_root',
        targetUid: 'admin_root',
        targetEmail: BOOTSTRAP_ADMIN_EMAIL,
        targetStatus: 'active',
        nextRole: 'student',
      }),
    /chính mình/
  );
  assert.throws(
    () =>
      validateRoleAssignment({
        actorRole: 'admin',
        actorStatus: 'active',
        actorUid: 'admin_02',
        targetUid: 'admin_root',
        targetEmail: BOOTSTRAP_ADMIN_EMAIL,
        targetStatus: 'active',
        nextRole: 'manager',
      }),
    /Admin gốc/
  );

  // 8c. Admin cannot appoint a suspended/banned account as Manager
  assert.throws(
    () =>
      validateRoleAssignment({
        actorRole: 'admin',
        actorStatus: 'active',
        actorUid: 'admin_root',
        targetUid: 'student_suspended',
        targetEmail: 'locked@ut.edu.vn',
        targetStatus: 'suspended',
        nextRole: 'manager',
      }),
    /tạm khóa/
  );

  // 8d. Valid appointment -> active Manager access -> auto-revoke on suspension / explicit revocation
  const candidate: { role: UserRole; status: UserStatus } = { role: 'student', status: 'active' };
  assert.equal(hasActiveManagerAccess(candidate), false);
  assert.equal(hasStaffAccess(candidate), false);

  assert.doesNotThrow(() =>
    validateRoleAssignment({
      actorRole: 'admin',
      actorStatus: 'active',
      actorUid: 'admin_root',
      targetUid: 'student_01',
      targetEmail: 'manager@gmail.com',
      targetStatus: candidate.status,
      nextRole: 'manager',
    })
  );
  candidate.role = 'manager';
  assert.equal(hasActiveManagerAccess(candidate), true);
  assert.equal(hasStaffAccess(candidate), true);

  // If account becomes suspended, Manager access must immediately be false
  candidate.status = 'suspended';
  assert.equal(hasActiveManagerAccess(candidate), false);
  assert.equal(hasStaffAccess(candidate), false);

  // Explicit revocation back to student
  candidate.status = 'active';
  assert.doesNotThrow(() =>
    validateRoleAssignment({
      actorRole: 'admin',
      actorStatus: 'active',
      actorUid: 'admin_root',
      targetUid: 'student_01',
      targetEmail: 'manager@gmail.com',
      targetStatus: candidate.status,
      nextRole: 'student',
    })
  );
  candidate.role = 'student';
  assert.equal(hasActiveManagerAccess(candidate), false);
  assert.equal(hasStaffAccess(candidate), false);
  console.log('[PASS] Scenario 8: Admin Appoints/Revokes Manager, Root Admin Protection & Active-Status Invariants');

  // Scenario 9: School email domain validation
  assert.equal(isEduVnEmail('student@university.edu.vn'), true);
  assert.equal(isEduVnEmail('student@dept.university.edu.vn'), true);
  assert.equal(isEduVnEmail(' Student@University.EDU.VN '), true);
  assert.equal(isEduVnEmail('student@gmail.com'), false);
  assert.equal(isEduVnEmail('student@edu.vn'), false);
  assert.equal(isEduVnEmail('student@university.edu.vn.example.com'), false);
  assert.equal(isEduVnEmail('student @university.edu.vn'), false);
  console.log('[PASS] Scenario 9: .edu.vn email validation and non-school rejection');

  console.log('\nALL 9 SCENARIOS PASSED.');
}

main().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
