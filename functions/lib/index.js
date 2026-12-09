"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scheduledHoldAutoRelease = exports.createHoldOrder = exports.deleteManagedAccount = exports.setContactBlacklist = exports.createManagedAccount = void 0;
const app_1 = require("firebase-admin/app");
const auth_1 = require("firebase-admin/auth");
const firestore_1 = require("firebase-admin/firestore");
const v2_1 = require("firebase-functions/v2");
const https_1 = require("firebase-functions/v2/https");
const scheduler_1 = require("firebase-functions/v2/scheduler");
(0, v2_1.setGlobalOptions)({ region: "asia-east1", maxInstances: 10 });
const app = (0, app_1.initializeApp)();
const adminAuth = (0, auth_1.getAuth)(app);
const FIRESTORE_DATABASE_ID = process.env.FIRESTORE_DATABASE_ID || "(default)";
const db = (0, firestore_1.getFirestore)(app, FIRESTORE_DATABASE_ID);
async function requireActiveAdmin(request) {
    const auth = request.auth;
    const uid = auth?.uid;
    if (!uid || !auth) {
        throw new https_1.HttpsError("unauthenticated", "Vui lòng đăng nhập bằng tài khoản Admin.");
    }
    const email = typeof auth.token.email === "string" ? auth.token.email : "";
    const adminDoc = await db.collection("users").doc(uid).get();
    const isBootstrapAdmin = email.trim().toLowerCase() === "viducthanhdat3@gmail.com" &&
        auth.token.email_verified === true;
    if (!isBootstrapAdmin &&
        (!adminDoc.exists ||
            adminDoc.get("role") !== "admin" ||
            adminDoc.get("status") !== "active")) {
        throw new https_1.HttpsError("permission-denied", "Chỉ Admin đang hoạt động mới được quản lý tài khoản.");
    }
    return uid;
}
function normalizeEmail(value) {
    return typeof value === "string" ? value.trim().toLowerCase() : "";
}
function normalizePhone(value) {
    const phone = typeof value === "string" ? value.trim() : "";
    if (!/^\+?[\d\s()-]+$/.test(phone))
        return "";
    const digits = phone.replace(/[^\d]/g, "");
    if (phone.startsWith("+"))
        return `+${digits}`;
    if (digits.startsWith("0"))
        return `+84${digits.slice(1)}`;
    if (digits.startsWith("84"))
        return `+${digits}`;
    return "";
}
function isEmail(value) {
    return /^[^\s@/]+@[^\s@/]+\.[^\s@/.]+$/.test(value) && value.length <= 254;
}
function isE164Phone(value) {
    return /^\+[1-9]\d{7,14}$/.test(value);
}
async function isBlacklisted(kind, value) {
    const snapshot = await db.collection("blacklisted_contacts").doc(`${kind}_${value}`).get();
    return snapshot.exists;
}
exports.createManagedAccount = (0, https_1.onCall)(async (request) => {
    await requireActiveAdmin(request);
    const payload = request.data && typeof request.data === "object" ? request.data : {};
    const email = normalizeEmail(payload.email);
    const phone = normalizePhone(payload.phoneNumber);
    const fullName = typeof payload.fullName === "string" ? payload.fullName.trim() : "";
    const password = typeof payload.password === "string" ? payload.password : "";
    const role = payload.role;
    if (!isEmail(email) || password.length < 6 || password.length > 128) {
        throw new https_1.HttpsError("invalid-argument", "Email hoặc mật khẩu không hợp lệ (mật khẩu tối thiểu 6 ký tự).");
    }
    if (!isE164Phone(phone) || !fullName || fullName.length > 100) {
        throw new https_1.HttpsError("invalid-argument", "Họ tên hoặc số điện thoại không hợp lệ. Số điện thoại cần theo định dạng +84...");
    }
    if (!["student", "manager", "admin"].includes(role)) {
        throw new https_1.HttpsError("invalid-argument", "Vai trò tài khoản không hợp lệ.");
    }
    const [blockedEmail, blockedPhone] = await Promise.all([
        isBlacklisted("email", email),
        isBlacklisted("phone", phone),
    ]);
    if (blockedEmail || blockedPhone) {
        throw new https_1.HttpsError("failed-precondition", "Email hoặc số điện thoại này đang nằm trong danh sách đen.");
    }
    let createdUser;
    try {
        createdUser = await adminAuth.createUser({
            email,
            password,
            phoneNumber: phone,
            displayName: fullName,
        });
    }
    catch (error) {
        const authError = error;
        if (authError.code === "auth/email-already-exists" || authError.code === "auth/phone-number-already-exists") {
            throw new https_1.HttpsError("already-exists", "Email hoặc số điện thoại đã được sử dụng.");
        }
        console.error("Failed to create managed Firebase Auth account.", error);
        throw new https_1.HttpsError("internal", "Không thể tạo tài khoản xác thực.");
    }
    const now = firestore_1.Timestamp.now();
    const userRef = db.collection("users").doc(createdUser.uid);
    try {
        await userRef.create({
            uid: createdUser.uid,
            student_id_code: email.split("@")[0].replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 12) || "SV00000",
            email,
            full_name: fullName,
            phone_number: phone,
            avatar_url: "",
            role,
            can_manage_support_chats: false,
            current_trust_score: 100,
            status: "active",
            hold_locked_until: null,
            last_trust_ref_id: null,
            created_at: now,
            updated_at: now,
        });
    }
    catch (error) {
        await adminAuth.deleteUser(createdUser.uid);
        console.error("Failed to create managed Firestore user profile.", error);
        throw new https_1.HttpsError("internal", "Không thể tạo hồ sơ tài khoản.");
    }
    return { uid: createdUser.uid };
});
exports.setContactBlacklist = (0, https_1.onCall)(async (request) => {
    const adminUid = await requireActiveAdmin(request);
    const payload = request.data && typeof request.data === "object" ? request.data : {};
    const kind = payload.kind;
    const rawValue = typeof payload.value === "string" ? payload.value.trim() : "";
    const value = kind === "email" ? normalizeEmail(payload.value) : normalizePhone(payload.value);
    const reason = typeof payload.reason === "string" ? payload.reason.trim().slice(0, 300) : "";
    if ((kind !== "email" && kind !== "phone") || (kind === "email" ? !isEmail(value) : !isE164Phone(value))) {
        throw new https_1.HttpsError("invalid-argument", "Email hoặc số điện thoại không hợp lệ.");
    }
    let authUser = null;
    try {
        authUser = kind === "email"
            ? await adminAuth.getUserByEmail(value)
            : await adminAuth.getUserByPhoneNumber(value);
    }
    catch (error) {
        if (error.code !== "auth/user-not-found")
            throw error;
    }
    const contactValues = kind === "phone"
        ? [...new Set([value, rawValue.replace(/[ ()-]/g, "")])]
        : [value];
    const matchedUsers = await Promise.all(contactValues.map((contact) => db.collection("users").where(kind === "email" ? "email" : "phone_number", "==", contact).get()));
    const targetDocs = new Map();
    for (const result of matchedUsers) {
        for (const target of result.docs)
            targetDocs.set(target.id, target);
    }
    if (authUser) {
        const authProfile = await db.collection("users").doc(authUser.uid).get();
        if (authProfile.exists) {
            if (normalizeEmail(authProfile.get("email")) === "viducthanhdat3@gmail.com") {
                throw new https_1.HttpsError("failed-precondition", "Không thể đưa tài khoản Admin gốc vào danh sách đen.");
            }
            targetDocs.set(authProfile.id, authProfile);
        }
    }
    for (const target of targetDocs.values()) {
        if (normalizeEmail(target.get("email")) === "viducthanhdat3@gmail.com") {
            throw new https_1.HttpsError("failed-precondition", "Không thể đưa tài khoản Admin gốc vào danh sách đen.");
        }
    }
    const now = firestore_1.Timestamp.now();
    const batch = db.batch();
    for (const contact of contactValues) {
        batch.set(db.collection("blacklisted_contacts").doc(`${kind}_${contact}`), {
            kind,
            value: contact,
            reason,
            created_by: adminUid,
            created_at: now,
        });
    }
    for (const target of targetDocs.values()) {
        batch.set(target.ref, {
            status: "banned",
            is_blacklisted: true,
            can_manage_support_chats: false,
            updated_at: now,
        }, { merge: true });
    }
    await batch.commit();
    for (const target of targetDocs.values()) {
        try {
            await adminAuth.updateUser(target.id, { disabled: true });
        }
        catch (error) {
            if (error.code !== "auth/user-not-found")
                throw error;
        }
    }
    return { success: true };
});
exports.deleteManagedAccount = (0, https_1.onCall)(async (request) => {
    const adminUid = await requireActiveAdmin(request);
    const uid = typeof request.data?.uid === "string" ? request.data.uid.trim() : "";
    if (!uid || uid.length > 128) {
        throw new https_1.HttpsError("invalid-argument", "Mã tài khoản không hợp lệ.");
    }
    if (uid === adminUid) {
        throw new https_1.HttpsError("failed-precondition", "Bạn không thể xóa tài khoản Admin đang đăng nhập.");
    }
    const userRef = db.collection("users").doc(uid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
        throw new https_1.HttpsError("not-found", "Không tìm thấy tài khoản.");
    }
    if (normalizeEmail(userSnap.get("email")) === "viducthanhdat3@gmail.com") {
        throw new https_1.HttpsError("failed-precondition", "Không thể xóa tài khoản Admin gốc.");
    }
    const now = firestore_1.Timestamp.now();
    await userRef.update({
        account_deleted: true,
        status: "banned",
        role: "student",
        can_manage_support_chats: false,
        full_name: "Tài khoản đã xóa",
        email: `deleted-${uid}@deleted.invalid`,
        phone_number: "",
        avatar_url: "",
        updated_at: now,
    });
    await adminAuth.deleteUser(uid).catch((error) => {
        if (error.code !== "auth/user-not-found")
            throw error;
    });
    await db.recursiveDelete(db.collection("support_chats").doc(uid));
    return { success: true };
});
/**
 * FR-05 & NFR-01: Đặt giữ chỗ 24-48h & Tạo lịch hẹn nguyên tử chống Race Condition
 */
