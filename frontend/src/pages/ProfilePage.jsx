import React, { useState, useEffect, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  User,
  Mail,
  Phone,
  Calendar,
  MapPin,
  Key,
  Lock,
  Eye,
  EyeOff,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Save,
  Camera,
  Upload,
  Trash2,
  Link as LinkIcon,
  Loader2,
  ArrowLeft,
  ChevronRight,
  LogOut,
  Package,
  Ticket,
  Compass,
  Check,
  Plus,
  Home,
  Building2,
  Edit2,
  X
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLocationCity } from '../context/LocationContext';
import { useUserLocation } from '../hooks/useUserLocation';
import { authApi, storeApi } from '../api/client';
import PhoneVerificationBox from '../components/PhoneVerificationBox';
import UserAvatar from '../components/UserAvatar';
import AddressPickerModal from '../components/AddressPickerModal';
import { normalizeVNPhone } from '../utils/firebase';
import { compressAvatarFile, isValidAvatarSource } from '../utils/imageHelpers';

export default function ProfilePage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isAuthenticated, updateUserProfile, loginWithToken, logout } = useAuth();
  const { selectedCity, setDeliveryLocation } = useLocationCity();
  const { location: userCoord, setManualLocation } = useUserLocation();

  const tabFromQuery = searchParams.get('tab') || 'profile';
  const [activeTab, setActiveTab] = useState(tabFromQuery); // 'profile' | 'password' | 'address'
  const isGoogleWithoutPassword = user?.authProvider === 'GOOGLE' && user?.hasPassword === false;

  useEffect(() => {
    const qTab = searchParams.get('tab');
    if (qTab && ['profile', 'password', 'address'].includes(qTab) && qTab !== activeTab) {
      setActiveTab(qTab);
    }
  }, [searchParams]);

  // Form Thông tin cá nhân
  const [profileForm, setProfileForm] = useState({
    name: '',
    birthYear: '',
    phone: '',
    address: '',
    email: '',
    gender: 'other', // 'male' | 'female' | 'other'
    avatar: ''
  });

  // Form Đổi mật khẩu
  const [passwordForm, setPasswordForm] = useState({
    oldPassword: '',
    newPassword: '',
    confirmPassword: ''
  });

  const [showOldPass, setShowOldPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [showConfirmPass, setShowConfirmPass] = useState(false);

  const [loadingProfile, setLoadingProfile] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingAvatar, setSavingAvatar] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', msg: '' });
  const [linkedStoreInfo, setLinkedStoreInfo] = useState(null);
  const [showAvatarUrlInput, setShowAvatarUrlInput] = useState(false);
  const [avatarUrlInput, setAvatarUrlInput] = useState('');
  const avatarInputRef = useRef(null);

  // Quản lý Danh sách Địa chỉ nhận hàng (Addresses Book)
  const [addresses, setAddresses] = useState([]);
  const [loadingAddresses, setLoadingAddresses] = useState(false);
  const [showAddressModal, setShowAddressModal] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState(null);
  const [isAddressMapOpen, setIsAddressMapOpen] = useState(false);
  const [submittingAddress, setSubmittingAddress] = useState(false);
  const [addressActionId, setAddressActionId] = useState(null);

  const [addressForm, setAddressForm] = useState({
    label: 'Nhà riêng',
    receiverName: '',
    receiverPhone: '',
    fullAddress: '',
    latitude: null,
    longitude: null,
    isDefault: false
  });

  // Tự động chuyển hướng nếu chưa đăng nhập
  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/login?redirect=/profile');
    }
  }, [isAuthenticated, navigate]);

  // Cập nhật URL query khi đổi tab
  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    setSearchParams({ tab: tabId });
    setFeedback({ type: '', msg: '' });
  };

  // Nạp dữ liệu hồ sơ mới nhất từ API backend
  useEffect(() => {
    if (isAuthenticated) {
      setProfileForm({
        name: user?.name || '',
        birthYear: user?.birthYear || '',
        phone: user?.phone || '',
        address: user?.address || userCoord?.address || '',
        email: user?.email || '',
        gender: user?.gender || 'other',
        avatar: user?.avatar || ''
      });

      const fetchProfile = async () => {
        setLoadingProfile(true);
        try {
          const res = await authApi.getProfile();
          let storePhone = '';
          let storeName = '';

          // Lấy thêm thông tin quán đối tác nếu có để tìm SĐT đã liên kết
          try {
            const storeRes = await storeApi.getMyStore();
            if (storeRes.data?.success && storeRes.data?.data) {
              const st = storeRes.data.data;
              storePhone = st.phone || st.repPhone || '';
              storeName = st.name || '';
              if (storePhone) {
                setLinkedStoreInfo({ name: storeName, phone: storePhone });
              }
            }
          } catch { }

          if (res.data?.success && res.data?.data) {
            const d = res.data.data;
            const finalPhone = d.phone || storePhone || '';
            setProfileForm((prev) => ({
              ...prev,
              name: d.name || prev.name,
              birthYear: d.birthYear || prev.birthYear,
              phone: finalPhone || prev.phone,
              address: d.address || prev.address,
              email: d.email || prev.email,
              gender: d.gender || prev.gender,
              avatar: d.avatar !== undefined ? d.avatar : prev.avatar
            }));
            updateUserProfile({ ...d, phone: finalPhone });
          }
        } catch (err) {
          console.warn('Lấy thông tin profile từ server:', err.message);
        } finally {
          setLoadingProfile(false);
        }
      };

      fetchProfile();
    }
  }, [user?.id, isAuthenticated]);

  const showMsg = (type, msg) => {
    setFeedback({ type, msg });
    setTimeout(() => {
      setFeedback({ type: '', msg: '' });
    }, 4000);
  };

  // Nạp danh sách sổ địa chỉ nhận hàng
  const fetchAddresses = async () => {
    setLoadingAddresses(true);
    try {
      const res = await authApi.getAddresses();
      if (res.data?.success && Array.isArray(res.data.data)) {
        setAddresses(res.data.data);
        const def = res.data.data.find((a) => a.isDefault);
        if (def) {
          setProfileForm((prev) => ({ ...prev, address: def.fullAddress }));
        }
      }
    } catch (err) {
      console.warn('Lỗi tải danh sách địa chỉ:', err.message);
    } finally {
      setLoadingAddresses(false);
    }
  };

  // Tải sổ địa chỉ khi chuyển sang tab address hoặc khi user login
  useEffect(() => {
    if (isAuthenticated && (activeTab === 'address' || addresses.length === 0)) {
      fetchAddresses();
    }
  }, [isAuthenticated, activeTab]);

  const handleOpenAddAddress = () => {
    setEditingAddressId(null);
    setAddressForm({
      label: 'Nhà riêng',
      receiverName: profileForm.name || user?.name || '',
      receiverPhone: profileForm.phone || user?.phone || '',
      fullAddress: '',
      latitude: userCoord?.lat || null,
      longitude: userCoord?.lng || null,
      isDefault: addresses.length === 0
    });
    setShowAddressModal(true);
  };

  const handleOpenEditAddress = (addr) => {
    setEditingAddressId(addr._id);
    setAddressForm({
      label: addr.label || 'Nhà riêng',
      receiverName: addr.receiverName || profileForm.name || '',
      receiverPhone: addr.receiverPhone || profileForm.phone || '',
      fullAddress: addr.fullAddress || '',
      latitude: addr.latitude || null,
      longitude: addr.longitude || null,
      isDefault: !!addr.isDefault
    });
    setShowAddressModal(true);
  };

  const handleSubmitAddress = async (e) => {
    e.preventDefault();
    if (!addressForm.receiverName.trim()) {
      showMsg('error', 'Vui lòng nhập họ tên người nhận hàng.');
      return;
    }
    if (!addressForm.receiverPhone.trim()) {
      showMsg('error', 'Vui lòng nhập số điện thoại người nhận hàng.');
      return;
    }
    if (!addressForm.fullAddress.trim()) {
      showMsg('error', 'Vui lòng nhập chi tiết địa chỉ nhận hàng.');
      return;
    }

    setSubmittingAddress(true);
    try {
      if (editingAddressId) {
        const res = await authApi.updateAddress(editingAddressId, addressForm);
        if (res.data?.success) {
          const updatedList = res.data.data || [];
          setAddresses(updatedList);
          const def = updatedList.find((a) => a.isDefault);
          if (def) {
            setProfileForm((prev) => ({ ...prev, address: def.fullAddress }));
            updateUserProfile({ ...user, address: def.fullAddress, addresses: updatedList });
            if (setDeliveryLocation) {
              setDeliveryLocation({
                lat: def.latitude || 10.7769,
                lng: def.longitude || 106.7009,
                address: def.fullAddress,
                shortAddress: def.label || 'Địa chỉ',
                isDefault: true,
                hasUserAddress: true
              });
            }
            window.dispatchEvent(new CustomEvent('foodfast:default_address_changed', { detail: def }));
          }
          setShowAddressModal(false);
          showMsg('success', 'Cập nhật địa chỉ nhận hàng thành công!');
        } else {
          showMsg('error', res.data?.message || 'Không thể cập nhật địa chỉ.');
        }
      } else {
        const res = await authApi.addAddress(addressForm);
        if (res.data?.success) {
          const updatedList = res.data.data || [];
          setAddresses(updatedList);
          const def = updatedList.find((a) => a.isDefault);
          if (def) {
            setProfileForm((prev) => ({ ...prev, address: def.fullAddress }));
            updateUserProfile({ ...user, address: def.fullAddress, addresses: updatedList });
            if (setDeliveryLocation) {
              setDeliveryLocation({
                lat: def.latitude || 10.7769,
                lng: def.longitude || 106.7009,
                address: def.fullAddress,
                shortAddress: def.label || 'Địa chỉ',
                isDefault: true,
                hasUserAddress: true
              });
            }
            window.dispatchEvent(new CustomEvent('foodfast:default_address_changed', { detail: def }));
          }
          setShowAddressModal(false);
          showMsg('success', 'Thêm địa chỉ nhận hàng mới thành công!');
        } else {
          showMsg('error', res.data?.message || 'Không thể thêm địa chỉ mới.');
        }
      }
    } catch (err) {
      showMsg('error', err.response?.data?.message || err.message || 'Lỗi thao tác địa chỉ.');
    } finally {
      setSubmittingAddress(false);
    }
  };

  const handleSetDefaultAddress = async (addr) => {
    setAddressActionId(addr._id);
    try {
      const res = await authApi.setDefaultAddress(addr._id);
      if (res.data?.success) {
        const updatedList = res.data.data || [];
        setAddresses(updatedList);
        setProfileForm((prev) => ({ ...prev, address: addr.fullAddress }));
        updateUserProfile({ ...user, address: addr.fullAddress, addresses: updatedList });
        if (setDeliveryLocation) {
          setDeliveryLocation({
            lat: addr.latitude || 10.7769,
            lng: addr.longitude || 106.7009,
            address: addr.fullAddress,
            shortAddress: addr.label || 'Địa chỉ mặc định',
            isDefault: true,
            addressId: addr._id,
            hasUserAddress: true
          });
        }
        if (setManualLocation) {
          setManualLocation({
            lat: addr.latitude || 10.7769,
            lng: addr.longitude || 106.7009,
            address: addr.fullAddress,
            shortAddress: addr.label || 'Địa chỉ mặc định',
            isDefault: true,
            addressId: addr._id,
            hasUserAddress: true
          });
        }
        // Phát sự kiện toàn cục để trang chủ nhận diện và cập nhật địa chỉ thứ 2 ngay lập tức
        window.dispatchEvent(
          new CustomEvent('foodfast:default_address_changed', {
            detail: {
              ...addr,
              isDefault: true
            }
          })
        );
        showMsg('success', `Đã chọn "${addr.label}" làm địa chỉ nhận hàng mặc định!`);
      } else {
        showMsg('error', res.data?.message || 'Không thể đặt làm mặc định.');
      }
    } catch (err) {
      showMsg('error', err.response?.data?.message || err.message || 'Lỗi đặt địa chỉ mặc định.');
    } finally {
      setAddressActionId(null);
    }
  };

  const handleDeleteAddress = async (addr) => {
    if (!window.confirm(`Bạn có chắc chắn muốn xóa địa chỉ "${addr.label}: ${addr.fullAddress}"?`)) {
      return;
    }
    setAddressActionId(addr._id);
    try {
      const res = await authApi.deleteAddress(addr._id);
      if (res.data?.success) {
        const updatedList = res.data.data || [];
        setAddresses(updatedList);
        const def = updatedList.find((a) => a.isDefault);
        if (def) {
          setProfileForm((prev) => ({ ...prev, address: def.fullAddress }));
          updateUserProfile({ ...user, address: def.fullAddress, addresses: updatedList });
          if (setDeliveryLocation) {
            setDeliveryLocation({
              lat: def.latitude || 10.7769,
              lng: def.longitude || 106.7009,
              address: def.fullAddress,
              shortAddress: def.label || 'Địa chỉ mặc định',
              isDefault: true,
              addressId: def._id,
              hasUserAddress: true
            });
          }
          window.dispatchEvent(
            new CustomEvent('foodfast:default_address_changed', {
              detail: def
            })
          );
        } else if (updatedList.length === 0) {
          setProfileForm((prev) => ({ ...prev, address: '' }));
          updateUserProfile({ ...user, address: '', addresses: [] });
          if (setDeliveryLocation) {
            setDeliveryLocation({
              lat: selectedCity?.lat || 10.7769,
              lng: selectedCity?.lng || 106.7009,
              address: '',
              shortAddress: '',
              isDefault: false,
              addressId: null,
              hasUserAddress: false
            });
          }
        }
        showMsg('success', 'Đã xóa địa chỉ thành công!');
      } else {
        showMsg('error', res.data?.message || 'Không thể xóa địa chỉ.');
      }
    } catch (err) {
      showMsg('error', err.response?.data?.message || err.message || 'Lỗi khi xóa địa chỉ.');
    } finally {
      setAddressActionId(null);
    }
  };

  // Lưu ảnh đại diện ngay lên Backend & đồng bộ Navbar/AuthContext
  const persistAvatar = async (nextAvatar, successMsg) => {
    const previousAvatar = profileForm.avatar;
    setProfileForm((prev) => ({ ...prev, avatar: nextAvatar }));
    setSavingAvatar(true);
    setFeedback({ type: '', msg: '' });

    try {
      const res = await authApi.updateProfile({ avatar: nextAvatar });
      if (res.data?.success) {
        const updatedUser = res.data?.data || { avatar: nextAvatar };
        setProfileForm((prev) => ({
          ...prev,
          avatar: updatedUser.avatar !== undefined ? updatedUser.avatar : nextAvatar
        }));
        updateUserProfile(updatedUser);
        setShowAvatarUrlInput(false);
        setAvatarUrlInput('');
        showMsg('success', successMsg);
      } else {
        setProfileForm((prev) => ({ ...prev, avatar: previousAvatar }));
        showMsg('error', res.data?.message || 'Không thể cập nhật ảnh đại diện.');
      }
    } catch (err) {
      setProfileForm((prev) => ({ ...prev, avatar: previousAvatar }));
      showMsg('error', err.response?.data?.message || err.message || 'Lỗi tải ảnh đại diện.');
    } finally {
      setSavingAvatar(false);
    }
  };

  const handleAvatarFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const compressedDataUrl = await compressAvatarFile(file, { maxSize: 400, quality: 0.85 });
      await persistAvatar(compressedDataUrl, 'Đã cập nhật ảnh đại diện thành công!');
    } catch (err) {
      showMsg('error', err.message || 'Không thể xử lý tệp ảnh đã chọn.');
    }
  };

  const handleApplyAvatarUrl = async () => {
    const trimmed = avatarUrlInput.trim();
    if (!trimmed) {
      showMsg('error', 'Vui lòng dán đường dẫn ảnh hợp lệ.');
      return;
    }
    if (!/^https?:\/\/\S+$/i.test(trimmed) && !isValidAvatarSource(trimmed)) {
      showMsg('error', 'Đường dẫn ảnh phải bắt đầu bằng http:// hoặc https://.');
      return;
    }
    await persistAvatar(trimmed, 'Đã cập nhật ảnh đại diện từ đường dẫn!');
  };

  const handleRemoveAvatar = async () => {
    await persistAvatar('', 'Đã gỡ ảnh đại diện về mặc định.');
  };

  // Lưu thông tin cá nhân
  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setSavingProfile(true);
    setFeedback({ type: '', msg: '' });

    if (!profileForm.name.trim()) {
      showMsg('error', 'Họ và tên không được để trống.');
      setSavingProfile(false);
      return;
    }

    try {
      const payload = {
        name: profileForm.name.trim(),
        phone: profileForm.phone.trim(),
        birthYear: profileForm.birthYear ? Number(profileForm.birthYear) : null,
        address: profileForm.address.trim(),
        gender: profileForm.gender,
        avatar: profileForm.avatar
      };

      const res = await authApi.updateProfile(payload);
      if (res.data?.success) {
        showMsg('success', res.data?.message || 'Cập nhật thông tin cá nhân thành công!');
        updateUserProfile(res.data?.data || payload);
      } else {
        showMsg('error', res.data?.message || 'Không thể cập nhật thông tin.');
      }
    } catch (err) {
      showMsg('error', err.response?.data?.message || err.message || 'Lỗi lưu thông tin cá nhân');
    } finally {
      setSavingProfile(false);
    }
  };

  // Đổi mật khẩu
  const handleChangePassword = async (e) => {
    e.preventDefault();
    setSavingPassword(true);
    setFeedback({ type: '', msg: '' });

    if (!passwordForm.oldPassword) {
      showMsg('error', 'Vui lòng nhập mật khẩu hiện tại.');
      setSavingPassword(false);
      return;
    }

    if (passwordForm.newPassword.length < 6) {
      showMsg('error', 'Mật khẩu mới phải có tối thiểu 6 ký tự.');
      setSavingPassword(false);
      return;
    }

    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      showMsg('error', 'Xác nhận mật khẩu mới không trùng khớp.');
      setSavingPassword(false);
      return;
    }

    try {
      const res = await authApi.changePassword({
        oldPassword: passwordForm.oldPassword,
        newPassword: passwordForm.newPassword
      });

      if (res.data?.success) {
        if (res.data?.token && res.data?.user) {
          loginWithToken(res.data.token, res.data.user);
        } else {
          updateUserProfile({ hasPassword: true });
        }
        showMsg('success', res.data?.message || 'Đổi mật khẩu thành công! Hãy ghi nhớ mật khẩu mới.');
        setPasswordForm({ oldPassword: '', newPassword: '', confirmPassword: '' });
      } else {
        showMsg('error', res.data?.message || 'Không thể đổi mật khẩu.');
      }
    } catch (err) {
      showMsg('error', err.response?.data?.message || err.message || 'Lỗi đổi mật khẩu');
    } finally {
      setSavingPassword(false);
    }
  };

  // Đánh giá độ mạnh mật khẩu mới
  const getPasswordStrength = (pwd) => {
    if (!pwd) return null;
    if (pwd.length < 6) return { label: 'Quá ngắn', color: 'bg-red-500', width: 'w-1/4' };
    const hasNum = /\d/.test(pwd);
    const hasSpecial = /[!@#$%^&*(),.?":{}|<>]/.test(pwd);
    if (pwd.length >= 8 && hasNum && hasSpecial) {
      return { label: 'Mạnh', color: 'bg-emerald-500', width: 'w-full' };
    }
    if (pwd.length >= 6 && (hasNum || hasSpecial)) {
      return { label: 'Trung bình', color: 'bg-amber-500', width: 'w-2/3' };
    }
    return { label: 'Yếu', color: 'bg-orange-500', width: 'w-1/3' };
  };

  const pwdStrength = getPasswordStrength(passwordForm.newPassword);

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 sm:py-8 space-y-6 profile-sketchbook-theme">
      {/* Breadcrumb điều hướng */}
      <div className="flex items-center gap-2 text-xs text-[#2b2721]/60 font-medium">
        <Link to="/" className="hover:text-[#9a6a3e] transition-colors">
          Trang chủ
        </Link>
        <ChevronRight className="w-3.5 h-3.5" />
        <span className="text-[#2b2721] font-bold">Tài khoản của tôi</span>
        <ChevronRight className="w-3.5 h-3.5" />
        <span className="text-[#9a6a3e] font-bold">
          {activeTab === 'profile'
            ? 'Hồ sơ cá nhân'
            : activeTab === 'password'
              ? 'Đổi mật khẩu'
              : 'Địa chỉ nhận hàng'}
        </span>
      </div>

      {/* Thông báo Feedback (Thành công / Lỗi) */}
      {feedback.msg && (
        <div
          className={`p-4 rounded-2xl flex items-center justify-between gap-3 text-sm font-semibold shadow-sm animate-fadeIn ${feedback.type === 'success'
              ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
              : 'bg-red-50 border border-red-200 text-red-800'
            }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
            )}
            <span>{feedback.msg}</span>
          </div>
          <button
            onClick={() => setFeedback({ type: '', msg: '' })}
            className="text-gray-400 hover:text-gray-700 text-xs cursor-pointer"
          >
            Đóng
          </button>
        </div>
      )}

      {/* Thanh Tabs Chuyển Nhanh Trên Mobile (Mobile Segmented Tab Bar) */}
      <div className="lg:hidden flex items-center overflow-x-auto no-scrollbar gap-2 p-1.5 bg-[#f2ece1] dark:bg-[#201c18] rounded-2xl border border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] mb-4 select-none touch-pan-x">
        <button
          type="button"
          onClick={() => handleTabChange('profile')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-all flex items-center gap-1.5 cursor-pointer ${
            activeTab === 'profile'
              ? 'bg-[#9a6a3e] text-white shadow-xs font-extrabold'
              : 'text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-white/50 dark:hover:bg-black/30'
          }`}
        >
          <User className="w-3.5 h-3.5" />
          <span>Hồ sơ</span>
        </button>

        <button
          type="button"
          onClick={() => handleTabChange('password')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-all flex items-center gap-1.5 cursor-pointer ${
            activeTab === 'password'
              ? 'bg-[#9a6a3e] text-white shadow-xs font-extrabold'
              : 'text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-white/50 dark:hover:bg-black/30'
          }`}
        >
          <Lock className="w-3.5 h-3.5" />
          <span>Đổi mật khẩu</span>
        </button>

        <button
          type="button"
          onClick={() => handleTabChange('address')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-all flex items-center gap-1.5 cursor-pointer ${
            activeTab === 'address'
              ? 'bg-[#9a6a3e] text-white shadow-xs font-extrabold'
              : 'text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-white/50 dark:hover:bg-black/30'
          }`}
        >
          <MapPin className="w-3.5 h-3.5" />
          <span>Địa chỉ nhận hàng</span>
        </button>

        <Link
          to="/orders"
          className="px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-all flex items-center gap-1.5 text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-white/50 dark:hover:bg-black/30"
        >
          <Package className="w-3.5 h-3.5 text-[#8c5d33] dark:text-[#d49859]" />
          <span>Đơn mua</span>
        </Link>

        <Link
          to="/orders?tab=vouchers"
          className="px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-all flex items-center gap-1.5 text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-white/50 dark:hover:bg-black/30"
        >
          <Ticket className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
          <span>Voucher</span>
        </Link>
      </div>

      {/* Khung bố cục chính: Sidebar Trái & Nội dung Phải */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* =================================================================== */}
        {/* CỘT TRÁI: SIDEBAR THÔNG TIN TÀI KHOẢN & ĐIỀU HƯỚNG */}
        {/* =================================================================== */}
        <div className="lg:col-span-4 space-y-4">
          {/* Card Thẻ User Profile */}
          <div className="sketch-panel rounded-3xl p-6 space-y-5">
            <div className="flex items-center gap-4">
              <div className="relative group">
                <UserAvatar
                  src={profileForm.avatar}
                  name={profileForm.name}
                  fallbackChar="U"
                  className="w-16 h-16 rounded-2xl text-2xl shadow-md shadow-[#9a6a3e]/20"
                />
                <button
                  type="button"
                  disabled={savingAvatar}
                  onClick={() => avatarInputRef.current?.click()}
                  title="Đổi ảnh đại diện"
                  className="absolute -bottom-1.5 -right-1.5 w-7 h-7 rounded-xl bg-[#9a6a3e] hover:bg-[#845831] text-white flex items-center justify-center border-2 border-white dark:border-[#221e1a] shadow-sm transition-all cursor-pointer disabled:opacity-60"
                >
                  {savingAvatar ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Camera className="w-3.5 h-3.5" />
                  )}
                </button>
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleAvatarFileChange}
                  className="hidden"
                />
              </div>

              <div className="min-w-0 flex-1">
                <h3 className="sketch-title text-xl font-bold text-[#2b2721] dark:text-[#ede6d8] truncate">
                  {profileForm.name || 'Người dùng FoodFast'}
                </h3>
                <p className="text-xs text-[#2b2721]/60 dark:text-[#ede6d8]/60 truncate">{profileForm.email || 'user@foodfast.vn'}</p>
                <div className="flex items-center gap-1.5 mt-1">
                  <span
                    className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#f2ece1] dark:bg-[#28231d] text-[#845831] dark:text-[#f5c542] border border-[rgba(154,106,62,0.25)] dark:border-[rgba(245,197,66,0.3)] transition-colors"
                  >
                    {user?.role === 'ADMIN' ? 'Quản trị viên Hệ thống' : 'Thành viên FoodFast'}
                  </span>
                </div>
              </div>
            </div>

            {/* Danh sách Menu điều hướng */}
            <div className="border-t border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] pt-3 space-y-1">
              <button
                onClick={() => handleTabChange('profile')}
                className={`w-full flex items-center justify-between p-3 rounded-2xl text-xs font-bold transition-all cursor-pointer ${activeTab === 'profile'
                    ? 'bg-[#f2ece1] dark:bg-[#28231d] text-[#845831] dark:text-[#f5c542] border border-[rgba(154,106,62,0.3)] dark:border-[rgba(245,197,66,0.3)] shadow-2xs'
                    : 'text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-[#ece7dc]/60 dark:hover:bg-[#25201a]/60 hover:text-[#2b2721] dark:hover:text-[#ede6d8]'
                  }`}
              >
                <div className="flex items-center gap-3">
                  <User className="w-4 h-4 text-[#9a6a3e] dark:text-[#f5c542]" />
                  <span>Hồ sơ của tôi</span>
                </div>
                <ChevronRight className="w-4 h-4 text-[#2b2721]/40 dark:text-[#ede6d8]/40" />
              </button>

              <button
                onClick={() => handleTabChange('password')}
                className={`w-full flex items-center justify-between p-3 rounded-2xl text-xs font-bold transition-all cursor-pointer ${activeTab === 'password'
                    ? 'bg-[#f2ece1] dark:bg-[#28231d] text-[#845831] dark:text-[#f5c542] border border-[rgba(154,106,62,0.3)] dark:border-[rgba(245,197,66,0.3)] shadow-2xs'
                    : 'text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-[#ece7dc]/60 dark:hover:bg-[#25201a]/60 hover:text-[#2b2721] dark:hover:text-[#ede6d8]'
                  }`}
              >
                <div className="flex items-center gap-3">
                  <Lock className="w-4 h-4 text-[#9a6a3e] dark:text-[#f5c542]" />
                  <span>Đổi mật khẩu & Bảo mật</span>
                </div>
                <ChevronRight className="w-4 h-4 text-[#2b2721]/40 dark:text-[#ede6d8]/40" />
              </button>

              <button
                onClick={() => handleTabChange('address')}
                className={`w-full flex items-center justify-between p-3 rounded-2xl text-xs font-bold transition-all cursor-pointer ${activeTab === 'address'
                    ? 'bg-[#f2ece1] dark:bg-[#28231d] text-[#845831] dark:text-[#f5c542] border border-[rgba(154,106,62,0.3)] dark:border-[rgba(245,197,66,0.3)] shadow-2xs'
                    : 'text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-[#ece7dc]/60 dark:hover:bg-[#25201a]/60 hover:text-[#2b2721] dark:hover:text-[#ede6d8]'
                  }`}
              >
                <div className="flex items-center gap-3">
                  <MapPin className="w-4 h-4 text-[#9a6a3e] dark:text-[#f5c542]" />
                  <span>Địa chỉ nhận hàng</span>
                </div>
                <ChevronRight className="w-4 h-4 text-[#2b2721]/40 dark:text-[#ede6d8]/40" />
              </button>

              <Link
                to="/orders"
                className="w-full flex items-center justify-between p-3 rounded-2xl text-xs font-bold text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-[#ece7dc]/60 dark:hover:bg-[#25201a]/60 hover:text-[#2b2721] dark:hover:text-[#ede6d8] transition-all"
              >
                <div className="flex items-center gap-3">
                  <Package className="w-4 h-4 text-[#8c5d33] dark:text-[#d49859]" />
                  <span>Đơn mua của tôi</span>
                </div>
                <ChevronRight className="w-4 h-4 text-[#2b2721]/40 dark:text-[#ede6d8]/40" />
              </Link>

              <Link
                to="/orders?tab=vouchers"
                className="w-full flex items-center justify-between p-3 rounded-2xl text-xs font-bold text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:bg-[#ece7dc]/60 dark:hover:bg-[#25201a]/60 hover:text-[#2b2721] dark:hover:text-[#ede6d8] transition-all"
              >
                <div className="flex items-center gap-3">
                  <Ticket className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  <span>Kho Voucher & Khuyến mãi</span>
                </div>
                <ChevronRight className="w-4 h-4 text-[#2b2721]/40 dark:text-[#ede6d8]/40" />
              </Link>
            </div>

            {/* Nút Đăng xuất an toàn */}
            <div className="border-t border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] pt-3">
              <button
                onClick={logout}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs font-bold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-700 dark:hover:text-red-300 border border-red-200/60 dark:border-red-900/50 transition-all cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Đăng xuất tài khoản</span>
              </button>
            </div>
          </div>
        </div>

        {/* =================================================================== */}
        {/* CỘT PHẢI: NỘI DUNG TỪNG TAB (HỒ SƠ / MẬT KHẨU / ĐỊA CHỈ) */}
        {/* =================================================================== */}
        <div className="lg:col-span-8">
          {/* TAB 1: HỒ SƠ CỦA TÔI */}
          {activeTab === 'profile' && (
            <div className="sketch-panel rounded-3xl p-6 sm:p-8 space-y-6">
              <div className="border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] pb-4">
                <h2 className="sketch-title text-2xl sm:text-3xl font-bold text-[#2b2721] dark:text-[#ede6d8]">Hồ Sơ Của Tôi</h2>
                <p className="text-xs sm:text-sm text-[#2b2721]/65 dark:text-[#ede6d8]/65 mt-0.5">
                  Quản lý thông tin hồ sơ để bảo mật tài khoản và nhận đồ ăn nhanh chóng.
                </p>
              </div>

              <form onSubmit={handleSaveProfile} className="space-y-5">
                {/* Ảnh đại diện */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 sm:gap-4 items-start pb-2 border-b border-[rgba(43,39,33,0.08)] dark:border-[rgba(240,234,224,0.08)]">
                  <label className="text-xs sm:text-sm font-bold text-[#2b2721]/80 dark:text-[#ede6d8]/80 sm:text-right pt-2">
                    Ảnh đại diện:
                  </label>
                  <div className="sm:col-span-3 space-y-3">
                    <div className="flex items-center gap-4 flex-wrap">
                      <UserAvatar
                        src={profileForm.avatar}
                        name={profileForm.name}
                        fallbackChar="U"
                        className="w-16 h-16 rounded-2xl text-2xl border border-[rgba(154,106,62,0.2)] dark:border-[rgba(240,234,224,0.15)] shadow-sm"
                      />
                      <div className="space-y-2 flex-1 min-w-[200px]">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            disabled={savingAvatar}
                            onClick={() => avatarInputRef.current?.click()}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl sketch-btn-secondary font-bold text-xs transition-all cursor-pointer disabled:opacity-60"
                          >
                            {savingAvatar ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Upload className="w-3.5 h-3.5" />
                            )}
                            <span>{savingAvatar ? 'Đang tải lên...' : 'Chọn ảnh từ máy'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={savingAvatar}
                            onClick={() => {
                              setShowAvatarUrlInput((prev) => !prev);
                              setAvatarUrlInput(
                                profileForm.avatar && profileForm.avatar.startsWith('http')
                                  ? profileForm.avatar
                                  : ''
                              );
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#fffdfa] dark:bg-[#25201a] hover:bg-[#f2ece1] dark:hover:bg-[#2e261f] text-[#2b2721] dark:text-[#ede6d8] border border-[rgba(43,39,33,0.15)] dark:border-[rgba(240,234,224,0.15)] font-bold text-xs transition-all cursor-pointer disabled:opacity-60"
                          >
                            <LinkIcon className="w-3.5 h-3.5" />
                            <span>Dán link ảnh</span>
                          </button>

                          {profileForm.avatar && (
                            <button
                              type="button"
                              disabled={savingAvatar}
                              onClick={handleRemoveAvatar}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/50 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/40 font-bold text-xs transition-all cursor-pointer disabled:opacity-60"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Xóa ảnh</span>
                            </button>
                          )}
                        </div>
                        <p className="text-[11px] text-[#2b2721]/50 dark:text-[#ede6d8]/50">
                          Hỗ trợ JPG, PNG, WebP, GIF (tối đa 5MB, tự động nén tối ưu hiển thị).
                        </p>
                      </div>
                    </div>

                    {showAvatarUrlInput && (
                      <div className="flex flex-col sm:flex-row gap-2 animate-fadeIn">
                        <input
                          type="url"
                          value={avatarUrlInput}
                          onChange={(e) => setAvatarUrlInput(e.target.value)}
                          placeholder="https://example.com/avatar.jpg"
                          className="flex-1 min-w-0 px-3.5 py-2 rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1a1714] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8]"
                        />
                        <button
                          type="button"
                          disabled={savingAvatar}
                          onClick={handleApplyAvatarUrl}
                          className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-bold text-xs transition-all cursor-pointer disabled:opacity-60 shrink-0"
                        >
                          Áp dụng
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Email định danh tài khoản */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 sm:gap-4 items-center">
                  <label className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]/85 sm:text-right">
                    Email đăng ký:
                  </label>
                  <div className="sm:col-span-3">
                    <div className="flex items-center gap-2 p-3 rounded-2xl bg-gray-50 dark:bg-[#1a1714] border border-gray-200 dark:border-[rgba(240,234,224,0.14)] text-gray-600 dark:text-[#ede6d8] text-xs sm:text-sm">
                      <Mail className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                      <span className="font-medium truncate">{profileForm.email || 'Chưa cập nhật'}</span>
                      <span className="ml-auto text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800/60">
                        Đã xác thực
                      </span>
                    </div>
                    <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1 pl-1">
                      Email định danh tài khoản chính thức không thể thay đổi.
                    </p>
                  </div>
                </div>

                {/* Họ và tên */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 sm:gap-4 items-center">
                  <label className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]/85 sm:text-right">
                    Họ và tên:
                  </label>
                  <div className="sm:col-span-3">
                    <div className="relative">
                      <User className="w-4 h-4 text-gray-400 dark:text-gray-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={profileForm.name}
                        onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
                        placeholder="Nhập họ và tên đầy đủ"
                        className="w-full pl-10 pr-4 py-2.5 rounded-2xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-gray-500 transition-all font-medium"
                      />
                    </div>
                  </div>
                </div>

                {/* Số điện thoại (Xác thực SMS OTP chống SĐT rác) */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 sm:gap-4 items-start">
                  <label className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]/85 sm:text-right pt-2.5">
                    Số điện thoại:
                  </label>
                  <div className="sm:col-span-3 space-y-2">
                    <PhoneVerificationBox
                      phone={profileForm.phone}
                      onPhoneChange={(val) => setProfileForm({ ...profileForm, phone: val })}
                      isVerified={Boolean(
                        user?.phoneVerified &&
                        normalizeVNPhone(profileForm.phone) &&
                        normalizeVNPhone(profileForm.phone) === normalizeVNPhone(user?.phone)
                      )}
                      purpose="PROFILE"
                      syncWithBackend={true}
                      label="Số điện thoại liên hệ"
                      placeholder={linkedStoreInfo?.phone || 'VD: 0987654321'}
                      compact={true}
                      onVerified={({ phone, token: newToken, user: updatedUser }) => {
                        setProfileForm((prev) => ({ ...prev, phone }));
                        if (newToken && updatedUser) {
                          loginWithToken(newToken, updatedUser);
                        } else if (updatedUser) {
                          updateUserProfile(updatedUser);
                        }
                        showMsg('success', `Đã lưu số điện thoại ${phone} thành công!`);
                      }}
                    />
                    {linkedStoreInfo?.phone && (
                      <div className="flex items-center gap-1.5 mt-1.5 text-[11px] text-gray-500 dark:text-gray-400">
                        <Phone className="w-3.5 h-3.5 text-orange-500 shrink-0" />
                        <span>
                          SĐT liên kết từ quán <strong>{linkedStoreInfo.name}</strong>: <span className="font-mono text-gray-800 dark:text-gray-200 font-bold">{linkedStoreInfo.phone}</span>
                        </span>
                        {profileForm.phone !== linkedStoreInfo.phone && (
                          <button
                            type="button"
                            onClick={() => setProfileForm((p) => ({ ...p, phone: linkedStoreInfo.phone }))}
                            className="text-[10px] text-orange-600 dark:text-orange-400 hover:underline font-bold ml-1 cursor-pointer"
                          >
                            Dùng số này
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Năm sinh */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 sm:gap-4 items-center">
                  <label className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]/85 sm:text-right">
                    Năm sinh:
                  </label>
                  <div className="sm:col-span-3">
                    <div className="relative">
                      <Calendar className="w-4 h-4 text-gray-400 dark:text-gray-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="number"
                        min="1940"
                        max={new Date().getFullYear() - 10}
                        value={profileForm.birthYear}
                        onChange={(e) => setProfileForm({ ...profileForm, birthYear: e.target.value })}
                        placeholder="VD: 2000"
                        className="w-full pl-10 pr-4 py-2.5 rounded-2xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-gray-500 transition-all font-medium"
                      />
                    </div>
                  </div>
                </div>

                {/* Giới tính */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 sm:gap-4 items-center">
                  <label className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]/85 sm:text-right">
                    Giới tính:
                  </label>
                  <div className="sm:col-span-3 flex items-center gap-6 text-xs sm:text-sm">
                    {[
                      { id: 'male', label: 'Nam' },
                      { id: 'female', label: 'Nữ' },
                      { id: 'other', label: 'Khác' }
                    ].map((g) => (
                      <label key={g.id} className="flex items-center gap-2 cursor-pointer font-medium text-gray-800 dark:text-[#ede6d8]">
                        <input
                          type="radio"
                          name="gender"
                          value={g.id}
                          checked={profileForm.gender === g.id}
                          onChange={(e) => setProfileForm({ ...profileForm, gender: e.target.value })}
                          className="w-4 h-4 text-orange-600 focus:ring-0 cursor-pointer"
                        />
                        <span>{g.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                {/* Địa chỉ giao hàng mặc định */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 sm:gap-4 items-start">
                  <label className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]/85 sm:text-right pt-2.5">
                    Địa chỉ liên hệ:
                  </label>
                  <div className="sm:col-span-3">
                    <div className="relative">
                      <MapPin className="w-4 h-4 text-gray-400 dark:text-gray-500 absolute left-3.5 top-3.5 pointer-events-none" />
                      <textarea
                        rows={2}
                        value={profileForm.address}
                        onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })}
                        placeholder="VD: Số 2 Đường Đỗ Xuân Hợp, Phường Phú Hữu, TP. Thủ Đức, TP. Hồ Chí Minh"
                        className="w-full pl-10 pr-4 py-2.5 rounded-2xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-gray-500 transition-all font-medium resize-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Nút submit lưu hồ sơ */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 sm:gap-4 pt-3">
                  <div className="hidden sm:block" />
                  <div className="sm:col-span-3">
                    <button
                      type="submit"
                      disabled={savingProfile}
                      className="px-8 py-3 rounded-2xl sketch-btn-primary font-bold text-sm shadow-md shadow-[#9a6a3e]/20 flex items-center justify-center gap-2 transition-all cursor-pointer active:scale-98 disabled:opacity-50"
                    >
                      <Save className="w-4 h-4" />
                      <span>{savingProfile ? 'Đang lưu thông tin...' : 'Lưu Thay Đổi'}</span>
                    </button>
                  </div>
                </div>
              </form>
            </div>
          )}

          {/* TAB 2: ĐỔI MẬT KHẨU & BẢO MẬT */}
          {activeTab === 'password' && (
            <div className="sketch-panel rounded-3xl p-6 sm:p-8 space-y-6">
              <div className="border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] pb-4">
                <h2 className="sketch-title text-2xl sm:text-3xl font-bold text-[#2b2721] dark:text-[#ede6d8]">Đổi Mật Khẩu</h2>
                <p className="text-xs sm:text-sm text-[#2b2721]/65 dark:text-[#ede6d8]/65 mt-0.5">
                  Để bảo mật tài khoản, vui lòng không chia sẻ mật khẩu của bạn cho người khác.
                </p>
              </div>

              {isGoogleWithoutPassword && (
                <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-500/45 text-amber-950 dark:text-amber-100 flex items-start gap-3 max-w-lg shadow-2xs">
                  <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-300/80 dark:border-amber-500/35 flex items-center justify-center shrink-0 mt-0.5">
                    <Key className="w-4 h-4" />
                  </div>
                  <div className="text-xs sm:text-[13px] leading-relaxed space-y-1">
                    <p className="font-extrabold text-amber-950 dark:text-amber-200">
                      Hướng dẫn thiết lập mật khẩu cho tài khoản đăng nhập bằng Google
                    </p>
                    <p className="text-amber-900/90 dark:text-amber-100/90">
                      Bạn có thể thiết lập mật khẩu bằng cách: <strong>nhập mật khẩu bất kỳ ở trường mật khẩu hiện tại, rồi tạo mật khẩu mới bên dưới</strong>.
                    </p>
                  </div>
                </div>
              )}

              <form onSubmit={handleChangePassword} className="space-y-5 max-w-lg">
                {/* Mật khẩu hiện tại */}
                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]/85">Mật khẩu hiện tại (*):</label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-gray-400 dark:text-gray-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showOldPass ? 'text' : 'password'}
                      value={passwordForm.oldPassword}
                      onChange={(e) => setPasswordForm({ ...passwordForm, oldPassword: e.target.value })}
                      placeholder={isGoogleWithoutPassword ? 'Nhập mật khẩu bất kỳ (VD: 123456)' : 'Nhập mật khẩu hiện tại'}
                      className="w-full pl-10 pr-11 py-2.5 rounded-2xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-gray-500 transition-all font-medium"
                    />
                    <button
                      type="button"
                      onClick={() => setShowOldPass(!showOldPass)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 cursor-pointer"
                    >
                      {showOldPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Mật khẩu mới */}
                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]/85">Mật khẩu mới (*):</label>
                  <div className="relative">
                    <Key className="w-4 h-4 text-gray-400 dark:text-gray-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showNewPass ? 'text' : 'password'}
                      value={passwordForm.newPassword}
                      onChange={(e) => setPasswordForm({ ...passwordForm, newPassword: e.target.value })}
                      placeholder="Tối thiểu 6 ký tự"
                      className="w-full pl-10 pr-11 py-2.5 rounded-2xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-gray-500 transition-all font-medium"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPass(!showNewPass)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 cursor-pointer"
                    >
                      {showNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>

                  {/* Thanh đo độ mạnh mật khẩu */}
                  {pwdStrength && (
                    <div className="space-y-1 pt-1">
                      <div className="h-1.5 w-full bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                        <div className={`h-full ${pwdStrength.color} ${pwdStrength.width} transition-all duration-300`} />
                      </div>
                      <p className="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
                        Độ mạnh: <span className="font-bold">{pwdStrength.label}</span>
                      </p>
                    </div>
                  )}
                </div>

                {/* Xác nhận mật khẩu mới */}
                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]/85">Xác nhận mật khẩu mới (*):</label>
                  <div className="relative">
                    <Key className="w-4 h-4 text-gray-400 dark:text-gray-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showConfirmPass ? 'text' : 'password'}
                      value={passwordForm.confirmPassword}
                      onChange={(e) => setPasswordForm({ ...passwordForm, confirmPassword: e.target.value })}
                      placeholder="Nhập lại mật khẩu mới"
                      className="w-full pl-10 pr-11 py-2.5 rounded-2xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-gray-500 transition-all font-medium"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPass(!showConfirmPass)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 cursor-pointer"
                    >
                      {showConfirmPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={savingPassword}
                  className="w-full sm:w-auto px-8 py-3 rounded-2xl sketch-btn-primary font-bold text-sm shadow-md shadow-[#9a6a3e]/20 flex items-center justify-center gap-2 transition-all cursor-pointer active:scale-98 disabled:opacity-50"
                >
                  <Lock className="w-4 h-4" />
                  <span>{savingPassword ? 'Đang cập nhật mật khẩu...' : 'Xác Nhận Đổi Mật Khẩu'}</span>
                </button>
              </form>
            </div>
          )}

          {/* TAB 3: ĐỊA CHỈ NHẬN HÀNG */}
          {activeTab === 'address' && (
            <div className="sketch-panel rounded-3xl p-6 sm:p-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] pb-5 transition-colors">
                <div>
                  <h2 className="sketch-title text-2xl sm:text-3xl font-bold text-[#2b2721] dark:text-[#ede6d8] flex items-center gap-2">
                    <MapPin className="w-5 h-5 text-[#9a6a3e] dark:text-[#f5c542]" />
                    <span>Sổ Địa Chỉ Nhận Hàng</span>
                  </h2>
                  <p className="text-xs sm:text-sm text-[#2b2721]/65 dark:text-[#ede6d8]/65 mt-1">
                    Lưu nhiều địa chỉ (nhà riêng, công ty...) và click chọn địa chỉ mặc định để đổi nhanh khi đặt món.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleOpenAddAddress}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-2xl sketch-btn-primary font-bold text-xs sm:text-sm shadow-md shadow-[#9a6a3e]/20 transition-all cursor-pointer active:scale-98"
                >
                  <Plus className="w-4 h-4" />
                  <span>Thêm Địa Chỉ Mới</span>
                </button>
              </div>

              {/* Danh sách địa chỉ */}
              {loadingAddresses ? (
                <div className="py-12 flex flex-col items-center justify-center text-gray-400 dark:text-stone-500 gap-3">
                  <Loader2 className="w-8 h-8 animate-spin text-orange-600 dark:text-orange-400" />
                  <p className="text-xs sm:text-sm font-semibold">Đang tải danh sách địa chỉ nhận hàng...</p>
                </div>
              ) : addresses.length === 0 ? (
                <div className="py-12 px-4 rounded-3xl bg-[#f7f4ee]/80 dark:bg-[#1a1714] border border-dashed border-[rgba(43,39,33,0.2)] dark:border-stone-800 text-center space-y-3 transition-colors">
                  <div className="w-12 h-12 rounded-2xl bg-orange-100 dark:bg-orange-950/50 text-orange-600 dark:text-orange-400 flex items-center justify-center mx-auto">
                    <MapPin className="w-6 h-6" />
                  </div>
                  <h3 className="font-bold text-[#2b2721] dark:text-[#ede6d8] text-sm sm:text-base">Chưa có địa chỉ nhận hàng</h3>
                  <p className="text-xs text-[#2b2721]/60 dark:text-stone-400 max-w-sm mx-auto">
                    Hãy thêm địa chỉ nhận hàng của bạn để FoodFast gợi ý món ăn gần bạn và giao hàng nhanh chóng nhất.
                  </p>
                  <button
                    type="button"
                    onClick={handleOpenAddAddress}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-orange-600 hover:bg-orange-500 text-white text-xs font-bold transition-all shadow-xs cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Thêm địa chỉ ngay</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {addresses.map((addr) => {
                    const isDefault = !!addr.isDefault;
                    const isOperating = addressActionId === addr._id;

                    // Icon theo loại địa chỉ
                    const LabelIcon = addr.label === 'Văn phòng' ? Building2 : addr.label === 'Nhà riêng' ? Home : MapPin;

                    return (
                      <div
                        key={addr._id}
                        className={`p-4 sm:p-5 rounded-2xl border transition-all ${
                          isDefault
                            ? 'bg-orange-50/60 dark:bg-orange-950/30 border-orange-300 dark:border-orange-800 ring-1 ring-orange-200 dark:ring-orange-900/40 shadow-xs'
                            : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-stone-800 hover:border-gray-300 dark:hover:border-stone-700 hover:shadow-xs'
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                          {/* Thông tin địa chỉ */}
                          <div className="space-y-2 flex-1 min-w-0">
                            <div className="flex items-center flex-wrap gap-2">
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gray-100 dark:bg-stone-800 text-gray-800 dark:text-[#ede6d8] text-xs font-bold">
                                <LabelIcon className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                                <span>{addr.label || 'Địa chỉ'}</span>
                              </span>

                              {isDefault && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-orange-600 text-white text-[11px] font-extrabold shadow-xs">
                                  <Check className="w-3 h-3 stroke-[3]" />
                                  <span>Mặc định</span>
                                </span>
                              )}

                              <div className="h-3 w-px bg-gray-300 dark:bg-stone-700 hidden sm:block" />

                              <span className="text-xs sm:text-sm font-black text-gray-900 dark:text-[#ede6d8]">
                                {addr.receiverName || profileForm.name || 'Người nhận'}
                              </span>

                              <span className="text-xs text-gray-500 dark:text-stone-400 font-medium">
                                ({addr.receiverPhone || profileForm.phone || 'Chưa có SĐT'})
                              </span>
                            </div>

                            <p className="text-xs sm:text-sm text-gray-800 dark:text-[#ede6d8]/90 font-medium leading-relaxed">
                              {addr.fullAddress}
                            </p>
                          </div>

                          {/* Hành động */}
                          <div className="flex items-center gap-2 self-end sm:self-center shrink-0 pt-2 sm:pt-0">
                            {!isDefault ? (
                              <button
                                type="button"
                                disabled={isOperating}
                                onClick={() => handleSetDefaultAddress(addr)}
                                className="px-3 py-1.5 rounded-xl border border-orange-500 text-orange-600 dark:text-orange-400 hover:bg-orange-600 hover:text-white text-xs font-bold transition-all cursor-pointer flex items-center gap-1 disabled:opacity-50"
                                title="Click để chọn làm địa chỉ giao hàng mặc định"
                              >
                                {isOperating ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                )}
                                <span>Thiết lập mặc định</span>
                              </button>
                            ) : (
                              <span className="text-xs font-bold text-orange-700 dark:text-orange-300 bg-orange-100/70 dark:bg-orange-950/60 px-2.5 py-1 rounded-xl">
                                Đang chọn giao
                              </span>
                            )}

                            <button
                              type="button"
                              onClick={() => handleOpenEditAddress(addr)}
                              className="p-1.5 rounded-xl hover:bg-gray-100 dark:hover:bg-stone-800 text-gray-600 dark:text-stone-400 hover:text-gray-900 dark:hover:text-[#ede6d8] transition-colors cursor-pointer"
                              title="Chỉnh sửa địa chỉ"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>

                            <button
                              type="button"
                              disabled={isOperating}
                              onClick={() => handleDeleteAddress(addr)}
                              className="p-1.5 rounded-xl hover:bg-red-50 dark:hover:bg-red-950/40 text-gray-400 dark:text-stone-500 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer disabled:opacity-50"
                              title="Xóa địa chỉ"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* MODAL THÊM / CHỈNH SỬA ĐỊA CHỈ NHẬN HÀNG */}
      {showAddressModal && (
        <div
          className="fixed inset-0 z-[999999] flex items-center justify-center p-4 bg-black/70 dark:bg-black/85 backdrop-blur-xs animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddressModal(false);
          }}
        >
          <div
            className="bg-white dark:bg-[#1e1b18] text-[#2b2721] dark:text-[#ede6d8] rounded-3xl max-w-lg w-full p-6 sm:p-7 shadow-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.14)] space-y-5 animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header Modal */}
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-[rgba(240,234,224,0.12)] pb-4">
              <h3 className="text-base sm:text-lg font-black text-gray-900 dark:text-[#ede6d8] flex items-center gap-2">
                <MapPin className="w-5 h-5 text-orange-600 dark:text-orange-400" />
                <span>{editingAddressId ? 'Cập Nhật Địa Chỉ Nhận Hàng' : 'Thêm Địa Chỉ Nhận Hàng Mới'}</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowAddressModal(false)}
                className="w-8 h-8 rounded-full hover:bg-gray-100 dark:hover:bg-[#25201a] text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitAddress} className="space-y-4">
              {/* Chọn nhãn / loại địa chỉ */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-700 dark:text-[#ede6d8]/85">Loại địa chỉ:</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'Nhà riêng', icon: Home },
                    { id: 'Văn phòng', icon: Building2 },
                    { id: 'Khác', icon: MapPin }
                  ].map((lbl) => {
                    const Icon = lbl.icon;
                    const isSelected = addressForm.label === lbl.id;
                    return (
                      <button
                        key={lbl.id}
                        type="button"
                        onClick={() => setAddressForm({ ...addressForm, label: lbl.id })}
                        className={`py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-orange-50 dark:bg-orange-950/40 border-orange-500 text-orange-600 dark:text-orange-400 shadow-xs'
                            : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-[rgba(240,234,224,0.16)] text-gray-600 dark:text-[#ede6d8] hover:border-gray-300 dark:hover:border-gray-600'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{lbl.id}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Tên và SĐT người nhận */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-gray-700 dark:text-[#ede6d8]/85">Tên người nhận (*):</label>
                  <input
                    type="text"
                    required
                    value={addressForm.receiverName}
                    onChange={(e) => setAddressForm({ ...addressForm, receiverName: e.target.value })}
                    placeholder="VD: Nguyễn Văn A"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1a1714] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-gray-500 font-medium"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-gray-700 dark:text-[#ede6d8]/85">Số điện thoại (*):</label>
                  <input
                    type="tel"
                    required
                    value={addressForm.receiverPhone}
                    onChange={(e) => setAddressForm({ ...addressForm, receiverPhone: e.target.value })}
                    placeholder="VD: 0912345678"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1a1714] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-gray-500 font-medium"
                  />
                </div>
              </div>

              {/* Chi tiết địa chỉ & Nút chọn trên bản đồ */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-gray-700 dark:text-[#ede6d8]/85">Địa chỉ chi tiết (*):</label>
                  <button
                    type="button"
                    onClick={() => setIsAddressMapOpen(true)}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-orange-600 dark:text-orange-400 hover:text-orange-700 dark:hover:text-orange-300 cursor-pointer"
                  >
                    <Compass className="w-3.5 h-3.5" />
                    <span>Chọn trên bản đồ</span>
                  </button>
                </div>
                <textarea
                  rows={3}
                  required
                  value={addressForm.fullAddress}
                  onChange={(e) => setAddressForm({ ...addressForm, fullAddress: e.target.value })}
                  placeholder="VD: Số 49A, Hẻm 36 Đường Số 53, Phường Hiệp Bình Chánh, TP. Thủ Đức, TP. Hồ Chí Minh"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1a1714] focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-gray-500 font-medium resize-none"
                />
              </div>

              {/* Tùy chọn đặt làm mặc định */}
              <label className="flex items-center gap-2.5 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={addressForm.isDefault}
                  onChange={(e) => setAddressForm({ ...addressForm, isDefault: e.target.checked })}
                  className="w-4 h-4 rounded text-orange-600 focus:ring-0 cursor-pointer"
                />
                <span className="text-xs sm:text-sm font-bold text-gray-700 dark:text-[#ede6d8]">
                  Đặt làm địa chỉ nhận hàng mặc định
                </span>
              </label>

              {/* Nút Submit */}
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-gray-100 dark:border-[rgba(240,234,224,0.12)]">
                <button
                  type="button"
                  onClick={() => setShowAddressModal(false)}
                  className="px-5 py-2.5 rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] hover:bg-gray-50 dark:hover:bg-[#25201a] text-gray-700 dark:text-[#ede6d8] text-xs sm:text-sm font-bold transition-all cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submittingAddress}
                  className="px-6 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-xs sm:text-sm font-extrabold shadow-md shadow-orange-500/20 flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  {submittingAddress ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{editingAddressId ? 'Lưu Thay Đổi' : 'Thêm Địa Chỉ'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* AddressPickerModal Leaflet chọn toạ độ & địa chỉ */}
      {isAddressMapOpen && (
        <AddressPickerModal
          isOpen={isAddressMapOpen}
          onClose={() => setIsAddressMapOpen(false)}
          currentLocation={{
            lat: addressForm.latitude || userCoord?.lat || 10.7769,
            lng: addressForm.longitude || userCoord?.lng || 106.7009,
            address: addressForm.fullAddress || userCoord?.address || ''
          }}
          onSelectLocation={(loc) => {
            if (loc?.address) {
              setAddressForm((prev) => ({
                ...prev,
                fullAddress: loc.address,
                latitude: loc.lat,
                longitude: loc.lng
              }));
            }
            setIsAddressMapOpen(false);
          }}
        />
      )}
    </div>
  );
}

