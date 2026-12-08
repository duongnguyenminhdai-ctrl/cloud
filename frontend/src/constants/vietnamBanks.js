/**
 * Danh sách ngân hàng & ví hỗ trợ liên kết chuẩn VNPay / Napas 24/7 tại Việt Nam
 * Dùng chung cho Đăng ký quán (MerchantRegister) và Chỉnh sửa ngân hàng thụ hưởng (MerchantDashboard)
 */
export const VIETNAM_VNPAY_BANKS = [
  { code: 'VCB', value: 'Vietcombank', shortName: 'Vietcombank', fullName: 'Ngân hàng TMCP Ngoại thương Việt Nam' },
  { code: 'CTG', value: 'VietinBank', shortName: 'VietinBank', fullName: 'Ngân hàng TMCP Công Thương Việt Nam' },
  { code: 'BIDV', value: 'BIDV', shortName: 'BIDV', fullName: 'Ngân hàng TMCP Đầu tư và Phát triển Việt Nam' },
  { code: 'AGRIBANK', value: 'Agribank', shortName: 'Agribank', fullName: 'Ngân hàng Nông nghiệp và Phát triển Nông thôn VN' },
  { code: 'TCB', value: 'Techcombank', shortName: 'Techcombank', fullName: 'Ngân hàng TMCP Kỹ Thương Việt Nam' },
  { code: 'MB', value: 'MBBank', shortName: 'MB Bank', fullName: 'Ngân hàng TMCP Quân Đội' },
  { code: 'ACB', value: 'ACB', shortName: 'ACB', fullName: 'Ngân hàng TMCP Á Châu' },
  { code: 'VPB', value: 'VPBank', shortName: 'VPBank', fullName: 'Ngân hàng TMCP Việt Nam Thịnh Vượng' },
  { code: 'TPB', value: 'TPBank', shortName: 'TPBank', fullName: 'Ngân hàng TMCP Tiên Phong' },
  { code: 'STB', value: 'Sacombank', shortName: 'Sacombank', fullName: 'Ngân hàng TMCP Sài Gòn Thương Tín' },
  { code: 'VIB', value: 'VIB', shortName: 'VIB', fullName: 'Ngân hàng TMCP Quốc tế Việt Nam' },
  { code: 'HDB', value: 'HDBank', shortName: 'HDBank', fullName: 'Ngân hàng TMCP Phát triển TP.HCM' },
  { code: 'SHB', value: 'SHB', shortName: 'SHB', fullName: 'Ngân hàng TMCP Sài Gòn - Hà Nội' },
  { code: 'MSB', value: 'MSB', shortName: 'MSB', fullName: 'Ngân hàng TMCP Hàng Hải Việt Nam' },
  { code: 'OCB', value: 'OCB', shortName: 'OCB', fullName: 'Ngân hàng TMCP Phương Đông' },
  { code: 'EIB', value: 'Eximbank', shortName: 'Eximbank', fullName: 'Ngân hàng TMCP Xuất Nhập Khẩu Việt Nam' },
  { code: 'SEAB', value: 'SeABank', shortName: 'SeABank', fullName: 'Ngân hàng TMCP Đông Nam Á' },
  { code: 'LPB', value: 'LPBank', shortName: 'LPBank', fullName: 'Ngân hàng TMCP Lộc Phát Việt Nam (LienVietPostBank)' },
  { code: 'NCB', value: 'NCB', shortName: 'NCB', fullName: 'Ngân hàng TMCP Quốc Dân (VNPay Sandbox Test)' },
  { code: 'NAB', value: 'NamABank', shortName: 'Nam A Bank', fullName: 'Ngân hàng TMCP Nam Á' },
  { code: 'ABB', value: 'ABBank', shortName: 'ABBank', fullName: 'Ngân hàng TMCP An Bình' },
  { code: 'BAB', value: 'BacABank', shortName: 'Bac A Bank', fullName: 'Ngân hàng TMCP Bắc Á' },
  { code: 'PVB', value: 'PVcomBank', shortName: 'PVcomBank', fullName: 'Ngân hàng TMCP Đại Chúng Việt Nam' },
  { code: 'KLB', value: 'KienlongBank', shortName: 'KienlongBank', fullName: 'Ngân hàng TMCP Kiên Long' },
  { code: 'SCB', value: 'SCB', shortName: 'SCB', fullName: 'Ngân hàng TMCP Sài Gòn' },
  { code: 'OJB', value: 'OceanBank', shortName: 'MBV / OceanBank', fullName: 'Ngân hàng TM TNHH MTV Việt Nam Hiện Đại' },
  { code: 'VAB', value: 'VietABank', shortName: 'VietABank', fullName: 'Ngân hàng TMCP Việt Á' },
  { code: 'VIETBANK', value: 'VietBank', shortName: 'VietBank', fullName: 'Ngân hàng TMCP Việt Nam Thương Tín' },
  { code: 'BVB', value: 'BVBank', shortName: 'BVBank', fullName: 'Ngân hàng TMCP Bản Việt' },
  { code: 'PGB', value: 'PGBank', shortName: 'PGBank', fullName: 'Ngân hàng TMCP Thịnh vượng và Phát triển' },
  { code: 'SGB', value: 'Saigonbank', shortName: 'Saigonbank', fullName: 'Ngân hàng TMCP Sài Gòn Công Thương' },
  { code: 'CAKE', value: 'CAKE', shortName: 'CAKE by VPBank', fullName: 'Ngân hàng số CAKE by VPBank' },
  { code: 'TIMO', value: 'Timo', shortName: 'Timo', fullName: 'Ngân hàng số Timo by BVBank' },
  { code: 'UBANK', value: 'Ubank', shortName: 'Ubank', fullName: 'Ngân hàng số Ubank by VPBank' }
];

/**
 * Chuẩn hóa tên ngân hàng đã lưu cũ (VD: Vietinbank -> VietinBank, MB -> MBBank)
 */
export function findVNPayBank(input) {
  if (!input) return VIETNAM_VNPAY_BANKS[0];
  const raw = String(input).trim().toLowerCase();
  const matched = VIETNAM_VNPAY_BANKS.find(
    (b) =>
      b.value.toLowerCase() === raw ||
      b.code.toLowerCase() === raw ||
      b.shortName.toLowerCase() === raw
  );
  return matched || null;
}
