const express = require('express');
const router = express.Router();
const reviewController = require('../controllers/reviewController');
const { verifyToken } = require('../middlewares/authMiddleware');

// 1. Gửi đánh giá món ăn / quán ăn (POST /api/v1/reviews - Yêu cầu đăng nhập)
router.post(['/', '/reviews'], verifyToken, reviewController.createReview);

// 2. Lấy danh sách đánh giá của quán (GET /api/v1/reviews/store/:storeId - Công khai)
router.get(['/store/:storeId', '/reviews/store/:storeId'], reviewController.getStoreReviews);

// 3. Bấm Hữu ích / Thích đánh giá (POST /api/v1/reviews/:reviewId/like - Yêu cầu đăng nhập)
router.post(['/:reviewId/like', '/reviews/:reviewId/like'], verifyToken, reviewController.toggleLikeReview);

// 4. Phản hồi đánh giá của quán (POST /api/v1/reviews/:reviewId/reply - Chỉ chủ quán / Admin)
router.post(['/:reviewId/reply', '/reviews/:reviewId/reply'], verifyToken, reviewController.replyReview);

module.exports = router;

