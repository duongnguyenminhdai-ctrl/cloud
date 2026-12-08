const SOFT_DELETE_RETENTION_DAYS = 7;

/**
 * Tính thời điểm mở khóa từ số lượng + đơn vị (ngày, tháng, năm) hoặc vô thời hạn
 */
function calculateLockExpiry({ durationValue, durationUnit, isPermanent } = {}) {
  const unit = String(durationUnit || 'days').toLowerCase().trim();
  if (isPermanent === true || unit === 'permanent') {
    return {
      lockedUntil: null,
      lockIsPermanent: true,
      lockDurationLabel: 'Vô thời hạn'
    };
  }

  const parsedValue = Number(durationValue);
  if (!Number.isFinite(parsedValue) || parsedValue < 1 || !Number.isInteger(parsedValue)) {
    const err = new Error('Thời lượng khóa phải là số nguyên dương lớn hơn 0.');
    err.statusCode = 400;
    throw err;
  }

  const until = new Date();
  let label = '';

  if (unit === 'days' || unit === 'day') {
    const safeDays = Math.min(parsedValue, 3650);
    until.setDate(until.getDate() + safeDays);
    label = `${safeDays} ngày`;
  } else if (unit === 'months' || unit === 'month') {
    const safeMonths = Math.min(parsedValue, 120);
    until.setMonth(until.getMonth() + safeMonths);
    label = `${safeMonths} tháng`;
  } else if (unit === 'years' || unit === 'year') {
    const safeYears = Math.min(parsedValue, 100);
    until.setFullYear(until.getFullYear() + safeYears);
    label = `${safeYears} năm`;
  } else {
    const err = new Error('Đơn vị thời gian khóa không hợp lệ (chấp nhận: days, months, years, permanent).');
    err.statusCode = 400;
    throw err;
  }

  return {
    lockedUntil: until,
    lockIsPermanent: false,
    lockDurationLabel: label
  };
}

/**
 * Kiểm tra xem lệnh khóa có thời hạn đã hết hạn chưa
 */
function isLockExpired(user) {
  if (!user || user.isActive !== false || user.deletedAt) return false;
  if (user.lockIsPermanent) return false;
  if (!user.lockedUntil) return false;
  return new Date(user.lockedUntil) <= new Date();
}

function formatLockBlockMessage(user) {
  const isPermanent = Boolean(user?.lockIsPermanent || !user?.lockedUntil);
  const untilLabel = isPermanent
    ? 'Vô thời hạn'
    : `đến ${new Date(user.lockedUntil).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })}`;
  const reasonPart = user?.lockReason ? ` Lý do: ${user.lockReason}.` : '';
  const commentPart = user?.lockComment ? ` Chi tiết: ${user.lockComment}.` : '';
  return `Tài khoản của bạn đã bị khóa (${untilLabel}).${reasonPart}${commentPart} Vui lòng liên hệ Quản trị viên.`;
}

function formatDeletedBlockMessage(user) {
  if (user?.purgeAt) {
    const purgeDate = new Date(user.purgeAt).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' });
    return `Tài khoản này đã bị xóa và đang trong thời gian chờ xóa vĩnh viễn (tới ${purgeDate}). Vui lòng liên hệ Quản trị viên nếu cần khôi phục.`;
  }
  return 'Tài khoản này đã bị xóa. Vui lòng liên hệ Quản trị viên nếu cần khôi phục.';
}

module.exports = {
  SOFT_DELETE_RETENTION_DAYS,
  calculateLockExpiry,
  isLockExpired,
  formatLockBlockMessage,
  formatDeletedBlockMessage
};
