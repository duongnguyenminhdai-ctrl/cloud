import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  X, User, Phone, MapPin, Calendar, Mail, Key, Lock,
  ShieldCheck, Eye, EyeOff, Save, CheckCircle2, AlertCircle, Camera, Trash2
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { authApi } from '../api/client';
import UserAvatar from './UserAvatar';
import { compressAvatarFile } from '../utils/imageHelpers';

export default function UserProfileModal({ isOpen, onClose, isDark: isDarkProp }) {
  const { user, updateUserProfile, loginWithToken } = useAuth();
  const { isDark: contextIsDark } = useTheme();
  const isDark = isDarkProp ?? contextIsDark;
  const isGoogleWithoutPassword = user?.authProvider === 'GOOGLE' && user?.hasPassword === false;

  const [activeTab, setActiveTab] = useState('profile'); // 'profile' | 'password'

  // Form Thông tin liên hệ
  const [profileForm, setProfileForm] = useState({
    name: '',
    birthYear: '',
    phone: '',
    address: '',
    email: '',
    avatar: '',
  });
  const avatarInputRef = useRef(null);

  // Form Đổi mật khẩu
  const [passwordForm, setPasswordForm] = useState({
    oldPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [showOldPass, setShowOldPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [showConfirmPass, setShowConfirmPass] = useState(false);

  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', msg: '' });

  // Khởi tạo và đồng bộ dữ liệu người dùng khi mở modal
  useEffect(() => {
    if (isOpen) {
      setFeedback({ type: '', msg: '' });
      setPasswordForm({ oldPassword: '', newPassword: '', confirmPassword: '' });

      // Nạp từ user state trước
      setProfileForm({
        name: user?.name || '',
        birthYear: user?.birthYear || '',
        phone: user?.phone || '',
        address: user?.address || '',
        email: user?.email || '',
        avatar: user?.avatar || '',
      });

      // Tải dữ liệu mới nhất từ backend API
      const fetchLatestProfile = async () => {
        try {
          const res = await authApi.getProfile();
          if (res.data?.success && res.data?.data) {
            const d = res.data.data;
            setProfileForm({
              name: d.name || '',
              birthYear: d.birthYear || '',
              phone: d.phone || '',
              address: d.address || '',
              email: d.email || '',
              avatar: d.avatar || '',
            });
            updateUserProfile(d);
          }
        } catch (err) {
          // Fallback giữ nguyên dữ liệu từ AuthContext
        }
      };

      fetchLatestProfile();
    }
  }, [isOpen, user]);

  // Khóa scroll body khi modal profile mở
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const showMsg = (type, msg) => {
    setFeedback({ type, msg });
  };

  // Cập nhật thông tin liên hệ
  const handleUpdateProfile = async (e) => {
    e.preventDefault();
    setSavingProfile(true);
    setFeedback({ type: '', msg: '' });

    try {
      if (!profileForm.name.trim()) {
        showMsg('error', 'Họ và tên không được để trống.');
        setSavingProfile(false);
        return;
      }

      const payload = {
        name: profileForm.name.trim(),
        phone: profileForm.phone.trim(),
        birthYear: profileForm.birthYear ? Number(profileForm.birthYear) : null,
        address: profileForm.address.trim(),
        avatar: profileForm.avatar,
      };

      const res = await authApi.updateProfile(payload);
      if (res.data?.success) {
        showMsg('success', res.data?.message || 'Cập nhật thông tin thành công!');
        updateUserProfile(res.data?.data || payload);
      } else {
        showMsg('error', res.data?.message || 'Không thể cập nhật thông tin.');
      }
    } catch (err) {
      showMsg('error', err.response?.data?.message || err.message || 'Lỗi cập nhật thông tin');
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
        newPassword: passwordForm.newPassword,
      });

      if (res.data?.success) {
        if (res.data?.token && res.data?.user && typeof loginWithToken === 'function') {
          loginWithToken(res.data.token, res.data.user);
        } else {
          updateUserProfile({ hasPassword: true });
        }
        showMsg('success', res.data?.message || 'Đổi mật khẩu thành công!');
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

  const handleModalAvatarChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const compressed = await compressAvatarFile(file, { maxSize: 400, quality: 0.85 });
      setProfileForm((prev) => ({ ...prev, avatar: compressed }));
      const res = await authApi.updateProfile({ avatar: compressed });
      if (res.data?.success) {
        updateUserProfile(res.data?.data || { avatar: compressed });
        showMsg('success', 'Đã cập nhật ảnh đại diện thành công!');
      }
    } catch (err) {
      showMsg('error', err.response?.data?.message || err.message || 'Không thể tải ảnh đại diện.');
    }
  };

  // Styling theo chế độ isDark (Admin & Khách hàng Dark Mode) hoặc Light Mode
  const bgModal = isDark
    ? 'bg-[#1c1916] text-[#ede6d8] border-[rgba(240,234,224,0.14)]'
    : 'bg-[#fffdfa] text-[#2b2721] border-[rgba(43,39,33,0.14)]';
  const bgHeader = isDark
    ? 'bg-[#151210] border-[rgba(240,234,224,0.12)]'
    : 'bg-[#f7f4ee] border-[rgba(43,39,33,0.12)]';
  const bgInput = isDark
    ? 'bg-[#26211c] border-[rgba(240,234,224,0.16)] text-[#ede6d8] placeholder:text-[#ede6d8]/40 focus:border-orange-500'
    : 'bg-white border-[rgba(43,39,33,0.18)] text-[#2b2721] placeholder:text-[#2b2721]/40 focus:border-orange-500';
  const textLabel = isDark ? 'text-[#ede6d8]/90' : 'text-[#2b2721]/85';
  const textMuted = isDark ? 'text-[#ede6d8]/60' : 'text-[#2b2721]/60';

  const modalContent = (
    <div
      className="fixed inset-0 z-[999998] bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`rounded-2xl max-w-xl w-full max-h-[92vh] flex flex-col border shadow-2xl overflow-hidden ${bgModal}`}
        onClick={(e) => e.stopPropagation()}
      >

        {/* Modal Header */}
        <div className={`p-4 sm:p-5 border-b flex items-center justify-between ${bgHeader}`}>
          <div className="flex items-center gap-3">
            <div className="relative">
              <UserAvatar
                src={profileForm.avatar}
                name={profileForm.name}
                fallbackChar="U"
                className="w-11 h-11 rounded-full text-base shadow-md"
              />
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                title="Đổi ảnh đại diện"
                className={`absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-orange-600 hover:bg-orange-500 text-white flex items-center justify-center border shadow-xs cursor-pointer ${isDark ? 'border-[#151210]' : 'border-white'}`}
              >
                <Camera className="w-3 h-3" />
              </button>
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleModalAvatarChange}
                className="hidden"
              />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className={`text-base font-bold ${isDark ? 'text-[#ede6d8]' : 'text-[#2b2721]'}`}>Quản lý thông tin tài khoản</h3>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${user?.role === 'ADMIN'
                    ? (isDark ? 'bg-red-500/20 text-red-300 border-red-500/35' : 'bg-red-100 text-red-700 border-red-200')
                    : (isDark ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/35' : 'bg-emerald-100 text-emerald-700 border-emerald-200')
                  }`}>
                  {user?.role === 'ADMIN' ? 'QUẢN TRỊ VIÊN' : 'THÀNH VIÊN'}
                </span>
              </div>
              <p className={`text-xs ${textMuted}`}>{profileForm.email || 'user@foodfast.vn'}</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className={`p-2 rounded-xl transition cursor-pointer ${isDark ? 'text-[#ede6d8]/60 hover:text-[#ede6d8] hover:bg-white/10' : 'text-[#2b2721]/55 hover:text-[#2b2721] hover:bg-black/5'
              }`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Buttons */}
        <div className={`flex border-b px-4 pt-2 gap-2 ${bgHeader}`}>
          <button
            onClick={() => {
              setActiveTab('profile');
              setFeedback({ type: '', msg: '' });
            }}
            className={`pb-2.5 px-3 text-xs sm:text-sm font-bold flex items-center gap-2 border-b-2 transition-all cursor-pointer ${activeTab === 'profile'
                ? (isDark ? 'border-orange-400 text-orange-400' : 'border-orange-600 text-orange-600')
                : (isDark ? 'border-transparent text-[#ede6d8]/60 hover:text-[#ede6d8]' : 'border-transparent text-[#2b2721]/60 hover:text-[#2b2721]')
              }`}
          >
            <User className="w-4 h-4" />
            Thông tin liên hệ
          </button>

          <button
            onClick={() => {
              setActiveTab('password');
              setFeedback({ type: '', msg: '' });
            }}
            className={`pb-2.5 px-3 text-xs sm:text-sm font-bold flex items-center gap-2 border-b-2 transition-all cursor-pointer ${activeTab === 'password'
                ? (isDark ? 'border-orange-400 text-orange-400' : 'border-orange-600 text-orange-600')
                : (isDark ? 'border-transparent text-[#ede6d8]/60 hover:text-[#ede6d8]' : 'border-transparent text-[#2b2721]/60 hover:text-[#2b2721]')
              }`}
          >
            <Key className="w-4 h-4" />
            Đổi mật khẩu
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs sm:text-sm">

          {/* Thông báo Alert */}
          {feedback.msg && (
            <div
              className={`p-3 rounded-xl border flex items-center gap-2 text-xs font-medium animate-in fade-in duration-150 ${feedback.type === 'success'
                  ? (isDark ? 'bg-emerald-950/45 border-emerald-500/40 text-emerald-200' : 'bg-emerald-50 border-emerald-200 text-emerald-800')
                  : (isDark ? 'bg-red-950/45 border-red-500/40 text-red-200' : 'bg-red-50 border-red-200 text-red-800')
                }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className={`w-4 h-4 flex-shrink-0 ${isDark ? 'text-emerald-400' : 'text-emerald-600'}`} />
              ) : (
                <AlertCircle className={`w-4 h-4 flex-shrink-0 ${isDark ? 'text-red-400' : 'text-red-600'}`} />
              )}
              <span>{feedback.msg}</span>
            </div>
          )}

          {/* TAB 1: THÔNG TIN LIÊN HỆ */}
          {activeTab === 'profile' && (
            <form onSubmit={handleUpdateProfile} className="space-y-3.5">
              <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-dashed border-orange-500/30 bg-orange-500/5">
                <div className="flex items-center gap-3 min-w-0">
                  <UserAvatar
                    src={profileForm.avatar}
                    name={profileForm.name}
                    fallbackChar="U"
                    className="w-10 h-10 rounded-xl text-sm"
                  />
                  <div className="min-w-0">
                    <p className={`font-bold text-xs ${textLabel}`}>Ảnh đại diện</p>
                    <p className={`text-[11px] truncate ${textMuted}`}>JPG, PNG, WebP (tối đa 5MB)</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => avatarInputRef.current?.click()}
                    className="px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-bold text-[11px] transition cursor-pointer"
                  >
                    Đổi ảnh
                  </button>
                  {profileForm.avatar && (
                    <button
                      type="button"
                      onClick={async () => {
                        setProfileForm((prev) => ({ ...prev, avatar: '' }));
                        try {
                          const res = await authApi.updateProfile({ avatar: '' });
                          if (res.data?.success) {
                            updateUserProfile(res.data?.data || { avatar: '' });
                            showMsg('success', 'Đã gỡ ảnh đại diện.');
                          }
                        } catch { }
                      }}
                      className={`p-1.5 rounded-lg transition cursor-pointer ${isDark ? 'bg-red-500/15 hover:bg-red-500/25 text-red-400' : 'bg-red-50 hover:bg-red-100 text-red-600'}`}
                      title="Xóa ảnh đại diện"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Họ và tên */}
                <div className="sm:col-span-2">
                  <label className={`block font-bold mb-1 text-xs ${textLabel}`}>
                    Họ và tên *
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      value={profileForm.name}
                      onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
                      placeholder="Nhập họ và tên đầy đủ"
                      className={`w-full pl-9 pr-3 py-2 rounded-xl text-xs sm:text-sm border focus:outline-none transition ${bgInput}`}
                      required
                    />
                  </div>
                </div>

                {/* Năm sinh */}
                <div>
                  <label className={`block font-bold mb-1 text-xs ${textLabel}`}>
                    Năm sinh
                  </label>
                  <div className="relative">
                    <Calendar className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="number"
                      min="1920"
                      max={new Date().getFullYear()}
                      value={profileForm.birthYear}
                      onChange={(e) => setProfileForm({ ...profileForm, birthYear: e.target.value })}
                      placeholder="vd: 1995"
                      className={`w-full pl-9 pr-3 py-2 rounded-xl text-xs sm:text-sm border focus:outline-none transition ${bgInput}`}
                    />
                  </div>
                </div>

                {/* Số điện thoại */}
                <div>
                  <label className={`block font-bold mb-1 text-xs ${textLabel}`}>
                    Số điện thoại
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="tel"
                      value={profileForm.phone}
                      onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                      placeholder="vd: 0987654321"
                      className={`w-full pl-9 pr-3 py-2 rounded-xl text-xs sm:text-sm border focus:outline-none transition ${bgInput}`}
                    />
                  </div>
                </div>

                {/* Địa chỉ liên hệ */}
                <div className="sm:col-span-2">
                  <label className={`block font-bold mb-1 text-xs ${textLabel}`}>
                    Địa chỉ liên hệ
                  </label>
                  <div className="relative">
                    <MapPin className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      value={profileForm.address}
                      onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })}
                      placeholder="vd: Số 2 Đường Đỗ Xuân Hợp, Phường Phú Hữu, TP. Thủ Đức"
                      className={`w-full pl-9 pr-3 py-2 rounded-xl text-xs sm:text-sm border focus:outline-none transition ${bgInput}`}
                    />
                  </div>
                </div>

                {/* Email định danh */}
                <div className="sm:col-span-2">
                  <label className={`block font-bold mb-1 text-xs ${textLabel}`}>
                    Email định danh tài khoản (Không thể thay đổi)
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="email"
                      value={profileForm.email}
                      disabled
                      className={`w-full pl-9 pr-3 py-2 rounded-xl text-xs sm:text-sm border opacity-70 cursor-not-allowed ${bgInput}`}
                    />
                  </div>
                  <p className={`text-[11px] mt-1 ${textMuted}`}>
                    Email được dùng để nhận mã OTP và thông báo quan trọng từ hệ thống.
                  </p>
                </div>
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="px-5 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-bold text-xs sm:text-sm shadow-md shadow-orange-600/20 transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  {savingProfile ? 'Đang lưu...' : 'Lưu thông tin'}
                </button>
              </div>
            </form>
          )}

          {/* TAB 2: ĐỔI MẬT KHẨU */}
          {activeTab === 'password' && (
            <form onSubmit={handleChangePassword} className="space-y-3.5">
              <div className={`p-3 rounded-xl border text-xs ${isDark ? 'bg-[#26211c] border-[rgba(240,234,224,0.12)] text-[#ede6d8]/75' : 'bg-orange-50/70 border-orange-200/70 text-[#2b2721]/80'
                }`}>
                <p>• Mật khẩu mới cần tối thiểu 6 ký tự để đảm bảo tính an toàn cho tài khoản.</p>
                <p>• Hãy bảo mật mật khẩu và không chia sẻ cho bất kỳ ai.</p>
              </div>

              {isGoogleWithoutPassword && (
                <div className={`p-3.5 rounded-xl border text-xs leading-relaxed ${isDark
                    ? 'bg-amber-950/35 border-amber-500/45 text-amber-100'
                    : 'bg-amber-50 border-amber-300 text-amber-950'
                  }`}>
                  <p className={`font-extrabold mb-1 ${isDark ? 'text-amber-300' : 'text-amber-900'}`}>
                    Tài khoản đăng nhập lần đầu bằng Google:
                  </p>
                  <p>
                    Bạn có thể thiết lập mật khẩu bằng cách: <strong>nhập mật khẩu bất kỳ ở trường mật khẩu hiện tại, rồi tạo mật khẩu mới bên dưới</strong>.
                  </p>
                </div>
              )}

              {/* Mật khẩu hiện tại */}
              <div>
                <label className={`block font-bold mb-1 text-xs ${textLabel}`}>
                  Mật khẩu hiện tại *
                </label>
                <div className="relative">
                  <Key className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                  <input
                    type={showOldPass ? 'text' : 'password'}
                    value={passwordForm.oldPassword}
                    onChange={(e) => setPasswordForm({ ...passwordForm, oldPassword: e.target.value })}
                    placeholder={isGoogleWithoutPassword ? 'Nhập mật khẩu bất kỳ (VD: 123456)' : 'Nhập mật khẩu hiện tại'}
                    className={`w-full pl-9 pr-10 py-2 rounded-xl text-xs sm:text-sm border focus:outline-none transition ${bgInput}`}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowOldPass(!showOldPass)}
                    className={`absolute right-3 top-2.5 transition cursor-pointer ${isDark ? 'text-[#ede6d8]/55 hover:text-[#ede6d8]' : 'text-[#2b2721]/45 hover:text-[#2b2721]'}`}
                  >
                    {showOldPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Mật khẩu mới */}
              <div>
                <label className={`block font-bold mb-1 text-xs ${textLabel}`}>
                  Mật khẩu mới (tối thiểu 6 ký tự) *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                  <input
                    type={showNewPass ? 'text' : 'password'}
                    value={passwordForm.newPassword}
                    onChange={(e) => setPasswordForm({ ...passwordForm, newPassword: e.target.value })}
                    placeholder="Nhập mật khẩu mới"
                    className={`w-full pl-9 pr-10 py-2 rounded-xl text-xs sm:text-sm border focus:outline-none transition ${bgInput}`}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPass(!showNewPass)}
                    className={`absolute right-3 top-2.5 transition cursor-pointer ${isDark ? 'text-[#ede6d8]/55 hover:text-[#ede6d8]' : 'text-[#2b2721]/45 hover:text-[#2b2721]'}`}
                  >
                    {showNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Xác nhận mật khẩu mới */}
              <div>
                <label className={`block font-bold mb-1 text-xs ${textLabel}`}>
                  Xác nhận lại mật khẩu mới *
                </label>
                <div className="relative">
                  <ShieldCheck className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                  <input
                    type={showConfirmPass ? 'text' : 'password'}
                    value={passwordForm.confirmPassword}
                    onChange={(e) => setPasswordForm({ ...passwordForm, confirmPassword: e.target.value })}
                    placeholder="Nhập lại mật khẩu mới"
                    className={`w-full pl-9 pr-10 py-2 rounded-xl text-xs sm:text-sm border focus:outline-none transition ${bgInput}`}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPass(!showConfirmPass)}
                    className={`absolute right-3 top-2.5 transition cursor-pointer ${isDark ? 'text-[#ede6d8]/55 hover:text-[#ede6d8]' : 'text-[#2b2721]/45 hover:text-[#2b2721]'}`}
                  >
                    {showConfirmPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="px-5 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-bold text-xs sm:text-sm shadow-md shadow-orange-600/20 transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Lock className="w-4 h-4" />
                  {savingPassword ? 'Đang cập nhật...' : 'Cập nhật mật khẩu'}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Modal Footer */}
        <div className={`p-3.5 border-t flex items-center justify-end ${bgHeader}`}>
          <button
            onClick={onClose}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition cursor-pointer ${isDark ? 'bg-[#26211c] hover:bg-[#322b25] text-[#ede6d8]/85 border border-[rgba(240,234,224,0.12)]' : 'bg-[#ebe4d8] hover:bg-[#e1d8c8] text-[#2b2721]'
              }`}
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(modalContent, document.body)
    : modalContent;
}

