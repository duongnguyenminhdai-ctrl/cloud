import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Store,
  Phone,
  ShieldCheck,
  MapPin,
  Building2,
  Clock,
  Tag,
  UtensilsCrossed,
  Camera,
  Upload,
  Link as LinkIcon,
  Save,
  RotateCcw,
  AlertCircle,
  CheckCircle2,
  Lock,
  History,
  Compass,
  Loader2,
  Trash2,
  Car
} from 'lucide-react';
import { storeApi, uploadApi } from '../api/client';
import { useAuth } from '../context/AuthContext';
import PhoneVerificationBox from './PhoneVerificationBox';
import AddressPickerModal from './AddressPickerModal';
import { VIETNAM_CITIES, TOP_CITIES, OTHER_CITIES } from '../constants/vietnamLocations';
import { compressAvatarFile, isValidAvatarSource } from '../utils/imageHelpers';
import { normalizeVNPhone, isValidVNPhone } from '../utils/firebase';
import { MERCHANT_TYPE_LABELS } from '../utils/merchantSettlement';
import { publishRealtimeSignal } from '../utils/realtimeSync';

const PREMISES_OPTIONS = [
  { id: 'STOREFRONT', label: 'Quán mặt tiền đường', desc: 'Dễ nhận diện, shipper dừng lấy món nhanh' },
  { id: 'ALLEY', label: 'Trong hẻm / Ngõ', desc: 'Kèm chỉ dẫn đầu hẻm để shipper tìm dễ hơn' },
  { id: 'MALL_KIOSK', label: 'TTTM / Food court', desc: 'Nằm trong tòa nhà, trung tâm thương mại' },
  { id: 'CLOUD_KITCHEN', label: 'Bếp trung tâm / Mang đi', desc: 'Chỉ bán giao hàng, không phục vụ tại chỗ' },
  { id: 'HOME_KITCHEN', label: 'Bếp gia đình / Tại nhà', desc: 'Kinh doanh tại khu dân cư' }
];

const PRESET_CUISINE_TYPES = [
  'Món Việt',
  'Cơm tấm',
  'Bún / Phở',
  'Trà sữa',
  'Đồ uống',
  'Ăn vặt',
  'Burger / Pizza',
  'Món Âu',
  'Món Nhật',
  'Món Hàn',
  'Lẩu / Nướng',
  'Đồ chay',
  'Bánh ngọt'
];

const PRESET_SERVICE_TYPES = [
  'Quán ăn',
  'Trà sữa & Đồ uống',
  'Giao đồ ăn nhanh',
  'Cơm văn phòng',
  'Bán mang đi',
  'Ăn vặt'
];

const PARKING_PRESETS = ['Miễn phí', '5.000đ', '10.000đ', 'Không có chỗ để xe'];
const PREP_TIME_PRESETS = [10, 15, 20, 30, 45];
const BUFFER_TIME_PRESETS = [5, 10, 15, 20];
const MIN_ORDER_PRESETS = [
  { value: 0, label: 'Không tối thiểu' },
  { value: 15000, label: '15.000đ' },
  { value: 20000, label: '20.000đ' },
  { value: 30000, label: '30.000đ' },
  { value: 50000, label: '50.000đ' }
];

