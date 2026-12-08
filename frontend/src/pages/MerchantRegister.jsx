import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  UtensilsCrossed, CheckCircle2, ChevronRight, ChevronLeft,
  Building, User, CreditCard, Clock, ArrowRight,
  Upload, AlertCircle, FileText, Check, ShieldCheck, Trash2,
  Image as ImageIcon, Briefcase, FileCheck, ExternalLink
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { storeApi } from '../api/client';
import { VIETNAM_CITIES, TOP_CITIES, OTHER_CITIES } from '../constants/vietnamLocations';
import { VIETNAM_VNPAY_BANKS } from '../constants/vietnamBanks';
import PhoneVerificationBox from '../components/PhoneVerificationBox';
import { isFirebasePhoneConfigured, normalizeVNPhone, isValidVNPhone } from '../utils/firebase';

/**
 * Nén ảnh tự động trên Canvas phía trình duyệt:
 * Giúp giảm kích thước ảnh (tối đa 1200px, chất lượng 85%),
 * đảm bảo dung lượng nhẹ (~150-300KB), tải lên nhanh và không bị lỗi PayloadTooLargeError.
 */
const compressImageFile = (file, maxWidth = 1200, quality = 0.85) => {
  return new Promise((resolve, reject) => {
    if (!file) return resolve('');
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Lỗi đọc file ảnh'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Định dạng ảnh không hợp lệ'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;

        if (width > maxWidth || height > maxWidth) {
          if (width > height) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          } else {
            width = Math.round((width * maxWidth) / height);
            height = maxWidth;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
};

/**
 * Component Tải lên ảnh / file chuyên biệt cho Hồ sơ Người bán FoodFast:
 * Cho phép người dùng tự tải ảnh từ máy tính (hoặc dán link),
 * xem trước hình ảnh, đổi ảnh hoặc xóa ảnh linh hoạt.
 */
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

const parseCuisineTypesInput = (text) => {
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
};

const inputClass =
  'w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-[#ede6d8]/40 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 dark:focus:border-[#b5814c] text-sm transition-colors';

function FileUploadBox({
  label,
  sublabel,
  required = false,
  value,
  onChange,
  aspectRatio = 'aspect-[16/10]',
  hint = 'Định dạng JPG, PNG (tối đa 5MB)',
  icon: IconComponent = Upload
}) {
  const fileInputRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [urlVal, setUrlVal] = useState('');

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      alert('Dung lượng ảnh gốc vượt quá 10MB. Vui lòng chọn ảnh nhỏ hơn.');
      return;
    }

    try {
      setLoading(true);
      const dataUrl = await compressImageFile(file);
      onChange(dataUrl);
    } catch (err) {
      alert('Không thể xử lý file ảnh: ' + err.message);
    } finally {
      setLoading(false);
      // Reset input để có thể chọn lại cùng một file nếu muốn
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleApplyUrl = () => {
    if (urlVal.trim()) {
      onChange(urlVal.trim());
      setShowUrlInput(false);
      setUrlVal('');
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label className="text-xs sm:text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 flex items-center gap-1">
          {required && <span className="text-red-500">*</span>}
          <span>{label}</span>
        </label>
        {sublabel && <span className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50">{sublabel}</span>}
      </div>

      <input
        type="file"
        ref={fileInputRef}
        accept="image/*"
        onChange={handleFileChange}
        className="hidden"
      />

      {value ? (
        <div className={`relative ${aspectRatio} w-full rounded-2xl overflow-hidden border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-gray-50 dark:bg-[#1f1b17] group shadow-xs`}>
          <img
            src={value}
            alt={label}
            className="w-full h-full object-cover"
          />
          {/* Overlay thao tác */}
          <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2 p-3">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#2a241e] text-gray-800 dark:text-[#ede6d8] text-xs font-bold hover:bg-orange-50 dark:hover:bg-orange-950/50 hover:text-orange-600 dark:hover:text-orange-400 transition shadow-sm flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" /> Đổi ảnh
            </button>
            <button
              type="button"
              onClick={() => onChange('')}
              className="px-3 py-1.5 rounded-xl bg-red-600 text-white text-xs font-bold hover:bg-red-700 transition shadow-sm flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> Xóa ảnh
            </button>
          </div>
          <div className="absolute bottom-2 left-2 bg-emerald-600/90 backdrop-blur-xs text-white text-[10px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1 shadow-sm">
            <Check className="w-3 h-3 stroke-[3]" /> Đã tải ảnh lên
          </div>
        </div>
      ) : (
        <div
          onClick={() => fileInputRef.current?.click()}
          className={`border-2 border-dashed border-gray-300 dark:border-[rgba(240,234,224,0.2)] hover:border-orange-500 dark:hover:border-orange-400 hover:bg-orange-50/20 dark:hover:bg-orange-950/20 rounded-2xl p-4 text-center cursor-pointer transition-all flex flex-col items-center justify-center ${aspectRatio} min-h-[140px] bg-gray-50/50 dark:bg-[#1f1b17]/60 group`}
        >
          {loading ? (
            <div className="flex flex-col items-center gap-2 text-orange-600 dark:text-orange-400">
              <div className="w-6 h-6 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" />
              <span className="text-xs font-bold">Đang tải và nén ảnh...</span>
            </div>
          ) : (
            <>
              <div className="w-10 h-10 rounded-full bg-white dark:bg-[#2a241e] text-gray-400 dark:text-[#ede6d8]/55 group-hover:text-orange-600 dark:group-hover:text-orange-400 group-hover:scale-110 shadow-xs flex items-center justify-center mb-2 transition-all border border-gray-200 dark:border-[rgba(240,234,224,0.14)]">
                <IconComponent className="w-5 h-5 stroke-[2]" />
              </div>
              <p className="text-xs font-bold text-gray-700 dark:text-[#ede6d8] group-hover:text-orange-600 dark:group-hover:text-orange-400">
                Bấm để tải ảnh từ máy tính
              </p>
              <p className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50 mt-0.5">{hint}</p>
            </>
          )}
        </div>
      )}

      {/* Tùy chọn dán link ảnh trực tiếp để test linh hoạt */}
      <div className="flex justify-end pt-0.5">
        {!showUrlInput ? (
          <button
            type="button"
            onClick={() => setShowUrlInput(true)}
            className="text-[11px] text-gray-400 dark:text-[#ede6d8]/55 hover:text-orange-600 dark:hover:text-orange-400 transition cursor-pointer"
          >
            Hoặc dán URL ảnh trực tiếp
          </button>
        ) : (
          <div className="flex items-center gap-1.5 w-full mt-1">
            <input
              type="text"
              value={urlVal}
              onChange={(e) => setUrlVal(e.target.value)}
              placeholder="Dán đường dẫn ảnh (https://...)"
              className="flex-1 px-3 py-1.5 text-xs border border-gray-200 dark:border-[rgba(240,234,224,0.16)] rounded-xl focus:outline-none focus:border-orange-500 bg-white dark:bg-[#1f1b17] text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-[#ede6d8]/40"
            />
            <button
              type="button"
              onClick={handleApplyUrl}
              className="px-3 py-1.5 text-xs bg-orange-600 text-white font-bold rounded-xl hover:bg-orange-700 cursor-pointer"
            >
              Áp dụng
            </button>
            <button
              type="button"
              onClick={() => setShowUrlInput(false)}
              className="px-2.5 py-1.5 text-xs text-gray-500 dark:text-[#ede6d8]/65 hover:text-gray-700 dark:hover:text-[#ede6d8] cursor-pointer"
            >
              Hủy
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function MerchantRegister() {
  const { user, isAuthenticated, loginWithToken } = useAuth();
  const navigate = useNavigate();

  const [currentStep, setCurrentStep] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [storePhoneProofToken, setStorePhoneProofToken] = useState('');
  const [verifiedStorePhone, setVerifiedStorePhone] = useState('');

  // Form State đầy đủ theo quy trình của FoodFast
  // LƯU Ý: Tuyệt đối không để ảnh mặc định, tất cả các trường ảnh khởi tạo bằng chuỗi rỗng để người dùng tự tải lên
  const [formData, setFormData] = useState({
    // Bước 1: Thông tin quán cơ bản
    brandName: '',
    specialtyDish: '',
    areaStreet: '',
    city: 'TP. Hồ Chí Minh',
    city_code: 'hcm',
    city_name: 'TP. Hồ Chí Minh',
    district: 'Thành Phố Thủ Đức',
    ward: 'Phường Phú Hữu',
    streetAddress: '',
    address_detail: '',
    phone: '',
    latitude: 10.7769,
    longitude: 106.7009,
    prep_time: 15,

    // Bước 2: Thông tin người đại diện & Pháp lý
    merchantType: 'INDIVIDUAL', // INDIVIDUAL | HOUSEHOLD | ENTERPRISE
    representativeName: user?.name || '',
    repEmail: user?.email || '',
    repPhone: '',
    repAltPhone: '',
    citizenId: '',
    citizenIdDate: '',
    citizenIdPlace: '',
    citizenIdFront: '', // Ảnh CCCD mặt trước (trống mặc định)
    citizenIdBack: '',  // Ảnh CCCD mặt sau (trống mặc định)

    // Dành cho Hộ kinh doanh (HOUSEHOLD):
    householdName: '', // Tên hộ kinh doanh
    householdTaxCode: '', // Mã số thuế / Mã số ĐKKD hộ kinh doanh
    householdBusinessLicense: '', // • Giấy đăng ký Hộ kinh doanh cá thể (bản gốc)

    // Dành cho Doanh nghiệp (ENTERPRISE):
    companyName: '', // Tên công ty / doanh nghiệp
    companyTaxCode: '', // Mã số thuế công ty
    companyBusinessLicense: '', // • Giấy phép đăng ký kinh doanh của công ty (hoặc chi nhánh)
    isLegalRepresentative: true, // Checkbox: "Tôi là người đại diện theo pháp luật"
    powerOfAttorney: '', // • Giấy ủy quyền (nếu người ký không phải đại diện pháp luật)

    // Mã số thuế chung & Giấy tờ bổ sung (nếu có)
    taxCode: '',
    taxImage: '',

    // Bước 3: Thông tin ngân hàng
    bankName: 'Vietcombank',
    bankAccountNumber: '',
    bankAccountHolder: user?.name || '',
    bankBranch: '',

    // Bước 4: Chi tiết quán
    operatingHours: {
      mon: { isOpen: true, openTime: '08:00', closeTime: '22:00' },
      tue: { isOpen: true, openTime: '08:00', closeTime: '22:00' },
      wed: { isOpen: true, openTime: '08:00', closeTime: '22:00' },
      thu: { isOpen: true, openTime: '08:00', closeTime: '22:00' },
      fri: { isOpen: true, openTime: '08:00', closeTime: '22:00' },
      sat: { isOpen: true, openTime: '08:00', closeTime: '22:00' },
      sun: { isOpen: false, openTime: '08:00', closeTime: '22:00' },
    },
    image: '', // Ảnh đại diện quán (trống mặc định)
    coverImage: '', // Ảnh bìa quán (trống mặc định)
    serviceTypes: ['Quán ăn'],
    cuisineTypes: ['Món Việt'],
    featuredDishes: ['Cơm tấm', 'Trà sữa'],
    parkingFee: 'Miễn phí',
    menuImages: [], // Ảnh thực đơn (trống mặc định)
  });
  const [cuisineInput, setCuisineInput] = useState('Món Việt');

  const togglePresetCuisine = (tag) => {
    const currentList = parseCuisineTypesInput(cuisineInput);
    const exists = currentList.some((c) => c.toLowerCase() === tag.toLowerCase());
    const nextList = exists
      ? currentList.filter((c) => c.toLowerCase() !== tag.toLowerCase())
      : [...currentList, tag];
    setCuisineInput(nextList.join(', '));
    setFormData((prev) => ({ ...prev, cuisineTypes: nextList }));
  };

  // Kiểm tra nếu chưa đăng nhập thì chuyển hướng sang login; nếu là ADMIN thì chuyển về trang quản trị
  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/login?redirect=/merchant/register');
    } else if (user?.role === 'ADMIN') {
      navigate('/admin');
    }
  }, [isAuthenticated, user?.role, navigate]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value,
      // Tự động đồng bộ tên chủ tài khoản theo tên đại diện nếu sửa tên đại diện
      ...(name === 'representativeName' ? { bankAccountHolder: value } : {}),
    }));
  };

  const handleOperatingHoursToggle = (day) => {
    setFormData((prev) => ({
      ...prev,
      operatingHours: {
        ...prev.operatingHours,
        [day]: {
          ...prev.operatingHours[day],
          isOpen: !prev.operatingHours[day].isOpen,
        },
      },
    }));
  };

  const handleOperatingHoursChange = (day, field, value) => {
    setFormData((prev) => ({
      ...prev,
      operatingHours: {
        ...prev.operatingHours,
        [day]: {
          ...prev.operatingHours[day],
          [field]: value,
        },
      },
    }));
  };

  const handleCityChange = (e) => {
    const val = e.target.value;
    const found = VIETNAM_CITIES.find((c) => c.name === val || c.code === val) || VIETNAM_CITIES[0];
    setFormData((prev) => ({
      ...prev,
      city: found.name,
      city_name: found.name,
      city_code: found.code
    }));
  };

  // Tạo tên quán đầy đủ
  const fullStoreName = [formData.brandName, formData.specialtyDish, formData.areaStreet]
    .filter(Boolean)
    .join(' - ');

  // Tạo địa chỉ đầy đủ
  const fullAddress = [formData.streetAddress, formData.ward, formData.district, formData.city]
    .filter(Boolean)
    .join(', ');

  const isStorePhoneVerified = Boolean(
    normalizeVNPhone(formData.phone) &&
    (
      (user?.phoneVerified && normalizeVNPhone(formData.phone) === normalizeVNPhone(user?.phone)) ||
      (storePhoneProofToken && normalizeVNPhone(formData.phone) === normalizeVNPhone(verifiedStorePhone))
    )
  );

  const handleNext = () => {
    setErrorMsg('');
    if (currentStep === 1) {
      if (!formData.brandName?.trim()) {
        setErrorMsg('Vui lòng nhập tên quán ăn/thương hiệu.');
        return;
      }
      if (!formData.phone?.trim()) {
        setErrorMsg('Vui lòng nhập số điện thoại liên hệ của quán.');
        return;
      }
      if (!isValidVNPhone(formData.phone)) {
        setErrorMsg('Số điện thoại liên hệ của quán phải là số di động Việt Nam hợp lệ (10 số, đầu 03/05/07/08/09).');
        return;
      }
      if (isFirebasePhoneConfigured && !isStorePhoneVerified) {
        setErrorMsg('Vui lòng bấm Gửi OTP SMS để xác thực số điện thoại quán trước khi sang bước tiếp theo.');
        return;
      }
      if (!formData.streetAddress?.trim()) {
        setErrorMsg('Vui lòng nhập số nhà và tên đường.');
        return;
      }
    } else if (currentStep === 2) {
      if (!formData.representativeName?.trim()) {
        setErrorMsg('Vui lòng nhập họ và tên người đại diện.');
        return;
      }
      if (!formData.repPhone?.trim()) {
        setErrorMsg('Vui lòng nhập số điện thoại nhận thông báo & thanh toán.');
        return;
      }
      if (!formData.citizenId?.trim()) {
        setErrorMsg('Vui lòng nhập số CMND / CCCD / Hộ chiếu.');
        return;
      }
      if (!formData.citizenIdPlace?.trim()) {
        setErrorMsg('Vui lòng nhập nơi cấp CMND / CCCD / Hộ chiếu.');
        return;
      }

      // Kiểm tra ảnh CCCD (Mặt trước & Mặt sau)
      if (!formData.citizenIdFront) {
        setErrorMsg('Vui lòng tải lên ảnh CMND/CCCD/Hộ chiếu mặt trước.');
        return;
      }
      if (!formData.citizenIdBack) {
        setErrorMsg('Vui lòng tải lên ảnh CMND/CCCD/Hộ chiếu mặt sau.');
        return;
      }

      // Kiểm tra bổ sung đối với Hộ kinh doanh
      if (formData.merchantType === 'HOUSEHOLD') {
        if (!formData.householdName?.trim()) {
          setErrorMsg('Vui lòng nhập Tên Hộ kinh doanh cá thể.');
          return;
        }
        if (!formData.householdBusinessLicense) {
          setErrorMsg('Vui lòng tải lên • Giấy đăng ký Hộ kinh doanh cá thể (bản gốc).');
          return;
        }
      }

      // Kiểm tra bổ sung đối với Doanh nghiệp
      if (formData.merchantType === 'ENTERPRISE') {
        if (!formData.companyName?.trim()) {
          setErrorMsg('Vui lòng nhập Tên Doanh nghiệp / Công ty.');
          return;
        }
        if (!formData.companyBusinessLicense) {
          setErrorMsg('Vui lòng tải lên • Giấy phép đăng ký kinh doanh của công ty (hoặc chi nhánh).');
          return;
        }
        if (!formData.isLegalRepresentative && !formData.powerOfAttorney) {
          setErrorMsg('Do người ký không phải đại diện pháp luật, vui lòng tải lên • Giấy ủy quyền.');
          return;
        }
      }
    } else if (currentStep === 3) {
      if (!formData.bankAccountNumber?.trim()) {
        setErrorMsg('Vui lòng nhập số tài khoản ngân hàng nhận tiền.');
        return;
      }
      if (!formData.bankAccountHolder?.trim()) {
        setErrorMsg('Vui lòng nhập tên chủ tài khoản ngân hàng.');
        return;
      }
    } else if (currentStep === 4) {
      if (!formData.image) {
        setErrorMsg('Vui lòng tải lên Ảnh đại diện quán (Avatar / Logo).');
        return;
      }
      if (!formData.coverImage) {
        setErrorMsg('Vui lòng tải lên Ảnh bìa quán (Cover photo).');
        return;
      }
      if (parseCuisineTypesInput(cuisineInput).length === 0) {
        setErrorMsg('Vui lòng nhập hoặc chọn ít nhất 1 loại Ẩm thực chính của quán.');
        return;
      }
    }

    setCurrentStep((prev) => Math.min(prev + 1, 5));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBack = () => {
    setErrorMsg('');
    setCurrentStep((prev) => Math.max(prev - 1, 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmit = async () => {
    if (!formData.citizenIdPlace?.trim()) {
      setErrorMsg('Vui lòng nhập nơi cấp CMND / CCCD / Hộ chiếu.');
      setCurrentStep(2);
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    try {
      const parsedCuisines = parseCuisineTypesInput(cuisineInput);
      const payload = {
        ...formData,
        citizenIdPlace: formData.citizenIdPlace.trim(),
        cuisineTypes: parsedCuisines.length > 0 ? parsedCuisines : ['Món Việt'],
        city_code: formData.city_code || 'hcm',
        city_name: formData.city_name || formData.city || 'TP. Hồ Chí Minh',
        address_detail: formData.streetAddress || '',
        name: fullStoreName || formData.brandName,
        address: fullAddress || `${formData.streetAddress}, ${formData.city}`,
        phone: normalizeVNPhone(formData.phone || formData.repPhone) || formData.phone || formData.repPhone,
        storePhoneProofToken: storePhoneProofToken || undefined,
        // Nền tảng đăng ký miễn phí 100%
        growthPackage: 'FREE',
        packagePrice: 0,
        // Đảm bảo có ảnh hợp lệ gửi lên backend
        image: formData.image || formData.citizenIdFront || '',
        coverImage: formData.coverImage || formData.image || ''
      };

      const res = await storeApi.register(payload);
      if (res.data?.success) {
        const userId = user?.id || user?._id || user?.userId;
        if (userId) {
          localStorage.setItem(`foodfast_store_status_${userId}`, 'PENDING');
        }
        navigate('/merchant/status');
      } else {
        setErrorMsg(res.data?.message || 'Có lỗi xảy ra khi đăng ký');
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.message || err.message || 'Lỗi gửi hồ sơ đăng ký');
    } finally {
      setSubmitting(false);
    }
  };

  // Danh sách các bước Stepper
  const steps = [
    { num: 1, title: 'Thông tin cơ bản', desc: 'Tên & Địa chỉ quán' },
    { num: 2, title: 'Người đại diện', desc: 'CCCD & Pháp lý' },
    { num: 3, title: 'Ngân hàng', desc: 'Tài khoản nhận tiền' },
    { num: 4, title: 'Chi tiết quán', desc: 'Ảnh & Thời gian mở' },
    { num: 5, title: 'Xác nhận', desc: 'Kiểm tra & Gửi duyệt' },
  ];

  return (
    <div className="min-h-screen pb-16 text-[#2b2721] dark:text-[#ede6d8] transition-colors">
      {/* Top Header Minimalist */}
      <div className="bg-[#f7f4ee]/95 dark:bg-[#1c1916]/95 backdrop-blur-md border-b border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] transition-colors">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full overflow-hidden flex items-center justify-center shrink-0 drop-shadow-xs">
              <img
                src="/foodfast-logo.png"
                alt="FoodFast Logo"
                className="w-full h-full object-contain"
              />
            </div>
            <div>
              <h1 className="sketch-title text-2xl font-bold text-[#2b2721] dark:text-[#ede6d8] leading-tight">Đăng ký trở thành Người Bán</h1>
              <p className="text-xs text-[#2b2721]/60 dark:text-[#ede6d8]/60">Quy trình mở gian hàng đối tác FoodFast tiêu chuẩn</p>
            </div>
          </div>
          <button
            onClick={() => navigate('/')}
            className="text-xs text-[#2b2721]/70 dark:text-[#ede6d8]/70 hover:text-[#2b2721] dark:hover:text-[#ede6d8] px-3.5 py-1.5 rounded-xl bg-[#f2ece1] dark:bg-[#25201a] border border-[rgba(154,106,62,0.2)] dark:border-[rgba(240,234,224,0.15)] cursor-pointer transition-colors"
          >
            Về trang chủ
          </button>
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 mt-6">
        {/* Stepper Progress Bar */}
        <div className="sketch-panel rounded-3xl p-4 sm:p-6 mb-6">
          <div className="flex items-center justify-between overflow-x-auto py-2 gap-2">
            {steps.map((st, idx) => (
              <React.Fragment key={st.num}>
                <div className="flex flex-col items-center min-w-[70px] text-center">
                  <div
                    className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-sm transition-all ${
                      currentStep === st.num
                        ? 'bg-[#9a6a3e] text-white shadow-md shadow-[#9a6a3e]/30 ring-4 ring-[#f2ece1] dark:ring-[#3a2f24]'
                        : currentStep > st.num
                        ? 'bg-emerald-500 text-white'
                        : 'bg-gray-100 dark:bg-[#2b2520] text-gray-400 dark:text-[#ede6d8]/50'
                    }`}
                  >
                    {currentStep > st.num ? <Check className="w-4 h-4 stroke-[3]" /> : st.num}
                  </div>
                  <span
                    className={`text-xs mt-2 font-medium whitespace-nowrap ${
                      currentStep === st.num ? 'text-orange-600 dark:text-orange-400 font-bold' : 'text-gray-500 dark:text-[#ede6d8]/60'
                    }`}
                  >
                    {st.title}
                  </span>
                </div>
                {idx < steps.length - 1 && (
                  <div
                    className={`flex-1 h-0.5 min-w-[20px] transition-colors ${
                      currentStep > st.num ? 'bg-emerald-500' : 'bg-gray-200 dark:bg-[rgba(240,234,224,0.14)]'
                    }`}
                  />
                )}
              </React.Fragment>
            ))}
          </div>
        </div>

        {/* Error Alert */}
        {errorMsg && (
          <div className="mb-6 p-4 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-200 text-sm flex items-center gap-2">
            <AlertCircle className="w-5 h-5 flex-shrink-0 text-red-500 dark:text-red-400" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Step Content Cards */}
        <div className="bg-white dark:bg-[#1e1a16] rounded-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.12)] shadow-sm p-6 sm:p-8 transition-colors">
          {/* ================================================================= */}
          {/* BƯỚC 1: THÔNG TIN QUÁN CƠ BẢN */}
          {/* ================================================================= */}
          {currentStep === 1 && (
            <div className="space-y-6">
              <div className="border-b border-gray-100 dark:border-[rgba(240,234,224,0.1)] pb-4">
                <h2 className="text-xl font-bold text-gray-800 dark:text-[#ede6d8]">Thông tin quán cơ bản</h2>
                <p className="text-sm text-gray-500 dark:text-[#ede6d8]/60 mt-1">Cung cấp tên và địa chỉ thực tế của cửa hàng</p>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                  <span className="text-red-500">*</span> Tên quán
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    name="brandName"
                    value={formData.brandName}
                    onChange={handleChange}
                    placeholder="Tên thương hiệu (vd: Vnet Food)"
                    className={inputClass}
                  />
                  <input
                    type="text"
                    name="specialtyDish"
                    value={formData.specialtyDish}
                    onChange={handleChange}
                    placeholder="Món đặc trưng (vd: Chè thái)"
                    className={inputClass}
                  />
                  <input
                    type="text"
                    name="areaStreet"
                    value={formData.areaStreet}
                    onChange={handleChange}
                    placeholder="Khu vực/Đường (vd: Thủ Đức)"
                    className={inputClass}
                  />
                </div>
                <div className="mt-2.5 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200/60 dark:border-amber-700/40 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
                  <span className="font-bold">💡 Gợi ý:</span>
                  <span>Tên quán nên đặt theo thứ tự: Tên quán, món đặc trưng và tên đường/khu vực. Tên hiển thị: <strong>{fullStoreName || '(Chưa nhập đủ)'}</strong></span>
                </div>
              </div>

              <div className="sm:w-2/3">
                <PhoneVerificationBox
                  phone={formData.phone}
                  onPhoneChange={(val) => {
                    setFormData((prev) => ({ ...prev, phone: val }));
                    if (normalizeVNPhone(val) !== normalizeVNPhone(verifiedStorePhone)) {
                      setStorePhoneProofToken('');
                      setVerifiedStorePhone('');
                    }
                  }}
                  isVerified={isStorePhoneVerified}
                  purpose="STORE_REGISTER"
                  syncWithBackend={true}
                  label="* Số điện thoại liên hệ của quán (Xác thực SMS chống quán ảo)"
                  placeholder="0969535231"
                  onVerified={({ phone: vPhone, storePhoneProofToken: proofToken, token: newToken, user: updatedUser }) => {
                    setFormData((prev) => ({
                      ...prev,
                      phone: vPhone,
                      repPhone: prev.repPhone || vPhone
                    }));
                    setVerifiedStorePhone(vPhone);
                    if (proofToken) setStorePhoneProofToken(proofToken);
                    if (newToken && updatedUser) {
                      loginWithToken(newToken, updatedUser);
                    }
                    setErrorMsg('');
                  }}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                    <span className="text-red-500">*</span> Thành phố
                  </label>
                  <select
                    name="city"
                    value={formData.city}
                    onChange={handleCityChange}
                    className={inputClass}
                  >
                    <optgroup label="Thành phố trọng điểm" className="bg-white dark:bg-[#1f1b17]">
                      {TOP_CITIES.map((c) => (
                        <option key={c.code} value={c.name}>{c.name}</option>
                      ))}
                    </optgroup>
                    <optgroup label="Tất cả 63 Tỉnh/Thành phố" className="bg-white dark:bg-[#1f1b17]">
                      {OTHER_CITIES.map((c) => (
                        <option key={c.code} value={c.name}>{c.name}</option>
                      ))}
                    </optgroup>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                    <span className="text-red-500">*</span> Quận/Huyện
                  </label>
                  <input
                    type="text"
                    name="district"
                    value={formData.district}
                    onChange={handleChange}
                    placeholder="Thành Phố Thủ Đức"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                    <span className="text-red-500">*</span> Phường/Xã
                  </label>
                  <input
                    type="text"
                    name="ward"
                    value={formData.ward}
                    onChange={handleChange}
                    placeholder="Phường Phú Hữu"
                    className={inputClass}
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                  <span className="text-red-500">*</span> Số nhà và Đường/Phố
                </label>
                <input
                  type="text"
                  name="streetAddress"
                  value={formData.streetAddress}
                  onChange={handleChange}
                  placeholder="Số 2 đường Võ Văn Ngân"
                  className={inputClass}
                />
                <p className="text-xs text-gray-400 dark:text-[#ede6d8]/50 mt-1.5">Địa chỉ này phải là địa điểm kinh doanh thực tế để shipper tới lấy món.</p>
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* BƯỚC 2: THÔNG TIN NGƯỜI ĐẠI DIỆN & PHÁP LÝ THEO DANH NGHĨA */}
          {/* ================================================================= */}
          {currentStep === 2 && (
            <div className="space-y-6">
              <div className="border-b border-gray-100 dark:border-[rgba(240,234,224,0.1)] pb-4">
                <h2 className="text-xl font-bold text-gray-800 dark:text-[#ede6d8]">Thông tin người đại diện & Pháp lý</h2>
                <p className="text-sm text-gray-500 dark:text-[#ede6d8]/60 mt-1">
                  Đăng ký dưới danh nghĩa Cá nhân, Hộ kinh doanh hoặc Doanh nghiệp
                </p>
              </div>

              {/* Lựa chọn danh nghĩa: Cá nhân | Hộ kinh doanh | Doanh nghiệp */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                  <span className="text-red-500">*</span> Đăng ký dưới danh nghĩa
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {[
                    { id: 'INDIVIDUAL', label: 'Cá nhân', desc: 'Quán ăn nhỏ, vỉa hè, cá nhân tự doanh' },
                    { id: 'HOUSEHOLD', label: 'Hộ kinh doanh', desc: 'Có Giấy chứng nhận ĐK Hộ kinh doanh cá thể' },
                    { id: 'ENTERPRISE', label: 'Doanh nghiệp', desc: 'Công ty TNHH, CP, Chi nhánh hoặc Chuỗi' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFormData({ ...formData, merchantType: tab.id })}
                      className={`p-3.5 rounded-2xl text-left border-2 transition-all cursor-pointer ${
                        formData.merchantType === tab.id
                          ? 'border-orange-600 bg-orange-50/60 dark:bg-orange-950/35 shadow-sm ring-2 ring-orange-500/10'
                          : 'border-gray-200 dark:border-[rgba(240,234,224,0.14)] bg-white dark:bg-[#24201b] hover:border-gray-300 dark:hover:border-[rgba(240,234,224,0.28)]'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className={`text-sm font-bold ${formData.merchantType === tab.id ? 'text-orange-600 dark:text-orange-400' : 'text-gray-900 dark:text-[#ede6d8]'}`}>
                          {tab.label}
                        </span>
                        <div className={`w-4 h-4 rounded-full border flex items-center justify-center ${
                          formData.merchantType === tab.id ? 'border-orange-600 bg-orange-600' : 'border-gray-300 dark:border-[rgba(240,234,224,0.3)]'
                        }`}>
                          {formData.merchantType === tab.id && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                        </div>
                      </div>
                      <p className="text-[11px] text-gray-500 dark:text-[#ede6d8]/60 leading-snug">{tab.desc}</p>
                    </button>
                  ))}
                </div>
              </div>

              {/* ========================================================================= */}
              {/* TRƯỜNG BỔ SUNG NẾU LÀ HỘ KINH DOANH */}
              {/* ========================================================================= */}
              {formData.merchantType === 'HOUSEHOLD' && (
                <div className="p-4 sm:p-5 rounded-2xl bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-700/40 space-y-4">
                  <div className="flex items-center gap-2 border-b border-amber-200/60 dark:border-amber-700/40 pb-2.5">
                    <Briefcase className="w-5 h-5 text-amber-700 dark:text-amber-400" />
                    <div>
                      <h3 className="text-sm font-bold text-amber-950 dark:text-amber-200">Thông tin Hộ kinh doanh cá thể</h3>
                      <p className="text-xs text-amber-800 dark:text-amber-300/80">Cung cấp giấy tờ bổ sung theo quy định đăng ký Hộ kinh doanh</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs sm:text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1">
                        <span className="text-red-500">*</span> Tên Hộ kinh doanh cá thể
                      </label>
                      <input
                        type="text"
                        name="householdName"
                        value={formData.householdName}
                        onChange={handleChange}
                        placeholder="vd: Hộ kinh doanh Quán Ăn Ngon Sài Gòn"
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs sm:text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1">
                        Mã số thuế / Mã số ĐKKD Hộ kinh doanh
                      </label>
                      <input
                        type="text"
                        name="householdTaxCode"
                        value={formData.householdTaxCode}
                        onChange={handleChange}
                        placeholder="vd: 0314567890-001"
                        className={inputClass}
                      />
                    </div>
                  </div>

                  {/* Giấy đăng ký Hộ kinh doanh cá thể (bản gốc) */}
                  <div>
                    <FileUploadBox
                      label="• Giấy đăng ký Hộ kinh doanh cá thể (bản gốc)"
                      sublabel="Bản gốc chụp rõ mộc đỏ"
                      required={true}
                      value={formData.householdBusinessLicense}
                      onChange={(val) => setFormData({ ...formData, householdBusinessLicense: val })}
                      hint="Bản chụp gốc rõ nét trang có dấu mộc đỏ và thông tin chủ hộ kinh doanh"
                      icon={FileCheck}
                    />
                  </div>
                </div>
              )}

              {/* ========================================================================= */}
              {/* TRƯỜNG BỔ SUNG NẾU LÀ DOANH NGHIỆP */}
              {/* ========================================================================= */}
              {formData.merchantType === 'ENTERPRISE' && (
                <div className="p-4 sm:p-5 rounded-2xl bg-blue-50/60 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-700/40 space-y-4">
                  <div className="flex items-center gap-2 border-b border-blue-200/60 dark:border-blue-700/40 pb-2.5">
                    <Building className="w-5 h-5 text-blue-700 dark:text-blue-400" />
                    <div>
                      <h3 className="text-sm font-bold text-blue-950 dark:text-blue-200">Thông tin Doanh nghiệp & Pháp lý</h3>
                      <p className="text-xs text-blue-800 dark:text-blue-300/80">Cung cấp giấy phép ĐKKD công ty và giấy ủy quyền (nếu có)</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs sm:text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1">
                        <span className="text-red-500">*</span> Tên Doanh nghiệp / Công ty (hoặc chi nhánh)
                      </label>
                      <input
                        type="text"
                        name="companyName"
                        value={formData.companyName}
                        onChange={handleChange}
                        placeholder="vd: CÔNG TY TNHH THỰC PHẨM & DỊCH VỤ ABC"
                        className={`${inputClass} uppercase`}
                      />
                    </div>
                    <div>
                      <label className="block text-xs sm:text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1">
                        <span className="text-red-500">*</span> Mã số thuế Doanh nghiệp
                      </label>
                      <input
                        type="text"
                        name="companyTaxCode"
                        value={formData.companyTaxCode}
                        onChange={handleChange}
                        placeholder="vd: 0312345678"
                        className={inputClass}
                      />
                    </div>
                  </div>

                  {/* 1. Giấy phép đăng ký kinh doanh của công ty (hoặc chi nhánh) */}
                  <div>
                    <FileUploadBox
                      label="• Giấy phép đăng ký kinh doanh của công ty (hoặc chi nhánh)"
                      sublabel="Bản gốc / sao y còn hiệu lực"
                      required={true}
                      value={formData.companyBusinessLicense}
                      onChange={(val) => setFormData({ ...formData, companyBusinessLicense: val })}
                      hint="Ảnh chụp Giấy chứng nhận Đăng ký Doanh nghiệp (tất cả các mặt có dấu mộc)"
                      icon={Building}
                    />
                  </div>

                  {/* 2. Giấy ủy quyền (nếu người ký không phải đại diện pháp luật) */}
                  <div className="pt-2 border-t border-blue-200/60 dark:border-blue-700/40 space-y-3">
                    <label className="flex items-center gap-2 cursor-pointer text-xs sm:text-sm text-gray-800 dark:text-[#ede6d8] font-semibold">
                      <input
                        type="checkbox"
                        checked={formData.isLegalRepresentative}
                        onChange={(e) => setFormData({ ...formData, isLegalRepresentative: e.target.checked })}
                        className="rounded text-blue-600 focus:ring-blue-500"
                      />
                      <span>Người đại diện ký kết là Người đại diện theo pháp luật (Ghi trên ĐKKD)</span>
                    </label>

                    {!formData.isLegalRepresentative && (
                      <div className="animate-fadeIn">
                        <FileUploadBox
                          label="• Giấy ủy quyền (nếu người ký không phải đại diện pháp luật)"
                          sublabel="Bản gốc có chữ ký & con dấu công ty"
                          required={true}
                          value={formData.powerOfAttorney}
                          onChange={(val) => setFormData({ ...formData, powerOfAttorney: val })}
                          hint="Bản gốc Giấy ủy quyền cho phép người ký đại diện tham gia ký kết hợp đồng hợp tác FoodFast"
                          icon={FileText}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* ========================================================================= */}
              {/* THÔNG TIN NGƯỜI ĐẠI DIỆN KÝ KẾT */}
              {/* ========================================================================= */}
              <div className="space-y-4 pt-2">
                <h3 className="text-sm font-bold text-gray-800 dark:text-[#ede6d8] border-b border-gray-100 dark:border-[rgba(240,234,224,0.1)] pb-2">
                  Thông tin cá nhân người đại diện
                </h3>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1.5">
                    <span className="text-red-500">*</span> Tên đầy đủ người đại diện
                  </label>
                  <input
                    type="text"
                    name="representativeName"
                    value={formData.representativeName}
                    onChange={handleChange}
                    placeholder="Nguyễn Ngọc Định"
                    className={inputClass}
                  />
                  <p className="text-xs text-gray-400 dark:text-[#ede6d8]/50 mt-1">Tên của người đăng ký phải trùng với tên chủ TK ngân hàng nhận thanh toán doanh thu.</p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1.5">
                      <span className="text-red-500">*</span> Email nhận báo cáo doanh thu
                    </label>
                    <input
                      type="email"
                      name="repEmail"
                      value={formData.repEmail}
                      onChange={handleChange}
                      placeholder="merchant@gmail.com"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1.5">
                      <span className="text-red-500">*</span> Số điện thoại đăng ký thanh toán tự động
                    </label>
                    <input
                      type="text"
                      name="repPhone"
                      value={formData.repPhone}
                      onChange={handleChange}
                      placeholder="0969535231"
                      className={inputClass}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1.5">
                      <span className="text-red-500">*</span> Số CMND/CCCD/Hộ chiếu
                    </label>
                    <input
                      type="text"
                      name="citizenId"
                      value={formData.citizenId}
                      onChange={handleChange}
                      placeholder="082096010945"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1.5">
                      Ngày cấp
                    </label>
                    <input
                      type="date"
                      name="citizenIdDate"
                      value={formData.citizenIdDate}
                      onChange={handleChange}
                      className={`${inputClass} dark:[color-scheme:dark]`}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1.5">
                      <span className="text-red-500">*</span> Nơi cấp
                    </label>
                    <input
                      type="text"
                      name="citizenIdPlace"
                      required
                      value={formData.citizenIdPlace}
                      onChange={handleChange}
                      placeholder="Cục CS QLHC về TTXH"
                      className={inputClass}
                    />
                  </div>
                </div>

                {/* Upload CMND/CCCD (Mặt trước & Mặt sau) - NGƯỜI DÙNG TỰ TẢI ẢNH LÊN */}
                <div>
                  <div className="mb-2">
                    <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85">
                      <span className="text-red-500">*</span> Ảnh chụp CMND/CCCD/Hộ chiếu (Mặt trước & Mặt sau)
                    </label>
                    <p className="text-xs text-gray-400 dark:text-[#ede6d8]/50">Chụp rõ các thông tin, không bị mờ nhòe hoặc lóa ánh sáng</p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <FileUploadBox
                      label="Mặt trước CMND/CCCD"
                      required={true}
                      value={formData.citizenIdFront}
                      onChange={(val) => setFormData({ ...formData, citizenIdFront: val })}
                      hint="Ảnh chụp mặt trước có ảnh và thông tin cá nhân"
                      icon={User}
                    />

                    <FileUploadBox
                      label="Mặt sau CMND/CCCD"
                      required={true}
                      value={formData.citizenIdBack}
                      onChange={(val) => setFormData({ ...formData, citizenIdBack: val })}
                      hint="Ảnh chụp mặt sau có vân tay và đặc điểm nhân dạng"
                      icon={User}
                    />
                  </div>
                </div>

                {/* Mã số thuế cá nhân / giấy tờ liên quan nếu có */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-1.5">
                      Mã số thuế cá nhân (nếu có)
                    </label>
                    <input
                      type="text"
                      name="taxCode"
                      value={formData.taxCode}
                      onChange={handleChange}
                      placeholder="312259544"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <FileUploadBox
                      label="Ảnh chụp Đăng ký thuế / MST (nếu có)"
                      required={false}
                      value={formData.taxImage}
                      onChange={(val) => setFormData({ ...formData, taxImage: val })}
                      hint="Ảnh chụp giấy xác nhận mã số thuế cá nhân"
                      icon={FileText}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* BƯỚC 3: THÔNG TIN NGÂN HÀNG */}
          {/* ================================================================= */}
          {currentStep === 3 && (
            <div className="space-y-6">
              <div className="border-b border-gray-100 dark:border-[rgba(240,234,224,0.1)] pb-4">
                <h2 className="text-xl font-bold text-gray-800 dark:text-[#ede6d8]">Thông tin quán - Thông tin ngân hàng</h2>
                <p className="text-sm text-gray-500 dark:text-[#ede6d8]/60 mt-1">Tài khoản sẽ nhận doanh thu bán hàng tự động hàng ngày</p>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                  <span className="text-red-500">*</span> Tên ngân hàng
                </label>
                <select
                  name="bankName"
                  value={formData.bankName}
                  onChange={handleChange}
                  className={inputClass}
                >
                  {VIETNAM_VNPAY_BANKS.map((bank) => (
                    <option key={bank.code} value={bank.value}>
                      [{bank.code}] {bank.shortName} - {bank.fullName}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                  <span className="text-red-500">*</span> Số tài khoản ngân hàng
                </label>
                <input
                  type="text"
                  name="bankAccountNumber"
                  value={formData.bankAccountNumber}
                  onChange={handleChange}
                  placeholder="1033618225"
                  className={inputClass}
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                  <span className="text-red-500">*</span> Tên chủ tài khoản ngân hàng
                </label>
                <input
                  type="text"
                  name="bankAccountHolder"
                  value={formData.bankAccountHolder}
                  onChange={handleChange}
                  placeholder="NGUYEN NGOC DINH"
                  className={`${inputClass} uppercase`}
                />
                <p className="text-xs text-gray-400 dark:text-[#ede6d8]/50 mt-1">Tên chủ TK ngân hàng nhận thanh toán doanh thu phải trùng với tên người đại diện.</p>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                  Chi nhánh ngân hàng
                </label>
                <input
                  type="text"
                  name="bankBranch"
                  value={formData.bankBranch}
                  onChange={handleChange}
                  placeholder="Hồ Chí Minh (Vietcombank) / Chi nhánh Thủ Đức"
                  className={inputClass}
                />
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* BƯỚC 4: THÔNG TIN QUÁN - CHI TIẾT & HÌNH ẢNH (TỰ TẢI LÊN) */}
          {/* ================================================================= */}
          {currentStep === 4 && (
            <div className="space-y-6">
              <div className="border-b border-gray-100 dark:border-[rgba(240,234,224,0.1)] pb-4">
                <h2 className="text-xl font-bold text-gray-800 dark:text-[#ede6d8]">Thông tin quán - Chi tiết</h2>
                <p className="text-sm text-gray-500 dark:text-[#ede6d8]/60 mt-1">Thời gian phục vụ, hình ảnh đại diện và thực đơn mẫu</p>
              </div>

              {/* Giờ mở cửa */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-3">
                  <span className="text-red-500">*</span> Thời gian mở cửa trong tuần
                </label>
                <div className="space-y-2.5">
                  {[
                    { key: 'mon', label: 'Thứ 2' },
                    { key: 'tue', label: 'Thứ 3' },
                    { key: 'wed', label: 'Thứ 4' },
                    { key: 'thu', label: 'Thứ 5' },
                    { key: 'fri', label: 'Thứ 6' },
                    { key: 'sat', label: 'Thứ 7' },
                    { key: 'sun', label: 'Chủ Nhật' },
                  ].map((d) => {
                    const item = formData.operatingHours[d.key] || { isOpen: true, openTime: '08:00', closeTime: '22:00' };
                    return (
                      <div key={d.key} className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)] bg-white dark:bg-[#24201b]/70 hover:bg-gray-50/50 dark:hover:bg-[#2a251f] transition-colors">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => handleOperatingHoursToggle(d.key)}
                            className={`w-11 h-6 flex items-center rounded-full p-1 transition-colors cursor-pointer ${
                              item.isOpen ? 'bg-orange-600' : 'bg-gray-300 dark:bg-[#3a332b]'
                            }`}
                          >
                            <div
                              className={`bg-white w-4 h-4 rounded-full shadow-md transform transition-transform ${
                                item.isOpen ? 'translate-x-5' : 'translate-x-0'
                              }`}
                            />
                          </button>
                          <span className="text-sm font-semibold text-gray-800 dark:text-[#ede6d8] w-20">{d.label}</span>
                          <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${item.isOpen ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300' : 'bg-gray-100 dark:bg-[#2f2923] text-gray-500 dark:text-[#ede6d8]/60'}`}>
                            {item.isOpen ? 'Mở cửa' : 'Đóng cửa'}
                          </span>
                        </div>

                        {item.isOpen && (
                          <div className="flex items-center gap-2">
                            <input
                              type="time"
                              value={item.openTime}
                              onChange={(e) => handleOperatingHoursChange(d.key, 'openTime', e.target.value)}
                              className="px-2 py-1 text-xs border border-gray-200 dark:border-[rgba(240,234,224,0.16)] rounded-lg bg-white dark:bg-[#1f1b17] text-gray-900 dark:text-[#ede6d8] dark:[color-scheme:dark]"
                            />
                            <span className="text-xs text-gray-400 dark:text-[#ede6d8]/50">-</span>
                            <input
                              type="time"
                              value={item.closeTime}
                              onChange={(e) => handleOperatingHoursChange(d.key, 'closeTime', e.target.value)}
                              className="px-2 py-1 text-xs border border-gray-200 dark:border-[rgba(240,234,224,0.16)] rounded-lg bg-white dark:bg-[#1f1b17] text-gray-900 dark:text-[#ede6d8] dark:[color-scheme:dark]"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Hình ảnh đại diện & Ảnh bìa - NGƯỜI DÙNG TỰ TẢI ẢNH LÊN */}
              <div>
                <h3 className="text-sm font-bold text-gray-800 dark:text-[#ede6d8] mb-2">Hình ảnh gian hàng trên FoodFast</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FileUploadBox
                    label="Ảnh đại diện quán (550x550px)"
                    sublabel="Logo / Hình món ăn chính"
                    required={true}
                    value={formData.image}
                    onChange={(val) => setFormData({ ...formData, image: val })}
                    aspectRatio="aspect-square"
                    hint="Tải lên ảnh vuông hiển thị trong danh sách quán"
                    icon={ImageIcon}
                  />

                  <FileUploadBox
                    label="Ảnh bìa quán (960x550px)"
                    sublabel="Banner đầu trang gian hàng"
                    required={true}
                    value={formData.coverImage}
                    onChange={(val) => setFormData({ ...formData, coverImage: val })}
                    aspectRatio="aspect-[16/9]"
                    hint="Tải lên ảnh ngang hiển thị trên banner đầu quán"
                    icon={ImageIcon}
                  />
                </div>
              </div>

              {/* Phí gửi xe & Thời gian chuẩn bị món */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">Phí gửi xe</label>
                  <select
                    name="parkingFee"
                    value={formData.parkingFee}
                    onChange={handleChange}
                    className={inputClass}
                  >
                    <option value="Miễn phí">Miễn phí</option>
                    <option value="5.000đ">5.000đ</option>
                    <option value="10.000đ">10.000đ</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                    Chuẩn bị món (phút)
                  </label>
                  <input
                    type="number"
                    min="5"
                    max="60"
                    name="prep_time"
                    value={formData.prep_time || 15}
                    onChange={(e) => setFormData({ ...formData, prep_time: Number(e.target.value) || 15 })}
                    className={inputClass}
                    placeholder="15"
                  />
                  <p className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50 mt-1">Dùng để tính thời gian giao thực tế</p>
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-700 dark:text-[#ede6d8]/85 mb-2">
                    <span className="text-red-500">*</span> Ẩm thực chính
                  </label>
                  <input
                    type="text"
                    name="cuisineTypes"
                    value={cuisineInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCuisineInput(val);
                      setFormData((prev) => ({
                        ...prev,
                        cuisineTypes: parseCuisineTypesInput(val)
                      }));
                    }}
                    placeholder="VD: Món Việt, Trà sữa, Ăn vặt"
                    className={inputClass}
                  />
                  <p className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50 mt-1">
                    Nhập tự do (phân tách bằng dấu phẩy) hoặc chọn nhanh bên dưới
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 -mt-2">
                {PRESET_CUISINE_TYPES.map((tag) => {
                  const active = parseCuisineTypesInput(cuisineInput).some(
                    (c) => c.toLowerCase() === tag.toLowerCase()
                  );
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => togglePresetCuisine(tag)}
                      className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-all cursor-pointer ${
                        active
                          ? 'bg-orange-600 text-white border-orange-600 shadow-2xs'
                          : 'bg-gray-50 dark:bg-[#24201b] text-gray-700 dark:text-[#ede6d8]/80 border-gray-200 dark:border-[rgba(240,234,224,0.14)] hover:border-orange-400'
                      }`}
                    >
                      {active ? `✓ ${tag}` : `+ ${tag}`}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* BƯỚC 5: XÁC NHẬN HỒ SƠ & GỬI DUYỆT (REVIEW SCREEN) */}
          {/* ================================================================= */}
          {currentStep === 5 && (
            <div className="space-y-6">
              <div className="border-b border-gray-100 dark:border-[rgba(240,234,224,0.1)] pb-4">
                <h2 className="text-xl font-bold text-gray-800 dark:text-[#ede6d8]">Vui lòng kiểm tra kỹ trước khi gửi yêu cầu</h2>
                <p className="text-sm text-gray-500 dark:text-[#ede6d8]/60 mt-1">Thông tin này sẽ được gửi tới Ban quản trị hệ thống FoodFast để xét duyệt</p>
              </div>

              {/* Tóm tắt Bước 1 */}
              <div className="p-4 rounded-xl bg-gray-50 dark:bg-[#24201b] border border-gray-100 dark:border-[rgba(240,234,224,0.1)] space-y-2 text-sm">
                <h3 className="font-bold text-gray-900 dark:text-[#ede6d8] border-b border-gray-200 dark:border-[rgba(240,234,224,0.12)] pb-1.5">Thông tin quán - Cơ bản</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Tên quán:</span> <strong>{fullStoreName}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Số điện thoại:</span> <strong>{formData.phone}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Tỉnh/Thành phố:</span> <strong>{formData.city}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Quận/Huyện:</span> <strong>{formData.district}</strong></div>
                  <div className="sm:col-span-2"><span className="text-gray-500 dark:text-[#ede6d8]/60">Ẩm thực chính:</span> <strong>{parseCuisineTypesInput(cuisineInput).join(', ') || 'Món Việt'}</strong></div>
                  <div className="sm:col-span-2"><span className="text-gray-500 dark:text-[#ede6d8]/60">Địa chỉ đầy đủ:</span> <strong>{fullAddress}</strong></div>
                </div>
              </div>

              {/* Tóm tắt Bước 2 & Giấy tờ pháp lý */}
              <div className="p-4 rounded-xl bg-gray-50 dark:bg-[#24201b] border border-gray-100 dark:border-[rgba(240,234,224,0.1)] space-y-3 text-sm">
                <h3 className="font-bold text-gray-900 dark:text-[#ede6d8] border-b border-gray-200 dark:border-[rgba(240,234,224,0.12)] pb-1.5">
                  Thông tin người đại diện & Pháp lý
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-gray-500 dark:text-[#ede6d8]/60">Đăng ký với danh nghĩa:</span>{' '}
                    <strong className="text-orange-600 dark:text-orange-400">
                      {formData.merchantType === 'ENTERPRISE' ? 'Doanh nghiệp' : formData.merchantType === 'HOUSEHOLD' ? 'Hộ kinh doanh' : 'Cá nhân'}
                    </strong>
                  </div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Tên đại diện:</span> <strong>{formData.representativeName}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Email:</span> <strong>{formData.repEmail}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Số điện thoại:</span> <strong>{formData.repPhone}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Số CMND/CCCD:</span> <strong>****{formData.citizenId.slice(-4) || '0945'}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Nơi cấp:</span> <strong>{formData.citizenIdPlace || 'Chưa điền'}</strong></div>

                  {formData.merchantType === 'HOUSEHOLD' && (
                    <div className="sm:col-span-2 pt-1 border-t border-gray-200/80 dark:border-[rgba(240,234,224,0.12)]">
                      <span className="text-gray-500 dark:text-[#ede6d8]/60">Tên Hộ kinh doanh:</span> <strong>{formData.householdName}</strong>
                      {formData.householdTaxCode && <span className="ml-3 text-gray-500 dark:text-[#ede6d8]/60">MST/ĐKKD: <strong>{formData.householdTaxCode}</strong></span>}
                    </div>
                  )}

                  {formData.merchantType === 'ENTERPRISE' && (
                    <div className="sm:col-span-2 pt-1 border-t border-gray-200/80 dark:border-[rgba(240,234,224,0.12)]">
                      <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Tên Doanh nghiệp:</span> <strong>{formData.companyName}</strong></div>
                      <div><span className="text-gray-500 dark:text-[#ede6d8]/60">MST Doanh nghiệp:</span> <strong>{formData.companyTaxCode}</strong></div>
                      <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Vai trò người ký:</span> <strong>{formData.isLegalRepresentative ? 'Người đại diện theo pháp luật' : 'Người được ủy quyền'}</strong></div>
                    </div>
                  )}
                </div>

                {/* Thumbnails giấy tờ đã tải lên */}
                <div className="pt-2 border-t border-gray-200/80 dark:border-[rgba(240,234,224,0.12)]">
                  <p className="text-xs font-bold text-gray-700 dark:text-[#ede6d8]/85 mb-2">Giấy tờ & Hình ảnh đã tải lên:</p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {formData.citizenIdFront && (
                      <div className="border border-gray-200 dark:border-[rgba(240,234,224,0.14)] rounded-xl p-1.5 bg-white dark:bg-[#1a1714] text-center">
                        <img src={formData.citizenIdFront} alt="CCCD trước" className="w-full h-16 object-cover rounded-lg mb-1" />
                        <span className="text-[10px] text-gray-600 dark:text-[#ede6d8]/75 font-medium block truncate">CCCD mặt trước</span>
                      </div>
                    )}
                    {formData.citizenIdBack && (
                      <div className="border border-gray-200 dark:border-[rgba(240,234,224,0.14)] rounded-xl p-1.5 bg-white dark:bg-[#1a1714] text-center">
                        <img src={formData.citizenIdBack} alt="CCCD sau" className="w-full h-16 object-cover rounded-lg mb-1" />
                        <span className="text-[10px] text-gray-600 dark:text-[#ede6d8]/75 font-medium block truncate">CCCD mặt sau</span>
                      </div>
                    )}
                    {formData.merchantType === 'HOUSEHOLD' && formData.householdBusinessLicense && (
                      <div className="border border-amber-300 dark:border-amber-700/60 rounded-xl p-1.5 bg-amber-50/50 dark:bg-amber-950/35 text-center">
                        <img src={formData.householdBusinessLicense} alt="ĐKKD Hộ KD" className="w-full h-16 object-cover rounded-lg mb-1" />
                        <span className="text-[10px] text-amber-900 dark:text-amber-200 font-bold block truncate">ĐKKD Hộ cá thể</span>
                      </div>
                    )}
                    {formData.merchantType === 'ENTERPRISE' && formData.companyBusinessLicense && (
                      <div className="border border-blue-300 dark:border-blue-700/60 rounded-xl p-1.5 bg-blue-50/50 dark:bg-blue-950/35 text-center">
                        <img src={formData.companyBusinessLicense} alt="ĐKKD Công ty" className="w-full h-16 object-cover rounded-lg mb-1" />
                        <span className="text-[10px] text-blue-900 dark:text-blue-200 font-bold block truncate">ĐKKD Công ty</span>
                      </div>
                    )}
                    {formData.merchantType === 'ENTERPRISE' && formData.powerOfAttorney && (
                      <div className="border border-purple-300 dark:border-purple-700/60 rounded-xl p-1.5 bg-purple-50/50 dark:bg-purple-950/35 text-center">
                        <img src={formData.powerOfAttorney} alt="Giấy ủy quyền" className="w-full h-16 object-cover rounded-lg mb-1" />
                        <span className="text-[10px] text-purple-900 dark:text-purple-200 font-bold block truncate">Giấy ủy quyền</span>
                      </div>
                    )}
                    {formData.image && (
                      <div className="border border-gray-200 dark:border-[rgba(240,234,224,0.14)] rounded-xl p-1.5 bg-white dark:bg-[#1a1714] text-center">
                        <img src={formData.image} alt="Avatar quán" className="w-full h-16 object-cover rounded-lg mb-1" />
                        <span className="text-[10px] text-gray-600 dark:text-[#ede6d8]/75 font-medium block truncate">Avatar quán</span>
                      </div>
                    )}
                    {formData.coverImage && (
                      <div className="border border-gray-200 dark:border-[rgba(240,234,224,0.14)] rounded-xl p-1.5 bg-white dark:bg-[#1a1714] text-center">
                        <img src={formData.coverImage} alt="Cover quán" className="w-full h-16 object-cover rounded-lg mb-1" />
                        <span className="text-[10px] text-gray-600 dark:text-[#ede6d8]/75 font-medium block truncate">Ảnh bìa quán</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Tóm tắt Bước 3 */}
              <div className="p-4 rounded-xl bg-gray-50 dark:bg-[#24201b] border border-gray-100 dark:border-[rgba(240,234,224,0.1)] space-y-2 text-sm">
                <h3 className="font-bold text-gray-900 dark:text-[#ede6d8] border-b border-gray-200 dark:border-[rgba(240,234,224,0.12)] pb-1.5">Tài khoản ngân hàng & Chính sách mở bán</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Ngân hàng:</span> <strong>{formData.bankName}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Số tài khoản:</span> <strong>{formData.bankAccountNumber}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Chủ tài khoản:</span> <strong>{formData.bankAccountHolder}</strong></div>
                  <div><span className="text-gray-500 dark:text-[#ede6d8]/60">Phí đăng ký gian hàng:</span> <strong className="text-emerald-600 dark:text-emerald-400">Miễn phí (0 đ)</strong></div>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-blue-50 dark:bg-blue-950/45 border border-blue-200 dark:border-blue-800/60 text-xs text-blue-800 dark:text-blue-200 flex items-start gap-2.5">
                <ShieldCheck className="w-5 h-5 flex-shrink-0 text-blue-600 dark:text-blue-400" />
                <span>
                  Bằng cách bấm nút "Gửi hồ sơ đăng ký", bạn cam kết thông tin cung cấp là hoàn toàn chính xác. Quản trị viên FoodFast sẽ duyệt hồ sơ của bạn trong vòng 24 giờ làm việc.
                </span>
              </div>
            </div>
          )}

          {/* Action Buttons (Footer) */}
          <div className="mt-8 pt-4 border-t border-gray-100 dark:border-[rgba(240,234,224,0.1)] flex items-center justify-between">
            {currentStep > 1 ? (
              <button
                type="button"
                onClick={handleBack}
                disabled={submitting}
                className="px-5 py-2.5 rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] text-gray-700 dark:text-[#ede6d8] hover:bg-gray-50 dark:hover:bg-[#2b2520] text-sm font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" /> Quay lại
              </button>
            ) : <div />}

            {currentStep < 5 ? (
              <button
                type="button"
                onClick={handleNext}
                className="px-6 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold shadow-md shadow-orange-600/20 flex items-center gap-1.5 transition-all cursor-pointer"
              >
                Tiếp tục <ChevronRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={submitting}
                className="px-8 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-md shadow-emerald-600/20 flex items-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'Đang gửi hồ sơ...' : 'Gửi hồ sơ đăng ký'}
                <CheckCircle2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
