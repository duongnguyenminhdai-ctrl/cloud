/**
 * Đánh giá trạng thái đóng/mở cửa thời gian thực và chuẩn hóa lịch tuần theo giờ Việt Nam (GMT+7)
 */

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export const WEEKLY_DAY_META = [
  { key: 'mon', label: 'Thứ Hai' },
  { key: 'tue', label: 'Thứ Ba' },
  { key: 'wed', label: 'Thứ Tư' },
  { key: 'thu', label: 'Thứ Năm' },
  { key: 'fri', label: 'Thứ Sáu' },
  { key: 'sat', label: 'Thứ Bảy' },
  { key: 'sun', label: 'Chủ Nhật' }
];

export const DEFAULT_WEEKLY_SCHEDULE = {
  mon: { isOpen: true, is24h: false, shifts: [{ open: '08:00', close: '22:00' }] },
  tue: { isOpen: true, is24h: false, shifts: [{ open: '08:00', close: '22:00' }] },
  wed: { isOpen: true, is24h: false, shifts: [{ open: '08:00', close: '22:00' }] },
  thu: { isOpen: true, is24h: false, shifts: [{ open: '08:00', close: '22:00' }] },
  fri: { isOpen: true, is24h: false, shifts: [{ open: '08:00', close: '22:00' }] },
  sat: { isOpen: true, is24h: true, shifts: [] },
  sun: { isOpen: true, is24h: true, shifts: [] }
};

