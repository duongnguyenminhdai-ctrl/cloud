const mongoose = require('mongoose');
const Restaurant = require('../models/Restaurant');
const WithdrawalRequest = require('../models/WithdrawalRequest');
const { invalidateRestaurantCache } = require('../config/redis');
const { emitStoreUpdate, broadcastAdminEvent } = require('../utils/realtimeHub');

const ALLOWED_WITHDRAWAL_SORT_FIELDS = new Set(['requestedAt', 'amount', 'status', 'storeName']);

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildVnDateRangeFilter(fromDate, toDate) {
  const filter = {};
  if (fromDate && /^\d{4}-\d{2}-\d{2}$/.test(String(fromDate).trim())) {
    filter.$gte = new Date(`${String(fromDate).trim()}T00:00:00+07:00`);
  }
  if (toDate && /^\d{4}-\d{2}-\d{2}$/.test(String(toDate).trim())) {
    filter.$lte = new Date(`${String(toDate).trim()}T23:59:59.999+07:00`);
  }
  return Object.keys(filter).length > 0 ? filter : null;
}

function formatVndSimple(amount) {
  return new Intl.NumberFormat('vi-VN').format(Math.round(Number(amount) || 0)) + ' đ';
}

function buildWalletNotification({ title, content, meta = {} }) {
  return {
    id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type: 'WALLET',
    title,
    content,
    meta,
    isRead: false,
    createdAt: new Date()
  };
}

/**
 * Tự động đồng bộ các lệnh rút tiền cũ nằm trong store.payouts sang collection WithdrawalRequest (Idempotent)
 */
async function backfillLegacyWithdrawals() {
  if (process.env.NODE_ENV === 'test' && (!mongoose.connection || mongoose.connection.readyState !== 1)) {
    return;
  }
  try {
    const storesWithPayouts = await Restaurant.find({ 'payouts.0': { $exists: true } })
      .select('_id name city phone repPhone repEmail representativeName ownerId payouts')
      .lean();
    if (!Array.isArray(storesWithPayouts) || storesWithPayouts.length === 0) return;

    const existingDocs = await WithdrawalRequest.find({}).select('requestId code').lean();
    const existingKeys = new Set();
    existingDocs.forEach((doc) => {
      if (doc.requestId) existingKeys.add(String(doc.requestId));
      if (doc.code) existingKeys.add(String(doc.code));
    });

    const toInsert = [];
    for (const store of storesWithPayouts) {
      for (const payout of store.payouts || []) {
        if (!payout || payout.adminDeleted) continue;
        const reqId = String(payout.id || payout.code || `WD_LEGACY_${store._id}_${new Date(payout.requestedAt || Date.now()).getTime()}`);
        const code = String(payout.code || reqId);
        if (existingKeys.has(reqId) || existingKeys.has(code)) continue;
        existingKeys.add(reqId);
        existingKeys.add(code);
        toInsert.push({
          requestId: reqId,
          code,
          restaurantId: store._id,
          storeName: store.name || 'Quán đối tác',
          storeCity: store.city || '',
          storePhone: store.phone || store.repPhone || '',
          ownerId: String(store.ownerId || ''),
          requesterUserId: String(store.ownerId || ''),
          requesterName: payout.requesterName || store.representativeName || 'Chủ cửa hàng',
          requesterEmail: payout.requesterEmail || store.repEmail || '',
          requesterPhone: payout.requesterPhone || store.repPhone || store.phone || '',
          amount: Math.max(0, Number(payout.amount) || 0),
          bankInfo: payout.bankInfo || {},
          note: payout.note || '',
          status: ['PENDING', 'SUCCESS', 'REJECTED'].includes(payout.status) ? payout.status : 'PENDING',
          adminNote: payout.adminNote || '',
          processedBy: payout.processedBy || '',
          processedAt: payout.completedAt || null,
          requestedAt: payout.requestedAt ? new Date(payout.requestedAt) : new Date()
        });
      }
    }

    if (toInsert.length > 0) {
      await WithdrawalRequest.insertMany(toInsert, { ordered: false }).catch(() => {});
    }
  } catch (err) {
    console.warn('[withdrawalController] ⚠️ Backfill payouts sang WithdrawalRequest:', err.message);
  }
}

