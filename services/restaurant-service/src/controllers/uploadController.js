const { uploadToCloudinary } = require('../utils/cloudinary');

const ALLOWED_UPLOAD_FOLDERS = new Set([
  'foodfast',
  'foodfast/stores',
  'foodfast/menu',
  'foodfast/reviews',
  'foodfast/avatars',
  'foodfast/kyc'
]);

const BASE64_IMAGE_REGEX = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const CLOUDINARY_URL_REGEX = /^https:\/\/res\.cloudinary\.com\/.+$/i;
const MAX_UPLOAD_STRING_LENGTH = 7_000_000; // ~5MB ảnh base64

/**
 * POST /api/v1/upload (hoặc /api/v1/restaurants/upload, /api/v1/stores/upload)
 * Yêu cầu đăng nhập, chỉ nhận ảnh Base64 (png/jpeg/webp/gif) hoặc URL Cloudinary hợp lệ
 */
exports.uploadImage = async (req, res) => {
  try {
    const { image, folder = 'foodfast' } = req.body || {};
    if (typeof image !== 'string' || !image.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp dữ liệu ảnh (image) dạng base64 Data URI hợp lệ'
      });
    }

    const cleanImage = image.trim();
    if (cleanImage.length > MAX_UPLOAD_STRING_LENGTH) {
      return res.status(413).json({
        success: false,
        message: 'Dung lượng ảnh vượt quá giới hạn cho phép (tối đa 5MB).'
      });
    }

    if (!BASE64_IMAGE_REGEX.test(cleanImage) && !CLOUDINARY_URL_REGEX.test(cleanImage)) {
      return res.status(400).json({
        success: false,
        message: 'Định dạng ảnh không hợp lệ. Chỉ chấp nhận ảnh Base64 (PNG, JPEG, WebP, GIF) hoặc URL Cloudinary.'
      });
    }

    const safeFolder = ALLOWED_UPLOAD_FOLDERS.has(folder) ? folder : 'foodfast';
    const uploaded = await uploadToCloudinary(cleanImage, {
      folder: safeFolder,
      resource_type: 'image'
    });

    return res.status(200).json({
      success: true,
      message: 'Tải ảnh lên Cloudinary CDN thành công!',
      data: {
        url: uploaded.secure_url,
        secure_url: uploaded.secure_url,
        public_id: uploaded.public_id,
        format: uploaded.format
      }
    });
  } catch (error) {
    console.error('[UploadController] Lỗi Cloudinary:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi tải ảnh lên Cloudinary: ' + error.message
    });
  }
};