exports.createHoldOrder = (0, https_1.onCall)(async (request) => {
    const requesterId = request.auth?.uid;
    if (!requesterId) {
        throw new https_1.HttpsError("unauthenticated", "Vui lòng đăng nhập bằng tài khoản sinh viên!");
    }
    const payload = (request.data && typeof request.data === "object" ? request.data : {});
    const itemId = typeof payload.itemId === "string" ? payload.itemId.trim() : "";
    if (!itemId || itemId.length > 128) {
        throw new https_1.HttpsError("invalid-argument", "Mã vật phẩm (itemId) không hợp lệ.");
    }
    const locationId = typeof payload.locationId === "string" ? payload.locationId.trim() : "";
    if (locationId.length > 128) {
        throw new https_1.HttpsError("invalid-argument", "Mã điểm hẹn (locationId) vượt quá 128 ký tự.");
    }
    const locationName = typeof payload.locationName === "string" ? payload.locationName.trim() : "";
    if (!locationName || locationName.length > 200) {
        throw new https_1.HttpsError("invalid-argument", "Tên điểm hẹn không hợp lệ (1..200 ký tự).");
    }
    const note = typeof payload.note === "string" ? payload.note.trim() : "";
    if (note.length > 500) {
        throw new https_1.HttpsError("invalid-argument", "Ghi chú không được vượt quá 500 ký tự.");
    }
    const duration = payload.holdDurationHours === 24 ? 24 : 48;
    const requestNowMs = Date.now();
    const parsedProposedDate = payload.proposedTimeIso === undefined
        ? new Date(requestNowMs + 20 * 3600 * 1000)
        : typeof payload.proposedTimeIso === "string" && payload.proposedTimeIso.trim()
            ? new Date(payload.proposedTimeIso)
            : new Date(NaN);
    if (isNaN(parsedProposedDate.getTime())) {
        throw new https_1.HttpsError("invalid-argument", "Thời gian hẹn gặp (proposedTimeIso) không hợp lệ.");
    }
    if (parsedProposedDate.getTime() <= requestNowMs) {
        throw new https_1.HttpsError("invalid-argument", "Thời gian hẹn gặp phải lớn hơn thời điểm hiện tại.");
    }
    if (parsedProposedDate.getTime() > requestNowMs + duration * 3600 * 1000) {
        throw new https_1.HttpsError("invalid-argument", `Thời gian hẹn gặp phải nằm trong khung giữ chỗ ${duration} giờ đã chọn (FR-05.2).`);
    }
    const userRef = db.collection("users").doc(requesterId);
    const itemRef = db.collection("items").doc(itemId);
    const newHoldRef = db.collection("holds").doc();
    const newMeetupRef = db.collection("meetups").doc(newHoldRef.id);
    return await db.runTransaction(async (transaction) => {
        const [requesterSnap, itemSnap] = await Promise.all([
            transaction.get(userRef),
            transaction.get(itemRef),
        ]);
        if (!requesterSnap.exists) {
            throw new https_1.HttpsError("not-found", "Không tìm thấy hồ sơ sinh viên!");
        }
        const requesterData = requesterSnap.data();
        const now = firestore_1.Timestamp.now();
        const nowMs = now.toMillis();
        if (requesterData.status !== "active") {
            throw new https_1.HttpsError("permission-denied", "Tài khoản đang bị tạm khóa!");
        }
        if ((requesterData.current_trust_score ?? 100) < 50) {
            throw new https_1.HttpsError("failed-precondition", "Điểm tín nhiệm dưới 50. Quyền đặt giữ chỗ đang bị khóa!");
        }
        if (requesterData.hold_locked_until &&
            typeof requesterData.hold_locked_until.toMillis === "function" &&
            requesterData.hold_locked_until.toMillis() > nowMs) {
            throw new https_1.HttpsError("failed-precondition", "Quyền đặt giữ chỗ đang trong thời gian tạm khóa!");
        }
        if (!itemSnap.exists) {
            throw new https_1.HttpsError("not-found", "Vật phẩm không tồn tại!");
        }
        const itemData = itemSnap.data();
        if (itemData.moderation_status !== "approved") {
            throw new https_1.HttpsError("failed-precondition", "Vật phẩm chưa được kiểm duyệt!");
        }
        if (itemData.item_status !== "available" || itemData.active_hold_id !== null) {
            throw new https_1.HttpsError("already-exists", "Món đồ vừa được sinh viên khác giữ chỗ thành công!");
        }
        if (itemData.seller_id === requesterId) {
            throw new https_1.HttpsError("invalid-argument", "Không thể tự đặt giữ chỗ vật phẩm của chính mình!");
        }
        const expiresAtMs = nowMs + duration * 3600 * 1000;
        if (parsedProposedDate.getTime() > expiresAtMs) {
            throw new https_1.HttpsError("invalid-argument", `Thời gian hẹn gặp phải nằm trong khung giữ chỗ ${duration} giờ đã chọn (FR-05.2).`);
        }
        const sellerSnap = await transaction.get(db.collection("users").doc(itemData.seller_id));
        const sellerData = sellerSnap.data() || {};
        const expiresAt = firestore_1.Timestamp.fromMillis(expiresAtMs);
        const proposedTime = firestore_1.Timestamp.fromDate(parsedProposedDate);
        const itemPrice = typeof itemData.price === "number" ? itemData.price : 0;
        const itemType = itemData.item_type === "sell" || itemPrice > 0 ? "sell" : "gift";
        transaction.set(newHoldRef, {
            item_id: itemId,
            item_title: itemData.title,
            item_type: itemType,
            item_price: itemPrice,
            primary_image: itemData.primary_image || "",
            seller_id: itemData.seller_id,
            seller_summary: {
                full_name: sellerData.full_name || itemData.seller_summary?.full_name || "Sinh viên",
                phone_number: sellerData.phone_number || "",
            },
            requester_id: requesterId,
            requester_summary: {
                full_name: requesterData.full_name || "Sinh viên",
                phone_number: requesterData.phone_number || "",
            },
            meetup_summary: {
                meetup_id: newMeetupRef.id,
                location_id: locationId,
                location_name: locationName,
                proposed_time: proposedTime,
                status: "proposed",
                buyer_confirmed: false,
                note,
            },
            hold_start_time: now,
            hold_expires_at: expiresAt,
            hold_status: "active",
            cancel_reason: null,
            created_at: now,
            updated_at: now,
        });
        transaction.set(newMeetupRef, {
            hold_id: newHoldRef.id,
            item_id: itemId,
            seller_id: itemData.seller_id,
            buyer_id: requesterId,
            location_id: locationId,
            location_name: locationName,
            proposed_time: proposedTime,
            status: "proposed",
            note,
            created_at: now,
            updated_at: now,
        });
        transaction.update(itemRef, {
            item_status: "held",
            active_hold_id: newHoldRef.id,
            updated_at: now,
        });
        return {
            success: true,
            holdId: newHoldRef.id,
            meetupId: newMeetupRef.id,
            expiresAt: expiresAt.toDate().toISOString(),
        };
    });
});
/**
 * FR-06, FR-07 & NFR-03: Cronjob quét mỗi 5 phút tự động mở khóa sách quá hạn 24-48h,
 * trừ 10 điểm Requester và tự động khóa quyền giữ chỗ nếu điểm < 50.
 */