/**
 * Hoàn trả số dư khả dụng và cập nhật sổ cái cho quán khi Admin từ chối hoặc xóa yêu cầu PENDING
 */
async function syncStoreOnWithdrawalResolution({
  withdrawalDoc,
  nextStatus,
  adminNote = '',
  adminEmail = 'Admin',
  refundAvailable = false,
  removePayout = false,
  actionLabel = 'Từ chối yêu cầu rút tiền'
}) {
  if (!withdrawalDoc?.restaurantId) return null;
  const store = await Restaurant.findById(withdrawalDoc.restaurantId);
  if (!store) return null;

  if (!store.wallet) {
    store.wallet = { availableBalance: 0, pendingBalance: 0, walletPinHash: '', failedPinAttempts: 0 };
  }
  if (!Array.isArray(store.payouts)) store.payouts = [];
  if (!Array.isArray(store.walletTransactions)) store.walletTransactions = [];
  if (!Array.isArray(store.notifications)) store.notifications = [];

  const targetReqId = String(withdrawalDoc.requestId || '');
  const targetCode = String(withdrawalDoc.code || '');

  if (removePayout) {
    store.payouts = store.payouts.filter(
      (p) => String(p.id || '') !== targetReqId && String(p.code || '') !== targetCode
    );
  } else {
    store.payouts.forEach((p) => {
      if (String(p.id || '') === targetReqId || String(p.code || '') === targetCode) {
        p.status = nextStatus;
        p.adminNote = adminNote || p.adminNote || '';
        p.processedBy = adminEmail;
        p.completedAt = new Date();
      }
    });
  }

  store.walletTransactions.forEach((tx) => {
    if (
      tx.type === 'WITHDRAWAL' &&
      (String(tx.id || '') === targetReqId || String(tx.code || '') === targetCode)
    ) {
      tx.status = nextStatus;
    }
  });

  if (refundAvailable && Number(withdrawalDoc.amount) > 0) {
    const refundAmount = Number(withdrawalDoc.amount);
    store.wallet.availableBalance = (Number(store.wallet.availableBalance) || 0) + refundAmount;
    const refundCode = `REF-${targetCode.replace(/^WD-?/i, '') || Date.now().toString().slice(-6)}`;
    const alreadyRefunded = store.walletTransactions.some(
      (tx) => tx.type === 'ADJUSTMENT' && tx.code === refundCode
    );
    if (!alreadyRefunded) {
      store.walletTransactions.unshift({
        id: `TX_REF_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        code: refundCode,
        type: 'ADJUSTMENT',
        amount: refundAmount,
        desc: `${actionLabel} (${targetCode}) — Hoàn trả ${formatVndSimple(refundAmount)} về Số dư khả dụng${
          adminNote ? `. Lý do: ${adminNote}` : ''
        }`,
        status: 'SUCCESS',
        createdBy: adminEmail,
        createdAt: new Date()
      });
    }
  }

  const notif = buildWalletNotification({
    title:
      nextStatus === 'SUCCESS'
        ? `Yêu cầu rút ${formatVndSimple(withdrawalDoc.amount)} đã được chuyển khoản`
        : refundAvailable
          ? `Yêu cầu rút ${formatVndSimple(withdrawalDoc.amount)} đã hoàn về ví`
          : `Cập nhật yêu cầu rút tiền ${targetCode}`,
    content:
      nextStatus === 'SUCCESS'
        ? `Quản trị viên FoodFast (${adminEmail}) đã xác nhận chuyển khoản thành công ${formatVndSimple(
            withdrawalDoc.amount
          )} cho lệnh ${targetCode}.${adminNote ? `\nGhi chú: ${adminNote}` : ''}`
        : `${actionLabel} cho lệnh ${targetCode} (${formatVndSimple(withdrawalDoc.amount)}).${
            refundAvailable ? ' Số tiền đã được hoàn lại vào Số dư khả dụng của quán.' : ''
          }${adminNote ? `\nLý do: ${adminNote}` : ''}`,
    meta: { code: targetCode, amount: withdrawalDoc.amount, status: nextStatus, refunded: refundAvailable }
  });
  store.notifications.unshift(notif);

  await store.save();
  await invalidateRestaurantCache(String(store._id));
  emitStoreUpdate({
    store,
    event: 'wallet.updated',
    notification: notif,
    includePublic: false,
    extra: { withdrawalCode: targetCode, status: nextStatus }
  });
  return store;
}

/**
 * 1. GET /api/v1/restaurants/admin/withdrawals
 * Admin xem, tìm kiếm, lọc và phân trang danh sách yêu cầu rút tiền từ các quán
 */
exports.adminGetWithdrawalRequests = async (req, res) => {
  try {
    await backfillLegacyWithdrawals();

    const {
      status = 'ALL',
      restaurantId = '',
      search = '',
      bankName = '',
      fromDate = '',
      toDate = '',
      minAmount = '',
      maxAmount = '',
      sortBy = 'requestedAt',
      sortOrder = 'desc',
      page = 1,
      limit = 10
    } = req.query || {};

    const filter = {};
    const cleanStatus = String(status || 'ALL').trim().toUpperCase();
    if (cleanStatus && cleanStatus !== 'ALL' && ['PENDING', 'SUCCESS', 'REJECTED'].includes(cleanStatus)) {
      filter.status = cleanStatus;
    }

    if (restaurantId && String(restaurantId).trim() && String(restaurantId).trim() !== 'ALL') {
      const restStr = String(restaurantId).trim();
      filter.restaurantId = mongoose.isValidObjectId(restStr) ? new mongoose.Types.ObjectId(restStr) : restStr;
    }

    if (bankName && String(bankName).trim() && String(bankName).trim() !== 'ALL') {
      const bankRx = new RegExp(escapeRegex(String(bankName).trim()), 'i');
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [{ 'bankInfo.bankName': bankRx }, { 'bankInfo.bankCode': bankRx }]
      });
    }

    const dateFilter = buildVnDateRangeFilter(fromDate, toDate);
    if (dateFilter) {
      filter.requestedAt = dateFilter;
    }

    const minAmtNum = minAmount !== '' && minAmount !== undefined ? Number(minAmount) : NaN;
    const maxAmtNum = maxAmount !== '' && maxAmount !== undefined ? Number(maxAmount) : NaN;
    if (!Number.isNaN(minAmtNum) || !Number.isNaN(maxAmtNum)) {
      filter.amount = {};
      if (!Number.isNaN(minAmtNum) && minAmtNum >= 0) filter.amount.$gte = minAmtNum;
      if (!Number.isNaN(maxAmtNum) && maxAmtNum >= 0) filter.amount.$lte = maxAmtNum;
    }

    const cleanSearch = String(search || '').trim();
    if (cleanSearch) {
      const searchRx = new RegExp(escapeRegex(cleanSearch), 'i');
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [
          { code: searchRx },
          { requestId: searchRx },
          { storeName: searchRx },
          { requesterName: searchRx },
          { requesterEmail: searchRx },
          { requesterPhone: searchRx },
          { storePhone: searchRx },
          { 'bankInfo.bankName': searchRx },
          { 'bankInfo.bankCode': searchRx },
          { 'bankInfo.accountNumber': searchRx },
          { 'bankInfo.accountHolder': searchRx },
          { note: searchRx }
        ]
      });
    }

    const safeSortBy = ALLOWED_WITHDRAWAL_SORT_FIELDS.has(sortBy) ? sortBy : 'requestedAt';
    const safeSortOrder = String(sortOrder).toLowerCase() === 'asc' ? 1 : -1;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

    const [total, items, allForSummary] = await Promise.all([
      WithdrawalRequest.countDocuments(filter),
      WithdrawalRequest.find(filter)
        .sort({ [safeSortBy]: safeSortOrder, _id: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .lean(),
      WithdrawalRequest.find({}).select('status amount').lean()
    ]);

    const summary = {
      totalCount: allForSummary.length,
      totalAmount: 0,
      pendingCount: 0,
      pendingAmount: 0,
      successCount: 0,
      successAmount: 0,
      rejectedCount: 0,
      rejectedAmount: 0
    };

    allForSummary.forEach((row) => {
      const amt = Number(row.amount) || 0;
      summary.totalAmount += amt;
      if (row.status === 'PENDING') {
        summary.pendingCount += 1;
        summary.pendingAmount += amt;
      } else if (row.status === 'SUCCESS') {
        summary.successCount += 1;
        summary.successAmount += amt;
      } else if (row.status === 'REJECTED') {
        summary.rejectedCount += 1;
        summary.rejectedAmount += amt;
      }
    });

    return res.status(200).json({
      success: true,
      data: items || [],
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(total / limitNum)),
      summary
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi tải danh sách yêu cầu rút tiền: ' + error.message });
  }
};

/**
 * 2. PATCH /api/v1/restaurants/admin/withdrawals/:id/status
 * Admin duyệt đã chuyển tiền (SUCCESS) hoặc từ chối & hoàn tiền (REJECTED)
 */
exports.adminUpdateWithdrawalStatus = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const nextStatus = String(req.body?.status || '').trim().toUpperCase();
    const adminNote = String(req.body?.adminNote || '').trim().slice(0, 500);
    const adminEmail = req.user?.email || 'Admin';

    if (!['SUCCESS', 'REJECTED'].includes(nextStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Trạng thái cập nhật chỉ hỗ trợ SUCCESS (Đã chuyển tiền) hoặc REJECTED (Từ chối).'
      });
    }

    const existing = await WithdrawalRequest.findById(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy yêu cầu rút tiền.' });
    }

    if (existing.status !== 'PENDING') {
      return res.status(400).json({
        success: false,
        message: `Yêu cầu [${existing.code}] đã ở trạng thái ${existing.status}, không thể thay đổi để tránh sai lệch dòng tiền.`
      });
    }

    const updated = await WithdrawalRequest.findOneAndUpdate(
      { _id: existing._id, status: 'PENDING' },
      {
        $set: {
          status: nextStatus,
          adminNote,
          processedBy: adminEmail,
          processedAt: new Date()
        }
      },
      { new: true }
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'Yêu cầu rút tiền vừa được quản trị viên khác xử lý.'
      });
    }

    const refundAvailable = nextStatus === 'REJECTED';
    await syncStoreOnWithdrawalResolution({
      withdrawalDoc: updated,
      nextStatus,
      adminNote,
      adminEmail,
      refundAvailable,
      removePayout: false,
      actionLabel: nextStatus === 'REJECTED' ? 'Admin từ chối yêu cầu rút tiền' : 'Admin xác nhận chuyển tiền'
    });

    broadcastAdminEvent('withdrawal.updated', {
      withdrawalId: String(updated._id),
      code: updated.code,
      status: updated.status
    });

    return res.status(200).json({
      success: true,
      message:
        nextStatus === 'SUCCESS'
          ? `Đã xác nhận chuyển tiền thành công cho lệnh [${updated.code}]!`
          : `Đã từ chối lệnh [${updated.code}] và hoàn trả ${formatVndSimple(updated.amount)} về ví của quán.`,
      data: updated
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xử lý yêu cầu rút tiền: ' + error.message });
  }
};

/**
 * 3. DELETE /api/v1/restaurants/admin/withdrawals/:id
 * Admin xóa 1 yêu cầu rút tiền (tùy chọn hoàn lại tiền vào ví quán nếu đang ở trạng thái PENDING)
 */
exports.adminDeleteWithdrawalRequest = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const rawRefund = req.body?.refundIfPending ?? req.query?.refundIfPending;
    const refundIfPending = rawRefund === undefined ? true : String(rawRefund) !== 'false' && rawRefund !== false;
    const adminNote = String(req.body?.adminNote || '').trim().slice(0, 500);
    const adminEmail = req.user?.email || 'Admin';

    const doc = await WithdrawalRequest.findById(id);
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy yêu cầu rút tiền để xóa.' });
    }

    const shouldRefund = doc.status === 'PENDING' && refundIfPending;
    await syncStoreOnWithdrawalResolution({
      withdrawalDoc: doc,
      nextStatus: 'REJECTED',
      adminNote,
      adminEmail,
      refundAvailable: shouldRefund,
      removePayout: true,
      actionLabel: 'Admin đã xóa yêu cầu rút tiền'
    });

    await WithdrawalRequest.deleteOne({ _id: doc._id });

    broadcastAdminEvent('withdrawal.deleted', {
      withdrawalId: String(doc._id),
      code: doc.code,
      refunded: shouldRefund
    });

    return res.status(200).json({
      success: true,
      refunded: shouldRefund,
      message: shouldRefund
        ? `Đã xóa yêu cầu [${doc.code}] và hoàn trả ${formatVndSimple(doc.amount)} vào ví quán [${doc.storeName}].`
        : `Đã xóa yêu cầu rút tiền [${doc.code}] khỏi hệ thống.`
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa yêu cầu rút tiền: ' + error.message });
  }
};

/**
 * 4. POST /api/v1/restaurants/admin/withdrawals/bulk-delete
 * Admin xóa nhiều yêu cầu rút tiền cùng lúc
 */
exports.adminBulkDeleteWithdrawals = async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((id) => String(id).trim()).filter(Boolean) : [];
    const refundIfPending = req.body?.refundIfPending !== false;
    const adminNote = String(req.body?.adminNote || '').trim().slice(0, 500);
    const adminEmail = req.user?.email || 'Admin';

    if (ids.length === 0) {
      return res.status(400).json({ success: false, message: 'Vui lòng chọn ít nhất 1 yêu cầu rút tiền để xóa.' });
    }

    const docs = await WithdrawalRequest.find({ _id: { $in: ids } });
    if (!docs || docs.length === 0) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy các yêu cầu rút tiền đã chọn.' });
    }

    let refundedCount = 0;
    let refundedAmount = 0;

    for (const doc of docs) {
      const shouldRefund = doc.status === 'PENDING' && refundIfPending;
      if (shouldRefund) {
        refundedCount += 1;
        refundedAmount += Number(doc.amount) || 0;
      }
      await syncStoreOnWithdrawalResolution({
        withdrawalDoc: doc,
        nextStatus: 'REJECTED',
        adminNote,
        adminEmail,
        refundAvailable: shouldRefund,
        removePayout: true,
        actionLabel: 'Admin đã xóa hàng loạt yêu cầu rút tiền'
      });
    }

    const deleteRes = await WithdrawalRequest.deleteMany({ _id: { $in: docs.map((d) => d._id) } });
    const deletedCount = Number(deleteRes?.deletedCount ?? docs.length);

    broadcastAdminEvent('withdrawal.deleted', {
      deletedCount,
      refundedCount,
      refundedAmount
    });

    return res.status(200).json({
      success: true,
      deletedCount,
      refundedCount,
      refundedAmount,
      message:
        refundedCount > 0
          ? `Đã xóa ${deletedCount} yêu cầu rút tiền (hoàn trả ${formatVndSimple(refundedAmount)} cho ${refundedCount} yêu cầu đang chờ).`
          : `Đã xóa ${deletedCount} yêu cầu rút tiền khỏi hệ thống.`
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa hàng loạt yêu cầu rút tiền: ' + error.message });
  }
};

exports._backfillLegacyWithdrawals = backfillLegacyWithdrawals;