function parseTagList(text) {
  const seen = new Set();
  return String(text || '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => {
      if (!item) return false;
      const key = item.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function detectCityOption(store) {
  const code = String(store?.city_code || '').toLowerCase().trim();
  const name = String(store?.city_name || store?.city || '').toLowerCase().trim();
  return (
    VIETNAM_CITIES.find((c) => c.code === code) ||
    VIETNAM_CITIES.find((c) => c.name.toLowerCase() === name || c.shortName.toLowerCase() === name) ||
    VIETNAM_CITIES[0]
  );
}

function buildInitialForm(store) {
  const matchedCity = detectCityOption(store);
  return {
    name: store?.name || '',
    brandName: store?.brandName || '',
    specialtyDish: store?.specialtyDish || '',
    areaStreet: store?.areaStreet || '',
    description: store?.description || '',
    coverImage: store?.coverImage || '',
    phone: store?.phone || store?.repPhone || '',
    repAltPhone: store?.repAltPhone || '',
    repEmail: store?.repEmail || '',
    syncRepPhone: true,
    city_code: matchedCity.code,
    city_name: matchedCity.name,
    city: matchedCity.name,
    district: store?.district || '',
    ward: store?.ward || '',
    streetAddress: store?.streetAddress || store?.address_detail || '',
    address: store?.address || '',
    latitude: typeof store?.latitude === 'number' ? store.latitude : matchedCity.lat,
    longitude: typeof store?.longitude === 'number' ? store.longitude : matchedCity.lng,
    premisesType: store?.premisesType || 'STOREFRONT',
    pickupNote: store?.pickupNote || '',
    parkingFee: store?.parkingFee || 'Miễn phí',
    prep_time: Number(store?.prep_time) || 15,
    delivery_time_buffer: Number(store?.delivery_time_buffer) || 10,
    min_order_value: store?.min_order_value !== undefined ? Number(store.min_order_value) : 20000,
    cuisineInput: Array.isArray(store?.cuisineTypes) && store.cuisineTypes.length > 0 ? store.cuisineTypes.join(', ') : 'Món Việt',
    serviceInput: Array.isArray(store?.serviceTypes) && store.serviceTypes.length > 0 ? store.serviceTypes.join(', ') : 'Quán ăn',
    featuredInput: Array.isArray(store?.featuredDishes) ? store.featuredDishes.join(', ') : ''
  };
}

const inputCls =
  'w-full px-3.5 py-2.5 rounded-xl border border-[rgba(154,106,62,0.22)] dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-[#2b2721] dark:text-slate-100 placeholder-[#9c8e7f] dark:placeholder-slate-500 focus:outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/15 transition-colors disabled:opacity-60';

export default function MerchantStoreProfilePanel({ store, onStoreUpdated, onOpenAvatarModal, showToast }) {
  const { loginWithToken } = useAuth();
  const isStoreBanned = store?.status === 'BANNED' || store?.status === 'LOCKED';

  const [form, setForm] = useState(() => buildInitialForm(store));
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // Phone re-verification state
  const [showPhoneVerifyBox, setShowPhoneVerifyBox] = useState(false);
  const [storePhoneProofToken, setStorePhoneProofToken] = useState('');
  const [verifiedPhoneLocal, setVerifiedPhoneLocal] = useState('');

  // Cover image upload state
  const [coverMode, setCoverMode] = useState('upload');
  const [uploadingCover, setUploadingCover] = useState(false);
  const [coverBroken, setCoverBroken] = useState(false);
  const coverInputRef = useRef(null);

  // Map picker modal state
  const [showMapModal, setShowMapModal] = useState(false);

  // Sync external store updates only when user isn't actively editing unsaved form
  useEffect(() => {
    if (!isDirty && store) {
      setForm(buildInitialForm(store));
    }
  }, [store, isDirty]);

  const currentStorePhoneNorm = useMemo(
    () => normalizeVNPhone(store?.phone || store?.repPhone || ''),
    [store?.phone, store?.repPhone]
  );
  const draftPhoneNorm = useMemo(() => normalizeVNPhone(form.phone || ''), [form.phone]);
  const isPhoneChanged = Boolean(draftPhoneNorm) && draftPhoneNorm !== currentStorePhoneNorm;
  const isNewPhoneVerified =
    Boolean(storePhoneProofToken) && normalizeVNPhone(verifiedPhoneLocal) === draftPhoneNorm;
  const needsPhoneProof = isPhoneChanged && !isNewPhoneVerified;

  const updateField = (patch) => {
    setIsDirty(true);
    setErrorMsg('');
    setSuccessMsg('');
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const handleReset = () => {
    setForm(buildInitialForm(store));
    setIsDirty(false);
    setShowPhoneVerifyBox(false);
    setStorePhoneProofToken('');
    setVerifiedPhoneLocal('');
    setCoverBroken(false);
    setErrorMsg('');
    setSuccessMsg('');
  };

  const handleCitySelect = (e) => {
    const code = e.target.value;
    const cityObj = VIETNAM_CITIES.find((c) => c.code === code) || VIETNAM_CITIES[0];
    updateField({
      city_code: cityObj.code,
      city_name: cityObj.name,
      city: cityObj.name
    });
  };

  const handleComposeFullName = () => {
    const combined = [form.brandName, form.specialtyDish, form.areaStreet]
      .map((s) => String(s || '').trim())
      .filter(Boolean)
      .join(' - ');
    if (combined) {
      updateField({ name: combined });
    }
  };

  const handleComposeAddress = () => {
    const combined = [form.streetAddress, form.ward, form.district, form.city_name]
      .map((s) => String(s || '').trim())
      .filter(Boolean)
      .join(', ');
    if (combined) {
      updateField({ address: combined });
    }
  };

  const handleMapPicked = ({ lat, lng, address: pickedAddress }) => {
    const cleanAddr = String(pickedAddress || '').trim();
    let matchedCityPatch = {};
    if (cleanAddr) {
      const lowerAddr = cleanAddr.toLowerCase();
      const matched = VIETNAM_CITIES.find(
        (c) => lowerAddr.includes(c.name.toLowerCase()) || lowerAddr.includes(c.shortName.toLowerCase())
      );
      if (matched) {
        matchedCityPatch = {
          city_code: matched.code,
          city_name: matched.name,
          city: matched.name
        };
      }
    }
    const firstPart = cleanAddr ? cleanAddr.split(',')[0]?.trim() || '' : '';
    updateField({
      latitude: Number(lat),
      longitude: Number(lng),
      ...(cleanAddr ? { address: cleanAddr } : {}),
      ...(firstPart ? { streetAddress: firstPart } : {}),
      ...matchedCityPatch
    });
    showToast?.('Đã cập nhật tọa độ & địa chỉ mặt bằng từ bản đồ!');
  };

  const handleCoverFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (coverInputRef.current) coverInputRef.current.value = '';
    if (!file) return;

    let compressed = null;
    try {
      setUploadingCover(true);
      setCoverBroken(false);
      compressed = await compressAvatarFile(file, { maxSize: 1200, quality: 0.85 });
      updateField({ coverImage: compressed });

      const res = await uploadApi.uploadImage(compressed, 'foodfast/stores');
      const cdnUrl = res.data?.data?.url || res.data?.url || res.data?.data?.secure_url;
      if (cdnUrl) {
        updateField({ coverImage: cdnUrl });
        showToast?.(res.data?.fallback ? 'Đã nén ảnh bìa quán!' : 'Đã tải ảnh bìa lên Cloudinary thành công!');
      }
    } catch (err) {
      if (compressed) {
        updateField({ coverImage: compressed });
        showToast?.('Đã giữ ảnh bìa nén trực tiếp (CDN tạm gián đoạn).');
      } else {
        setErrorMsg(err.response?.data?.message || err.message || 'Không thể xử lý ảnh bìa đã chọn.');
      }
    } finally {
      setUploadingCover(false);
    }
  };

  const toggleTag = (fieldKey, tag) => {
    const list = parseTagList(form[fieldKey]);
    const exists = list.some((t) => t.toLowerCase() === tag.toLowerCase());
    const next = exists
      ? list.filter((t) => t.toLowerCase() !== tag.toLowerCase())
      : [...list, tag];
    updateField({ [fieldKey]: next.join(', ') });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isStoreBanned || saving) return;

    setErrorMsg('');
    setSuccessMsg('');

    const cleanName = String(form.name || '').trim();
    if (cleanName.length < 2) {
      setErrorMsg('Tên quán hiển thị phải có ít nhất 2 ký tự.');
      return;
    }

    const cleanPhone = normalizeVNPhone(form.phone || '');
    if (!isValidVNPhone(cleanPhone)) {
      setErrorMsg('Số điện thoại liên hệ của quán phải là số di động Việt Nam hợp lệ (10 chữ số đầu 03, 05, 07, 08 hoặc 09).');
      return;
    }

    if (needsPhoneProof) {
      setShowPhoneVerifyBox(true);
      setErrorMsg('Bạn đã thay đổi số điện thoại quán — vui lòng bấm xác thực OTP cho số mới trước khi lưu.');
      return;
    }

    const cleanAddress = String(form.address || '').trim();
    if (cleanAddress.length < 4) {
      setErrorMsg('Vui lòng nhập đầy đủ địa chỉ kinh doanh của quán (tối thiểu 4 ký tự).');
      return;
    }

    const cuisines = parseTagList(form.cuisineInput);
    if (cuisines.length === 0) {
      setErrorMsg('Vui lòng chọn hoặc nhập ít nhất 1 thẻ ẩm thực chính.');
      return;
    }

    if (form.coverImage && !isValidAvatarSource(String(form.coverImage).trim())) {
      setErrorMsg('Đường dẫn ảnh bìa không hợp lệ (chỉ hỗ trợ ảnh tải lên hoặc link http(s)://).');
      return;
    }
    if (form.coverImage && coverBroken) {
      setErrorMsg('Không thể tải ảnh bìa từ đường dẫn này. Vui lòng kiểm tra lại.');
      return;
    }

    const payload = {
      name: cleanName,
      brandName: String(form.brandName || '').trim(),
      specialtyDish: String(form.specialtyDish || '').trim(),
      areaStreet: String(form.areaStreet || '').trim(),
      description: String(form.description || '').trim(),
      coverImage: String(form.coverImage || '').trim(),
      phone: cleanPhone,
      ...(storePhoneProofToken && normalizeVNPhone(verifiedPhoneLocal) === cleanPhone
        ? { storePhoneProofToken }
        : {}),
      syncRepPhone: Boolean(form.syncRepPhone),
      repAltPhone: String(form.repAltPhone || '').trim(),
      repEmail: String(form.repEmail || '').trim(),
      city_code: form.city_code,
      city_name: form.city_name,
      city: form.city_name,
      district: String(form.district || '').trim(),
      ward: String(form.ward || '').trim(),
      streetAddress: String(form.streetAddress || '').trim(),
      address_detail: String(form.streetAddress || '').trim(),
      address: cleanAddress,
      latitude: Number(form.latitude),
      longitude: Number(form.longitude),
      premisesType: form.premisesType,
      pickupNote: String(form.pickupNote || '').trim(),
      parkingFee: String(form.parkingFee || '').trim() || 'Miễn phí',
      prep_time: Math.min(90, Math.max(5, Math.round(Number(form.prep_time) || 15))),
      delivery_time_buffer: Math.min(30, Math.max(5, Math.round(Number(form.delivery_time_buffer) || 10))),
      min_order_value: Math.max(0, Math.round(Number(form.min_order_value) || 0)),
      cuisineTypes: cuisines,
      serviceTypes: parseTagList(form.serviceInput),
      featuredDishes: parseTagList(form.featuredInput)
    };

    setSaving(true);
    try {
      const res = await storeApi.updateMyStore(payload);
      if (res.data?.success) {
        const updatedStore = res.data.data;
        onStoreUpdated?.(updatedStore);
        setForm(buildInitialForm(updatedStore));
        setIsDirty(false);
        setStorePhoneProofToken('');
        setVerifiedPhoneLocal('');
        setShowPhoneVerifyBox(false);
        setSuccessMsg(res.data?.message || 'Đã cập nhật thông tin hiển thị của quán thành công!');
        publishRealtimeSignal('restaurant', { type: 'store.updated', storeId: updatedStore?._id || store?._id });
        showToast?.('Đã lưu & đồng bộ thông tin hiển thị của quán!');
      } else {
        setErrorMsg(res.data?.message || 'Không thể cập nhật thông tin quán.');
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.message || err.message || 'Lỗi kết nối khi lưu thông tin quán.');
    } finally {
      setSaving(false);
    }
  };

  // Sample OSRM delivery estimate preview for 2.5km (~7 mins driving)
  const previewMinEta = (Math.round(Number(form.prep_time) || 15)) + 7;
  const previewMaxEta = previewMinEta + (Math.round(Number(form.delivery_time_buffer) || 10));
  const recentLogs = Array.isArray(store?.profileChangeLogs) ? store.profileChangeLogs.slice(0, 5) : [];

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Header banner & cảnh báo trạng thái */}
      <div className="bg-white dark:bg-slate-800/80 rounded-2xl p-5 border border-[rgba(154,106,62,0.18)] dark:border-slate-700 flex flex-wrap items-center justify-between gap-4 shadow-2xs">
        <div className="space-y-1">
          <h2 className="font-bold text-[#2b2721] dark:text-white text-base sm:text-lg flex items-center gap-2">
            <Store className="w-5 h-5 text-orange-600 dark:text-orange-400" />
            <span>Chỉnh sửa Nội dung Hiển thị, Vị trí &amp; Mặt bằng Quán</span>
            {isDirty && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
                Có thay đổi chưa lưu
              </span>
            )}
          </h2>
          <p className="text-xs text-[#7d7165] dark:text-slate-400">
            Mọi thay đổi sau khi lưu sẽ tự động làm mới bộ nhớ đệm (Redis) và cập nhật tức thì lên Trang chủ &amp; Trang chi tiết quán.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            disabled={!isDirty || saving}
            className="px-3.5 py-2 rounded-xl text-xs font-bold border border-[rgba(154,106,62,0.22)] dark:border-slate-700 bg-[#f7f4ee] dark:bg-slate-900 text-[#5c5044] dark:text-slate-300 hover:bg-[#efe8da] dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer flex items-center gap-1.5 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Hoàn tác</span>
          </button>
          <button
            type="submit"
            disabled={isStoreBanned || saving || needsPhoneProof}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-orange-600 hover:bg-orange-500 text-white shadow-md shadow-orange-600/20 disabled:opacity-50 cursor-pointer flex items-center gap-1.5 transition-colors"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>{saving ? 'Đang lưu...' : 'Lưu thay đổi'}</span>
          </button>
        </div>
      </div>

      {isStoreBanned && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-200 text-xs flex items-start gap-2.5">
          <Lock className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Cửa hàng đang bị tạm khóa hoạt động nên không thể tự chỉnh sửa tên, số điện thoại hoặc địa chỉ hiển thị.
          </span>
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-200 text-xs font-medium flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200 text-xs font-medium flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* 1. NHẬN DIỆN THƯƠNG HIỆU, MÔ TẢ & HÌNH ẢNH MẶT TIỀN */}
      <div className="bg-white dark:bg-slate-800/80 rounded-2xl p-5 border border-[rgba(154,106,62,0.18)] dark:border-slate-700 space-y-5 shadow-2xs">
        <div className="flex items-center justify-between gap-2 border-b border-[rgba(154,106,62,0.14)] dark:border-slate-700 pb-3">
          <h3 className="font-bold text-[#2b2721] dark:text-white text-sm sm:text-base flex items-center gap-2">
            <Store className="w-4 h-4 text-orange-500" />
            <span>1. Tên Quán, Giới thiệu &amp; Hình ảnh Hiển thị</span>
          </h3>
          {onOpenAvatarModal && (
            <button
              type="button"
              onClick={onOpenAvatarModal}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#f2ece1] dark:bg-slate-900 hover:bg-[#ebdcc8] dark:hover:bg-slate-700 text-[#845831] dark:text-orange-300 border border-[rgba(154,106,62,0.2)] dark:border-slate-700 flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Đổi ảnh đại diện</span>
            </button>
          )}
        </div>

        <div className="space-y-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
              <label className="text-xs font-bold text-[#5c5044] dark:text-slate-300">
                Tên quán hiển thị chính * (hiển thị trên Trang chủ, Kết quả tìm kiếm &amp; Đơn hàng)
              </label>
              <button
                type="button"
                disabled={isStoreBanned}
                onClick={handleComposeFullName}
                className="text-[11px] font-bold text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
              >
                Ghép từ Tên thương hiệu - Món tủ - Khu vực
              </button>
            </div>
            <input
              type="text"
              disabled={isStoreBanned}
              value={form.name}
              onChange={(e) => updateField({ name: e.target.value })}
              maxLength={120}
              placeholder="VD: Cơm Tấm Bụi - Sườn Bì Chả - Thủ Đức"
              className={inputCls}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#7d7165] dark:text-slate-400 mb-1">
                Tên thương hiệu
              </label>
              <input
                type="text"
                disabled={isStoreBanned}
                value={form.brandName}
                onChange={(e) => updateField({ brandName: e.target.value })}
                placeholder="VD: Cơm Tấm Bụi"
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#7d7165] dark:text-slate-400 mb-1">
                Món đặc trưng hiển thị
              </label>
              <input
                type="text"
                disabled={isStoreBanned}
                value={form.specialtyDish}
                onChange={(e) => updateField({ specialtyDish: e.target.value })}
                placeholder="VD: Sườn nướng than hoa"
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#7d7165] dark:text-slate-400 mb-1">
                Tên tuyến đường / Khu vực ngắn
              </label>
              <input
                type="text"
                disabled={isStoreBanned}
                value={form.areaStreet}
                onChange={(e) => updateField({ areaStreet: e.target.value })}
                placeholder="VD: Võ Văn Ngân"
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300 mb-1.5">
              Giới thiệu ngắn về quán (hiển thị ngay dưới tên quán cho khách hàng đọc)
            </label>
            <textarea
              rows={2}
              maxLength={500}
              disabled={isStoreBanned}
              value={form.description}
              onChange={(e) => updateField({ description: e.target.value })}
              placeholder="VD: Chuyên các món cơm tấm nướng than hoa chuẩn vị Sài Gòn, sử dụng hộp bã mía giữ nhiệt thân thiện..."
              className={inputCls}
            />
            <p className="text-[11px] text-[#9c8e7f] dark:text-slate-500 mt-1 text-right">
              {(form.description || '').length}/500 ký tự
            </p>
          </div>

          {/* Ảnh bìa / Mặt tiền quán */}
          <div className="p-4 rounded-2xl bg-[#fbf9f4] dark:bg-slate-900/60 border border-[rgba(154,106,62,0.16)] dark:border-slate-700 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <p className="text-xs font-bold text-[#2b2721] dark:text-white">
                  Ảnh bìa / Hình ảnh mặt tiền quán (Banner đầu trang quán 16:9)
                </p>
                <p className="text-[11px] text-[#7d7165] dark:text-slate-400">
                  Giúp khách hàng nhận diện mặt bằng và món ăn chủ đạo khi mở trang cửa hàng.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCoverMode('upload')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer flex items-center gap-1 transition-colors ${
                    coverMode === 'upload'
                      ? 'bg-orange-600 text-white'
                      : 'bg-white dark:bg-slate-800 text-[#5c5044] dark:text-slate-300 border border-[rgba(154,106,62,0.2)] dark:border-slate-700'
                  }`}
                >
                  <Upload className="w-3 h-3" /> Tải ảnh
                </button>
                <button
                  type="button"
                  onClick={() => setCoverMode('url')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer flex items-center gap-1 transition-colors ${
                    coverMode === 'url'
                      ? 'bg-orange-600 text-white'
                      : 'bg-white dark:bg-slate-800 text-[#5c5044] dark:text-slate-300 border border-[rgba(154,106,62,0.2)] dark:border-slate-700'
                  }`}
                >
                  <LinkIcon className="w-3 h-3" /> Dán URL
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[200px_1fr] gap-4 items-center">
              <div className="aspect-[16/9] rounded-xl overflow-hidden border border-[rgba(154,106,62,0.2)] dark:border-slate-700 bg-white dark:bg-slate-950 flex items-center justify-center relative">
                {form.coverImage && !coverBroken ? (
                  <img
                    src={form.coverImage}
                    alt="Ảnh bìa quán"
                    onError={() => setCoverBroken(true)}
                    onLoad={() => setCoverBroken(false)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-[11px] text-[#9c8e7f] dark:text-slate-500 px-3 text-center">
                    {coverBroken ? 'Link ảnh bìa lỗi' : 'Chưa có ảnh bìa riêng (dùng ảnh đại diện)'}
                  </span>
                )}
              </div>

              <div className="space-y-2.5">
                {coverMode === 'upload' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={coverInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      onChange={handleCoverFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={isStoreBanned || uploadingCover}
                      onClick={() => coverInputRef.current?.click()}
                      className="px-3.5 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {uploadingCover ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                      <span>{uploadingCover ? 'Đang tải ảnh bìa...' : 'Chọn ảnh bìa từ thiết bị'}</span>
                    </button>
                    {form.coverImage && (
                      <button
                        type="button"
                        disabled={isStoreBanned}
                        onClick={() => {
                          setCoverBroken(false);
                          updateField({ coverImage: '' });
                        }}
                        className="px-3 py-2 rounded-xl bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-300 border border-red-200 dark:border-red-800/50 text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Gỡ ảnh bìa
                      </button>
                    )}
                  </div>
                ) : (
                  <input
                    type="url"
                    disabled={isStoreBanned}
                    value={form.coverImage}
                    onChange={(e) => {
                      setCoverBroken(false);
                      updateField({ coverImage: e.target.value });
                    }}
                    placeholder="https://example.com/banner-quan.jpg"
                    className={inputCls}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 2. SỐ ĐIỆN THOẠI LIÊN HỆ & XÁC MINH LẠI OTP */}
      <div className="bg-white dark:bg-slate-800/80 rounded-2xl p-5 border border-[rgba(154,106,62,0.18)] dark:border-slate-700 space-y-4 shadow-2xs">
        <div className="flex items-center justify-between gap-2 flex-wrap border-b border-[rgba(154,106,62,0.14)] dark:border-slate-700 pb-3">
          <h3 className="font-bold text-[#2b2721] dark:text-white text-sm sm:text-base flex items-center gap-2">
            <Phone className="w-4 h-4 text-orange-500" />
            <span>2. Số điện thoại Liên hệ Quán (Xác minh lại khi thay đổi)</span>
          </h3>
          {isPhoneChanged ? (
            isNewPhoneVerified ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                <ShieldCheck className="w-3.5 h-3.5" /> Số mới đã xác thực OTP — sẵn sàng lưu
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
                <AlertCircle className="w-3.5 h-3.5" /> Cần xác minh lại số mới
              </span>
            )
          ) : store?.phoneVerified ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
              <ShieldCheck className="w-3.5 h-3.5" /> Số hiện tại đã xác minh
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
              Chưa xác minh OTP
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
          <div className="space-y-2">
            <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300">
              Số hotline hiển thị của quán *
            </label>
            <div className="flex gap-2">
              <input
                type="tel"
                inputMode="numeric"
                disabled={isStoreBanned}
                value={form.phone}
                onChange={(e) => {
                  const val = e.target.value;
                  const nextNorm = normalizeVNPhone(val);
                  if (nextNorm !== normalizeVNPhone(verifiedPhoneLocal)) {
                    setStorePhoneProofToken('');
                    setVerifiedPhoneLocal('');
                  }
                  if (nextNorm && nextNorm !== currentStorePhoneNorm) {
                    setShowPhoneVerifyBox(true);
                  }
                  updateField({ phone: val });
                }}
                placeholder="VD: 0901234567"
                className={inputCls}
              />
              <button
                type="button"
                disabled={isStoreBanned}
                onClick={() => setShowPhoneVerifyBox((v) => !v)}
                className="px-3 py-2 rounded-xl text-xs font-bold bg-[#f2ece1] dark:bg-slate-900 hover:bg-[#ebdcc8] dark:hover:bg-slate-700 text-[#845831] dark:text-orange-300 border border-[rgba(154,106,62,0.22)] dark:border-slate-700 shrink-0 cursor-pointer"
              >
                {showPhoneVerifyBox ? 'Ẩn khung OTP' : 'Xác minh / Đổi số'}
              </button>
            </div>
            <p className="text-[11px] text-[#7d7165] dark:text-slate-400">
              Để chống giả mạo số quán khác, khi thay đổi sang số mới bạn bắt buộc phải xác minh lại qua OTP trước khi lưu.
            </p>
            <label className="flex items-center gap-2 text-xs text-[#5c5044] dark:text-slate-300 pt-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={Boolean(form.syncRepPhone)}
                onChange={(e) => updateField({ syncRepPhone: e.target.checked })}
                className="w-4 h-4 accent-orange-600 rounded"
              />
              <span>Đồng bộ làm SĐT đại diện xác thực Ví &amp; Ngân hàng của quán</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#7d7165] dark:text-slate-400 mb-1">
                Số điện thoại dự phòng (tùy chọn)
              </label>
              <input
                type="tel"
                inputMode="numeric"
                disabled={isStoreBanned}
                value={form.repAltPhone}
                onChange={(e) => updateField({ repAltPhone: e.target.value })}
                placeholder="VD: 0912345678"
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#7d7165] dark:text-slate-400 mb-1">
                Email liên hệ quán
              </label>
              <input
                type="email"
                disabled={isStoreBanned}
                value={form.repEmail}
                onChange={(e) => updateField({ repEmail: e.target.value })}
                placeholder="lienhe@quanan.vn"
                className={inputCls}
              />
            </div>
          </div>
        </div>

        {(showPhoneVerifyBox || isPhoneChanged) && (
          <div className="pt-1">
            <PhoneVerificationBox
              phone={form.phone}
              onPhoneChange={(val) => {
                if (normalizeVNPhone(val) !== normalizeVNPhone(verifiedPhoneLocal)) {
                  setStorePhoneProofToken('');
                  setVerifiedPhoneLocal('');
                }
                updateField({ phone: val });
              }}
              isVerified={isPhoneChanged ? isNewPhoneVerified : Boolean(storePhoneProofToken || store?.phoneVerified)}
              purpose="STORE_PHONE_UPDATE"
              syncWithBackend={true}
              label="Xác thực lại số điện thoại mới cho cửa hàng"
              placeholder="0901234567"
              disabled={isStoreBanned}
              onVerified={({ phone: vPhone, storePhoneProofToken: proofToken, token: newToken, user: updatedUser }) => {
                updateField({ phone: vPhone });
                setVerifiedPhoneLocal(vPhone);
                if (proofToken) setStorePhoneProofToken(proofToken);
                if (newToken && updatedUser) {
                  loginWithToken(newToken, updatedUser);
                }
                setErrorMsg('');
                showToast?.(`Đã xác thực thành công SĐT ${vPhone}. Hãy bấm "Lưu thay đổi" để áp dụng!`);
              }}
            />
          </div>
        )}
      </div>

      {/* 3. VỊ TRÍ, ĐỊA CHỈ & MẶT BẰNG KINH DOANH */}
      <div className="bg-white dark:bg-slate-800/80 rounded-2xl p-5 border border-[rgba(154,106,62,0.18)] dark:border-slate-700 space-y-5 shadow-2xs">
        <div className="flex items-center justify-between gap-2 flex-wrap border-b border-[rgba(154,106,62,0.14)] dark:border-slate-700 pb-3">
          <h3 className="font-bold text-[#2b2721] dark:text-white text-sm sm:text-base flex items-center gap-2">
            <MapPin className="w-4 h-4 text-orange-500" />
            <span>3. Vị trí trên Bản đồ &amp; Mặt bằng Kinh doanh</span>
          </h3>
          <button
            type="button"
            disabled={isStoreBanned}
            onClick={() => setShowMapModal(true)}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-orange-600/10 hover:bg-orange-600/20 text-orange-700 dark:text-orange-300 border border-orange-500/30 flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Compass className="w-4 h-4" />
            <span>Chọn / Ghim vị trí trên Bản đồ (GPS)</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300 mb-1">
              Tỉnh / Thành phố (Lọc Trang chủ) *
            </label>
            <select
              disabled={isStoreBanned}
              value={form.city_code}
              onChange={handleCitySelect}
              className={inputCls}
            >
              <optgroup label="Thành phố trọng điểm">
                {TOP_CITIES.map((c) => (
                  <option key={c.code} value={c.code}>{c.name}</option>
                ))}
              </optgroup>
              <optgroup label="Tất cả 63 Tỉnh/Thành phố">
                {OTHER_CITIES.map((c) => (
                  <option key={c.code} value={c.code}>{c.name}</option>
                ))}
              </optgroup>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#7d7165] dark:text-slate-400 mb-1">
              Quận / Huyện / TP trực thuộc
            </label>
            <input
              type="text"
              disabled={isStoreBanned}
              value={form.district}
              onChange={(e) => updateField({ district: e.target.value })}
              placeholder="VD: TP. Thủ Đức"
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#7d7165] dark:text-slate-400 mb-1">
              Phường / Xã
            </label>
            <input
              type="text"
              disabled={isStoreBanned}
              value={form.ward}
              onChange={(e) => updateField({ ward: e.target.value })}
              placeholder="VD: Phường Linh Trung"
              className={inputCls}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#7d7165] dark:text-slate-400 mb-1">
              Số nhà &amp; Tên đường
            </label>
            <input
              type="text"
              disabled={isStoreBanned}
              value={form.streetAddress}
              onChange={(e) => updateField({ streetAddress: e.target.value })}
              placeholder="VD: 120 Võ Văn Ngân"
              className={inputCls}
            />
          </div>
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="text-xs font-bold text-[#5c5044] dark:text-slate-300">
                Địa chỉ hiển thị đầy đủ *
              </label>
              <button
                type="button"
                disabled={isStoreBanned}
                onClick={handleComposeAddress}
                className="text-[11px] font-bold text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
              >
                Ghép từ các ô trên
              </button>
            </div>
            <input
              type="text"
              disabled={isStoreBanned}
              value={form.address}
              onChange={(e) => updateField({ address: e.target.value })}
              placeholder="VD: 120 Võ Văn Ngân, Phường Bình Thọ, TP. Thủ Đức, TP. Hồ Chí Minh"
              className={inputCls}
              required
            />
          </div>
        </div>

        <div className="p-3 rounded-xl bg-[#fbf9f4] dark:bg-slate-900/60 border border-[rgba(154,106,62,0.16)] dark:border-slate-700 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-[#5c5044] dark:text-slate-300">
            <MapPin className="w-4 h-4 text-orange-500 shrink-0" />
            <span>
              Tọa độ hiện tại: <strong className="font-mono text-[#2b2721] dark:text-white">{Number(form.latitude).toFixed(5)}, {Number(form.longitude).toFixed(5)}</strong>
            </span>
          </div>
          <span className="text-[11px] text-[#7d7165] dark:text-slate-400">
            Dùng để tính khoảng cách giao hàng thực tế (OSRM) và chỉ đường shipper lấy món.
          </span>
        </div>

        {/* Loại mặt bằng kinh doanh */}
        <div className="space-y-2.5">
          <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300 flex items-center gap-1.5">
            <Building2 className="w-4 h-4 text-orange-500" />
            <span>Loại mặt bằng kinh doanh thực tế</span>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {PREMISES_OPTIONS.map((opt) => {
              const selected = form.premisesType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isStoreBanned}
                  onClick={() => updateField({ premisesType: opt.id })}
                  className={`p-3 rounded-xl text-left border transition-all cursor-pointer ${
                    selected
                      ? 'border-orange-600 bg-orange-50/70 dark:bg-orange-950/35 ring-2 ring-orange-500/15'
                      : 'border-[rgba(154,106,62,0.18)] dark:border-slate-700 bg-[#fbf9f4] dark:bg-slate-900/50 hover:border-orange-400'
                  }`}
                >
                  <p className={`text-xs font-bold ${selected ? 'text-orange-700 dark:text-orange-300' : 'text-[#2b2721] dark:text-white'}`}>
                    {opt.label}
                  </p>
                  <p className="text-[11px] text-[#7d7165] dark:text-slate-400 mt-0.5 leading-snug">
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
              <Car className="w-3.5 h-3.5 text-orange-500" />
              <span>Chỗ để xe &amp; Phí gửi xe tại mặt bằng</span>
            </label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {PARKING_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={isStoreBanned}
                  onClick={() => updateField({ parkingFee: preset })}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors ${
                    form.parkingFee === preset
                      ? 'bg-orange-600 text-white border-orange-600'
                      : 'bg-[#f7f4ee] dark:bg-slate-900 text-[#5c5044] dark:text-slate-300 border-[rgba(154,106,62,0.2)] dark:border-slate-700'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
            <input
              type="text"
              disabled={isStoreBanned}
              value={form.parkingFee}
              onChange={(e) => updateField({ parkingFee: e.target.value })}
              placeholder="Hoặc nhập chi tiết: Miễn phí trước cửa"
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300 mb-1.5">
              Chỉ dẫn mặt bằng / điểm nhận đơn cho shipper &amp; khách hàng
            </label>
            <textarea
              rows={3}
              maxLength={250}
              disabled={isStoreBanned}
              value={form.pickupNote}
              onChange={(e) => updateField({ pickupNote: e.target.value })}
              placeholder="VD: Cổng màu vàng đối diện trường học, shipper bấm chuông quầy mang đi bên trái..."
              className={inputCls}
            />
          </div>
        </div>
      </div>

      {/* 4. THỜI GIAN CHUẨN BỊ, GIAO DỰ KIẾN & PHÂN LOẠI HIỂN THỊ */}
      <div className="bg-white dark:bg-slate-800/80 rounded-2xl p-5 border border-[rgba(154,106,62,0.18)] dark:border-slate-700 space-y-5 shadow-2xs">
        <div className="border-b border-[rgba(154,106,62,0.14)] dark:border-slate-700 pb-3">
          <h3 className="font-bold text-[#2b2721] dark:text-white text-sm sm:text-base flex items-center gap-2">
            <Clock className="w-4 h-4 text-orange-500" />
            <span>4. Thời gian Giao Dự kiến, Đơn Tối thiểu &amp; Danh mục Hiển thị</span>
          </h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 rounded-xl bg-[#fbf9f4] dark:bg-slate-900/60 border border-[rgba(154,106,62,0.16)] dark:border-slate-700 space-y-2.5">
            <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300">
              Thời gian chuẩn bị món (phút): <strong className="text-orange-600 dark:text-orange-400">{form.prep_time} phút</strong>
            </label>
            <div className="flex flex-wrap gap-1.5">
              {PREP_TIME_PRESETS.map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={isStoreBanned}
                  onClick={() => updateField({ prep_time: m })}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold border cursor-pointer ${
                    Number(form.prep_time) === m
                      ? 'bg-orange-600 text-white border-orange-600'
                      : 'bg-white dark:bg-slate-800 text-[#5c5044] dark:text-slate-300 border-[rgba(154,106,62,0.2)] dark:border-slate-700'
                  }`}
                >
                  {m}p
                </button>
              ))}
            </div>
            <input
              type="number"
              min="5"
              max="90"
              disabled={isStoreBanned}
              value={form.prep_time}
              onChange={(e) => updateField({ prep_time: e.target.value })}
              className={inputCls}
            />
          </div>

          <div className="p-4 rounded-xl bg-[#fbf9f4] dark:bg-slate-900/60 border border-[rgba(154,106,62,0.16)] dark:border-slate-700 space-y-2.5">
            <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300">
              Biên độ thời gian giao dự kiến (+phút): <strong className="text-orange-600 dark:text-orange-400">+{form.delivery_time_buffer} phút</strong>
            </label>
            <div className="flex flex-wrap gap-1.5">
              {BUFFER_TIME_PRESETS.map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={isStoreBanned}
                  onClick={() => updateField({ delivery_time_buffer: m })}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold border cursor-pointer ${
                    Number(form.delivery_time_buffer) === m
                      ? 'bg-orange-600 text-white border-orange-600'
                      : 'bg-white dark:bg-slate-800 text-[#5c5044] dark:text-slate-300 border-[rgba(154,106,62,0.2)] dark:border-slate-700'
                  }`}
                >
                  +{m}p
                </button>
              ))}
            </div>
            <input
              type="number"
              min="5"
              max="30"
              disabled={isStoreBanned}
              value={form.delivery_time_buffer}
              onChange={(e) => updateField({ delivery_time_buffer: e.target.value })}
              className={inputCls}
            />
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-orange-50/70 dark:bg-orange-950/30 border border-orange-200 dark:border-orange-800/50 text-xs text-orange-900 dark:text-orange-200 flex items-center justify-between gap-2 flex-wrap">
          <span>
            Xem trước ước lượng (quãng đường mẫu 2.5km ~7 phút chạy): Khách sẽ thấy badge{' '}
            <strong>Giao dự kiến: {previewMinEta} - {previewMaxEta} phút</strong>
          </span>
          <span className="text-[11px] opacity-80">Tự động cộng thêm thời gian lộ trình OSRM thực tế</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
              <Tag className="w-3.5 h-3.5 text-orange-500" />
              <span>Giá trị đơn tối thiểu hiển thị trên Trang chủ (VNĐ)</span>
            </label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {MIN_ORDER_PRESETS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isStoreBanned}
                  onClick={() => updateField({ min_order_value: opt.value })}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                    Number(form.min_order_value) === opt.value
                      ? 'bg-orange-600 text-white border-orange-600'
                      : 'bg-[#f7f4ee] dark:bg-slate-900 text-[#5c5044] dark:text-slate-300 border-[rgba(154,106,62,0.2)] dark:border-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <input
              type="number"
              min="0"
              step="1000"
              disabled={isStoreBanned}
              value={form.min_order_value}
              onChange={(e) => updateField({ min_order_value: e.target.value })}
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
              <UtensilsCrossed className="w-3.5 h-3.5 text-orange-500" />
              <span>Món đặc trưng / Từ khóa tìm kiếm nổi bật (cách nhau dấu phẩy)</span>
            </label>
            <input
              type="text"
              disabled={isStoreBanned}
              value={form.featuredInput}
              onChange={(e) => updateField({ featuredInput: e.target.value })}
              placeholder="VD: Cơm tấm sườn bì, Trà đào cam sả"
              className={inputCls}
            />
            <p className="text-[11px] text-[#7d7165] dark:text-slate-400 mt-1">
              Giúp khách hàng tìm thấy quán dễ hơn trên thanh tìm kiếm FoodFast.
            </p>
          </div>
        </div>

        {/* Thẻ Ẩm thực */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300">
            Ẩm thực chính * (ảnh hưởng trực tiếp bộ lọc Danh mục trên Trang chủ)
          </label>
          <input
            type="text"
            disabled={isStoreBanned}
            value={form.cuisineInput}
            onChange={(e) => updateField({ cuisineInput: e.target.value })}
            placeholder="VD: Món Việt, Cơm tấm, Ăn vặt"
            className={inputCls}
          />
          <div className="flex flex-wrap gap-1.5">
            {PRESET_CUISINE_TYPES.map((tag) => {
              const active = parseTagList(form.cuisineInput).some(
                (t) => t.toLowerCase() === tag.toLowerCase()
              );
              return (
                <button
                  key={tag}
                  type="button"
                  disabled={isStoreBanned}
                  onClick={() => toggleTag('cuisineInput', tag)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold border cursor-pointer transition-colors ${
                    active
                      ? 'bg-orange-600 text-white border-orange-600'
                      : 'bg-[#f7f4ee] dark:bg-slate-900 text-[#5c5044] dark:text-slate-300 border-[rgba(154,106,62,0.2)] dark:border-slate-700 hover:border-orange-400'
                  }`}
                >
                  {active ? `✓ ${tag}` : `+ ${tag}`}
                </button>
              );
            })}
          </div>
        </div>

        {/* Loại hình dịch vụ */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-[#5c5044] dark:text-slate-300">
            Loại hình dịch vụ
          </label>
          <input
            type="text"
            disabled={isStoreBanned}
            value={form.serviceInput}
            onChange={(e) => updateField({ serviceInput: e.target.value })}
            placeholder="VD: Quán ăn, Bán mang đi"
            className={inputCls}
          />
          <div className="flex flex-wrap gap-1.5">
            {PRESET_SERVICE_TYPES.map((tag) => {
              const active = parseTagList(form.serviceInput).some(
                (t) => t.toLowerCase() === tag.toLowerCase()
              );
              return (
                <button
                  key={tag}
                  type="button"
                  disabled={isStoreBanned}
                  onClick={() => toggleTag('serviceInput', tag)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold border cursor-pointer transition-colors ${
                    active
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-[#f7f4ee] dark:bg-slate-900 text-[#5c5044] dark:text-slate-300 border-[rgba(154,106,62,0.2)] dark:border-slate-700 hover:border-emerald-500'
                  }`}
                >
                  {active ? `✓ ${tag}` : `+ ${tag}`}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 5. CÁC VẤN ĐỀ PHÁP LÝ BẢO VỆ & NHẬT KÝ THAY ĐỔI */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-[#fbf9f4] dark:bg-slate-900/70 rounded-2xl p-4 border border-[rgba(154,106,62,0.18)] dark:border-slate-700 space-y-2 text-xs">
          <p className="font-bold text-[#2b2721] dark:text-white flex items-center gap-1.5">
            <Lock className="w-4 h-4 text-[#9a6a3e] dark:text-amber-400" />
            <span>Thông tin Pháp lý &amp; Thuế được Khóa Bảo vệ</span>
          </p>
          <p className="text-[#5c5044] dark:text-slate-300">
            Danh nghĩa hiện tại: <strong>{MERCHANT_TYPE_LABELS[store?.merchantType || 'HOUSEHOLD'] || store?.merchantType}</strong>{' '}
            • Chiết khấu sàn: <strong>{Math.round((Number(store?.commissionRate) || 0.25) * 100)}%</strong>
          </p>
          <p className="text-[11px] text-[#7d7165] dark:text-slate-400 leading-relaxed">
            Các thông tin về CCCD, Giấy phép ĐKKD, Mã số thuế và Tỷ lệ khấu trừ hộ (1.5% đối với Cá nhân / Hộ kinh doanh) gắn trực tiếp với quyết toán Ví đối tác nên cần liên hệ Quản trị viên thẩm định lại nếu muốn chuyển đổi pháp nhân.
          </p>
        </div>

        <div className="bg-white dark:bg-slate-800/80 rounded-2xl p-4 border border-[rgba(154,106,62,0.18)] dark:border-slate-700 space-y-2 text-xs">
          <p className="font-bold text-[#2b2721] dark:text-white flex items-center gap-1.5">
            <History className="w-4 h-4 text-orange-500" />
            <span>Lịch sử chỉnh sửa gần đây</span>
          </p>
          {recentLogs.length === 0 ? (
            <p className="text-[11px] text-[#9c8e7f] dark:text-slate-500">
              Chưa có lịch sử tự chỉnh sửa hiển thị nào được ghi nhận.
            </p>
          ) : (
            <div className="space-y-1.5">
              {recentLogs.map((log, i) => (
                <div
                  key={`${log.changedAt || i}_${i}`}
                  className="flex items-start justify-between gap-2 text-[11px] py-1 border-b last:border-b-0 border-[rgba(154,106,62,0.1)] dark:border-slate-700/60"
                >
                  <span className="text-[#2b2721] dark:text-slate-200 font-medium">{log.summary}</span>
                  <span className="text-[#9c8e7f] dark:text-slate-400 shrink-0">
                    {log.changedAt ? new Date(log.changedAt).toLocaleString('vi-VN') : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Action Bar */}
      <div className="flex items-center justify-end gap-3 pt-1">
        <button
          type="button"
          onClick={handleReset}
          disabled={!isDirty || saving}
          className="px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold border border-[rgba(154,106,62,0.22)] dark:border-slate-700 bg-[#f7f4ee] dark:bg-slate-900 text-[#5c5044] dark:text-slate-300 hover:bg-[#efe8da] dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer flex items-center gap-1.5 transition-colors"
        >
          <RotateCcw className="w-4 h-4" />
          <span>Hoàn tác thay đổi</span>
        </button>
        <button
          type="submit"
          disabled={isStoreBanned || saving || needsPhoneProof}
          className="px-6 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-orange-600 hover:bg-orange-500 text-white shadow-lg shadow-orange-600/20 disabled:opacity-50 cursor-pointer flex items-center gap-2 transition-colors"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          <span>{saving ? 'Đang lưu thông tin...' : 'Lưu toàn bộ thay đổi'}</span>
        </button>
      </div>

      {/* Modal Bản đồ chọn tọa độ & địa chỉ mặt bằng */}
      <AddressPickerModal
        isOpen={showMapModal}
        onClose={() => setShowMapModal(false)}
        currentLocation={{
          lat: Number(form.latitude) || 10.7769,
          lng: Number(form.longitude) || 106.7009,
          address: form.address || 'TP. Hồ Chí Minh',
          shortAddress: form.district || form.city_name || 'TP.HCM'
        }}
        onSelectLocation={handleMapPicked}
        title="Chọn vị trí mặt bằng quán trên bản đồ"
        pinLabel="Vị trí mặt bằng quán"
        detailPlaceholder="Số nhà, hẻm, tầng hoặc điểm nhận diện mặt bằng..."
        confirmText="Xác nhận vị trí mặt bằng"
      />
    </form>
  );
}