exports.scheduledHoldAutoRelease = (0, scheduler_1.onSchedule)("every 5 minutes", async () => {
    const now = firestore_1.Timestamp.now();
    // 1. Quét các đơn Hold đang active nhưng đã quá thời hạn
    const expiredQuery = await db
        .collection("holds")
        .where("hold_status", "==", "active")
        .where("hold_expires_at", "<=", now)
        .limit(50)
        .get();
    if (expiredQuery.empty)
        return;
    // 2. Xử lý từng đơn trong Firestore runTransaction độc lập (chống deadlock)
    for (const holdDoc of expiredQuery.docs) {
        await db.runTransaction(async (tx) => {
            const freshHold = await tx.get(holdDoc.ref);
            if (!freshHold.exists || freshHold.data()?.hold_status !== "active")
                return;
            const holdData = freshHold.data();
            const itemRef = db.collection("items").doc(holdData.item_id);
            const requesterRef = db.collection("users").doc(holdData.requester_id);
            const meetupId = holdData.meetup_summary?.meetup_id || holdDoc.id;
            const meetupRef = db.collection("meetups").doc(meetupId);
            // Đọc toàn bộ trước khi ghi (Bắt buộc trong Firestore Transaction)
            const [itemSnap, requesterSnap, meetupSnap] = await Promise.all([
                tx.get(itemRef),
                tx.get(requesterRef),
                tx.get(meetupRef),
            ]);
            // Tính điểm kẹp biên [0, 200]
            const currentScore = requesterSnap.data()?.current_trust_score ?? 100;
            const newBalance = Math.max(0, Math.min(200, currentScore - 10));
            const appliedDelta = newBalance - currentScore;
            // Tự động phạt khóa nhận sách 7 ngày nếu điểm < 50
            const holdLockedUntil = newBalance < 50
                ? firestore_1.Timestamp.fromMillis(now.toMillis() + 7 * 24 * 3600 * 1000)
                : requesterSnap.data()?.hold_locked_until ?? null;
            // BƯỚC 1: Đổi trạng thái Hold thành expired
            tx.update(holdDoc.ref, {
                hold_status: "expired",
                cancel_reason: "Quá hạn giữ chỗ 24-48h",
                updated_at: now,
            });
            // BƯỚC 2: Mở khóa sách, đưa về 'available' để bạn khác có thể lấy
            if (itemSnap.exists && itemSnap.data()?.active_hold_id === holdDoc.id) {
                tx.update(itemRef, {
                    item_status: "available",
                    active_hold_id: null,
                    updated_at: now,
                });
            }
            // BƯỚC 3: Hủy cuộc hẹn meetup
            if (meetupSnap.exists) {
                tx.update(meetupRef, {
                    status: "cancelled",
                    updated_at: now,
                });
            }
            // BƯỚC 4: Trừ điểm và khóa quyền sinh viên vi phạm
            if (requesterSnap.exists) {
                tx.update(requesterRef, {
                    current_trust_score: newBalance,
                    hold_locked_until: holdLockedUntil,
                    last_trust_ref_id: holdDoc.id,
                    updated_at: now,
                });
                // BƯỚC 5: Ghi sổ cái bất biến chống phát lại (Idempotent Ledger)
                const trustLogRef = requesterRef
                    .collection("trust_history")
                    .doc(`EXPIRED_HOLD_${holdDoc.id}`);
                tx.set(trustLogRef, {
                    score_change: appliedDelta,
                    balance_after: newBalance,
                    event_type: "EXPIRED_HOLD",
                    reference_id: holdDoc.id,
                    description: `Trừ 10 điểm do để quá hạn giữ chỗ 24-48h: ${holdData.item_title}`,
                    created_at: now,
                });
            }
        });
    }
});
//# sourceMappingURL=index.js.map