function getVietnamClock(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(date);

    const map = {};
    for (const p of parts) {
      map[p.type] = p.value;
    }
    const weekdayMap = { Sun: 'sun', Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat' };
    const hour = Number(map.hour === '24' ? 0 : map.hour);
    const minute = Number(map.minute || 0);
    return {
      dateStr: `${map.year}-${map.month}-${map.day}`,
      dayKey: weekdayMap[map.weekday] || DAY_KEYS[date.getDay()],
      currentMinutes: hour * 60 + minute
    };
  } catch {
    const vn = new Date(date.getTime() + 7 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return {
      dateStr: `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}`,
      dayKey: DAY_KEYS[vn.getUTCDay()],
      currentMinutes: vn.getUTCHours() * 60 + vn.getUTCMinutes()
    };
  }
}

function parseHHMM(str) {
  if (!str || typeof str !== 'string' || !str.includes(':')) return null;
  const [h, m] = str.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

function isWithinShifts(shifts, currentMinutes) {
  if (!Array.isArray(shifts) || shifts.length === 0) return false;
  return shifts.some((s) => {
    const openMin = parseHHMM(s?.open);
    const closeMin = parseHHMM(s?.close);
    if (openMin === null || closeMin === null) return false;
    if (openMin === closeMin) return true;
    if (closeMin < openMin) {
      return currentMinutes >= openMin || currentMinutes <= closeMin;
    }
    return currentMinutes >= openMin && currentMinutes <= closeMin;
  });
}

function formatShiftsText(shifts) {
  if (!Array.isArray(shifts) || shifts.length === 0) return '08:00 - 22:00';
  return shifts
    .map((s) => `${s?.open || '08:00'} - ${s?.close || '22:00'}`)
    .join(', ');
}

function normalizeDayConfig(weeklyCfg, legacyCfg, fallbackCfg) {
  if (weeklyCfg && typeof weeklyCfg === 'object') {
    return {
      isOpen: weeklyCfg.isOpen !== false,
      is24h: Boolean(weeklyCfg.is24h),
      shifts: Array.isArray(weeklyCfg.shifts) && weeklyCfg.shifts.length > 0
        ? weeklyCfg.shifts
        : [{ open: '08:00', close: '22:00' }]
    };
  }
  if (legacyCfg && typeof legacyCfg === 'object') {
    return {
      isOpen: legacyCfg.isOpen !== false,
      is24h: false,
      shifts: [{ open: legacyCfg.openTime || '08:00', close: legacyCfg.closeTime || '22:00' }]
    };
  }
  return fallbackCfg;
}

export function evaluateStoreStatus(store, now = new Date()) {
  if (!store) {
    return {
      isOpenNow: true,
      code: 'OPEN',
      label: 'Đang mở cửa',
      todayHoursText: '08:00 - 22:00',
      badgeTone: 'open',
      todayKey: 'mon',
      weeklyRows: []
    };
  }

  const { dateStr, dayKey, currentMinutes } = getVietnamClock(now);
  const weeklySource = store.weeklySchedule || {};
  const legacySource = store.operatingHours || {};

  const weeklyRows = WEEKLY_DAY_META.map((d) => {
    const cfg = normalizeDayConfig(weeklySource[d.key], legacySource[d.key], DEFAULT_WEEKLY_SCHEDULE[d.key]);
    const hoursText = !cfg.isOpen
      ? 'Đóng cửa'
      : cfg.is24h
      ? 'Mở 24 giờ'
      : formatShiftsText(cfg.shifts);
    return {
      key: d.key,
      label: d.label,
      isToday: d.key === dayKey,
      isOpen: cfg.isOpen,
      is24h: cfg.is24h,
      hoursText
    };
  });

  const todayCfg = normalizeDayConfig(weeklySource[dayKey], legacySource[dayKey], DEFAULT_WEEKLY_SCHEDULE[dayKey]);
  let todayHoursText = !todayCfg.isOpen
    ? 'Nghỉ hôm nay'
    : todayCfg.is24h
    ? 'Mở 24 giờ'
    : formatShiftsText(todayCfg.shifts);

  if (store.status === 'BANNED' || store.isActive === false) {
    return {
      isOpenNow: false,
      code: 'BANNED',
      label: 'Tạm ngưng hoạt động',
      detail: 'Cửa hàng tạm ngừng phục vụ',
      todayHoursText,
      badgeTone: 'closed',
      todayKey: dayKey,
      weeklyRows
    };
  }

  if (store.operatingStatus?.isOpen === false) {
    return {
      isOpenNow: false,
      code: 'CLOSED_MANUAL',
      label: 'Đang đóng cửa',
      detail: 'Chủ quán đang tạm đóng cửa',
      todayHoursText,
      badgeTone: 'closed',
      todayKey: dayKey,
      weeklyRows
    };
  }

  if (store.operatingStatus?.isBusy) {
    const busyUntil = store.operatingStatus.busyUntil ? new Date(store.operatingStatus.busyUntil) : null;
    if (!busyUntil || busyUntil > now) {
      const untilText = busyUntil
        ? `đến ${busyUntil.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })}`
        : '';
      return {
        isOpenNow: false,
        code: 'BUSY',
        label: `Quán đang bận${untilText ? ` (${untilText})` : ''}`,
        detail: store.operatingStatus.busyReason || 'Quán đang quá tải đơn, tạm ngưng nhận món',
        todayHoursText,
        badgeTone: 'busy',
        todayKey: dayKey,
        weeklyRows
      };
    }
  }

  const specialToday = Array.isArray(store.specialSchedules)
    ? store.specialSchedules.find((sc) => sc && sc.date === dateStr)
    : null;

  if (specialToday) {
    if (specialToday.status === 'CLOSED') {
      return {
        isOpenNow: false,
        code: 'SPECIAL_CLOSED',
        label: 'Đóng cửa dịp đặc biệt',
        detail: `Lịch nghỉ ngày ${dateStr}`,
        todayHoursText: `Nghỉ ngày ${dateStr}`,
        badgeTone: 'closed',
        todayKey: dayKey,
        weeklyRows,
        specialToday
      };
    }
    const specialHours = specialToday.is24h ? 'Mở 24 giờ' : formatShiftsText(specialToday.shifts);
    const openSpecial = specialToday.is24h || isWithinShifts(specialToday.shifts, currentMinutes);
    return {
      isOpenNow: openSpecial,
      code: openSpecial ? 'SPECIAL_OPEN' : 'OUT_OF_HOURS',
      label: openSpecial ? 'Đang mở cửa (Lịch đặc biệt)' : 'Đã đóng cửa (Ngoài giờ)',
      detail: `Giờ phục vụ hôm nay: ${specialHours}`,
      todayHoursText: specialHours,
      badgeTone: openSpecial ? 'open' : 'closed',
      todayKey: dayKey,
      weeklyRows,
      specialToday
    };
  }

  if (!todayCfg.isOpen) {
    return {
      isOpenNow: false,
      code: 'CLOSED_DAY',
      label: 'Đóng cửa hôm nay',
      detail: 'Hôm nay quán nghỉ theo lịch tuần',
      todayHoursText: 'Nghỉ hôm nay',
      badgeTone: 'closed',
      todayKey: dayKey,
      weeklyRows
    };
  }

  if (todayCfg.is24h) {
    return {
      isOpenNow: true,
      code: 'OPEN_24H',
      label: 'Đang mở cửa • 24/24',
      detail: 'Phục vụ 24 giờ hôm nay',
      todayHoursText: 'Mở 24 giờ',
      badgeTone: 'open',
      todayKey: dayKey,
      weeklyRows
    };
  }

  const openShift = isWithinShifts(todayCfg.shifts, currentMinutes);
  return {
    isOpenNow: openShift,
    code: openShift ? 'OPEN' : 'OUT_OF_HOURS',
    label: openShift ? 'Đang mở cửa' : 'Đã đóng cửa (Ngoài giờ)',
    detail: `Giờ mở cửa hôm nay: ${todayHoursText}`,
    todayHoursText,
    badgeTone: openShift ? 'open' : 'closed',
    todayKey: dayKey,
    weeklyRows
  };
}
