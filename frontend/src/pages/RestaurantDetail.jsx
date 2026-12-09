import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import {
  Star,
  MapPin,
  Phone,
  ArrowLeft,
  Plus,
  Minus,
  Check,
  ShoppingBag,
  Zap,
  AlertCircle,
  MessageSquare,
  Gift,
  X,
  User,
  Clock,
  Heart,
  Coins,
  ThumbsUp,
  Upload,
  Trash2,
  UtensilsCrossed,
  Camera,
  Users,
  Calendar,
  ChevronDown,
  ChevronUp,
  Store,
  Tag,
  ShieldCheck
} from 'lucide-react';
import { restaurantApi, reviewApi, orderApi, groupOrderApi } from '../api/client';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import { useUserLocation } from '../hooks/useUserLocation';
import DeliveryBadge from '../components/DeliveryBadge';
import AddressPickerModal from '../components/AddressPickerModal';
import DishCustomizationModal from '../components/DishCustomizationModal';
import UpdateVariantModal from '../components/UpdateVariantModal';
import CartDrawerModal from '../components/CartDrawerModal';
import { hasDishCustomization } from '../utils/dishCustomization';
import { compressReviewImage } from '../utils/imageHelpers';
import Pagination from '../components/Pagination';
import { subscribeRealtimeStream, publishRealtimeSignal } from '../utils/realtimeSync';
import { evaluateStoreStatus } from '../utils/storeHours';

const PREMISES_LABELS = {
  STOREFRONT: 'Mặt tiền đường',
  ALLEY: 'Trong hẻm / Ngõ',
  MALL_KIOSK: 'TTTM / Food court',
  CLOUD_KITCHEN: 'Bếp giao mang đi',
  HOME_KITCHEN: 'Bếp tại nhà'
};

export default function RestaurantDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [restaurant, setRestaurant] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [dataSource, setDataSource] = useState(null);
  const [addedItemIds, setAddedItemIds] = useState([]);
  const [isAddressModalOpen, setIsAddressModalOpen] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [showWeeklyHours, setShowWeeklyHours] = useState(false);
  const storeStatus = useMemo(() => evaluateStoreStatus(restaurant), [restaurant]);

  const handleCreateGroupOrder = async () => {
    if (!restaurant?._id) return;
    setCreatingGroup(true);
    try {
      const hostName = user?.name || user?.displayName || 'Trưởng nhóm';
      const res = await groupOrderApi.createRoom({
        restaurantId: restaurant._id,
        restaurantName: restaurant.name,
        restaurantImage: typeof restaurant.image === 'string' && !restaurant.image.startsWith('data:') ? restaurant.image : undefined,
        hostName,
        deliveryAddress: userCoord?.address || restaurant.address || 'TP. Hồ Chí Minh',
        note: ''
      });

      if (res.data?.success && res.data.data?.roomCode) {
        navigate(`/group-order/${res.data.data.roomCode}`);
      } else {
        alert(res.data?.message || 'Không thể tạo phòng nhóm lúc này');
      }
    } catch (err) {
      alert(err.response?.data?.message || err.message || 'Lỗi khi tạo phòng đặt nhóm');
    } finally {
      setCreatingGroup(false);
    }
  };

  // Review & Event-Driven Incentive States (Chuẩn Shopee)
  const [reviews, setReviews] = useState([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [reviewsSummary, setReviewsSummary] = useState({
    avgRating: 0,
    totalReviews: 0,
    starCounts: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
    withCommentsCount: 0,
    withPhotosCount: 0
  });
  const [reviewFilter, setReviewFilter] = useState('all'); // 'all' | '5' | '4' | '3' | '2' | '1' | 'with_comments' | 'with_photos'
  const [lightboxImage, setLightboxImage] = useState(null);
  const [likedReviewIds, setLikedReviewIds] = useState(new Set());

  // Form Đánh Giá & Tiêu chí chi tiết
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewCriteria, setReviewCriteria] = useState({
    taste: 'Tuyệt vời',
    packaging: 'Cẩn thận, sạch sẽ',
    deliverySpeed: 'Giao siêu tốc'
  });
  const [reviewImages, setReviewImages] = useState([]);
  const [uploadingReviewImg, setUploadingReviewImg] = useState(false);
  const [targetPurchasedItem, setTargetPurchasedItem] = useState({ name: '', image: '', options: '' });
  const reviewFileInputRef = useRef(null);

  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewReward, setReviewReward] = useState(null);
  const [reviewError, setReviewError] = useState(null);

  const {
    addToCart,
    totalItems,
    totalPrice,
    getDishVariants,
    getDishTotalQuantity,
    updateVariantQuantity
  } = useCart();
  const { user, isAuthenticated, updateUserProfile } = useAuth();
  const [targetOrderId, setTargetOrderId] = useState(null);
  const { location: userCoord, setManualLocation } = useUserLocation();

  // Trạng thái Quán yêu thích (Like / Wishlist)
  const [isLiked, setIsLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(0);

  // Trạng thái modal cập nhật biến thể (FoodFast Variant Modal)
  const [updatingDishVariants, setUpdatingDishVariants] = useState(null);

  // Tab danh mục món ăn đang chọn
  const [activeCategoryTab, setActiveCategoryTab] = useState('ALL');

  const fetchReviews = async ({ silent = false, filter = reviewFilter } = {}) => {
    if (!silent) setReviewsLoading(true);
    try {
      const res = await reviewApi.getByStore(id, { filter });
      if (res.data?.success) {
        setReviews(res.data.data || []);
        if (res.data.summary) {
          setReviewsSummary(res.data.summary);
        }
      }
    } catch (err) {
      if (!silent) {
        console.error('Lỗi tải đánh giá quán:', err);
      }
    } finally {
      if (!silent) setReviewsLoading(false);
    }
  };

  const handleFilterChange = (filterVal) => {
    if (filterVal === reviewFilter) return;
    setReviewFilter(filterVal);
    setReviewsPage(1);
    const knownEmpty =
      !reviewsLoading &&
      (reviewsSummary.totalReviews || 0) === 0 &&
      reviews.length === 0;
    fetchReviews({ filter: filterVal, silent: knownEmpty });
  };

  const handleToggleLikeReview = async (reviewId) => {
    try {
      const res = await reviewApi.toggleLike(reviewId);
      if (res.data?.success) {
        setReviews((prev) =>
          prev.map((r) => (r._id === reviewId ? { ...r, likes: res.data.likes } : r))
        );
        setLikedReviewIds((prev) => {
          const next = new Set(prev);
          if (res.data.isLiked) next.add(reviewId);
          else next.delete(reviewId);
          return next;
        });
      }
    } catch (err) {
      console.error('Lỗi like review:', err);
    }
  };

  const handleReviewImageUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    if (reviewImages.length + files.length > 5) {
      alert('Tối đa 5 hình ảnh cho mỗi đánh giá.');
      return;
    }

    try {
      setUploadingReviewImg(true);
      const newImages = [];
      for (const file of files) {
        const compressed = await compressReviewImage(file);
        newImages.push(compressed);
      }
      setReviewImages((prev) => [...prev, ...newImages]);
    } catch (err) {
      alert('Không thể xử lý ảnh: ' + err.message);
    } finally {
      setUploadingReviewImg(false);
      if (reviewFileInputRef.current) reviewFileInputRef.current.value = '';
    }
  };

  const handleRemoveReviewImage = (idx) => {
    setReviewImages((prev) => prev.filter((_, i) => i !== idx));
  };

  const fetchDetail = async ({ silent = false } = {}) => {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const res = await restaurantApi.getById(id);
      if (res.data?.success) {
        const storeData = res.data.data;
        setRestaurant(storeData);
        setDataSource(res.data.source || 'database');

        const uid = user?.id || user?.userId || user?._id || user?.email;
        if (uid && storeData.likes) {
          setIsLiked(storeData.likes.includes(String(uid)));
        }
        setLikeCount(storeData.likeCount || storeData.likes?.length || 0);
      } else if (!silent) {
        setError('Không tìm thấy nhà hàng');
      }
    } catch (err) {
      if (!silent) {
        console.error('Lỗi tải chi tiết quán:', err);
        setError('Không thể tải thông tin nhà hàng.');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    fetchDetail();
    fetchReviews();

    const unsubscribe = subscribeRealtimeStream({
      service: 'restaurant',
      path: '/restaurants/stream',
      params: { storeId: id },
      events: [
        'store.updated', 'store.operations_updated', 'store.menu_updated',
        'store.banned', 'store.unbanned', 'review.created', 'voucher.updated'
      ],
      broadcastChannels: ['restaurant', 'review', 'voucher'],
      fallbackIntervalMs: 5000,
      onPoll: async () => {
        await Promise.all([
          fetchDetail({ silent: true }),
          fetchReviews({ silent: true })
        ]);
      }
    });

    return () => unsubscribe();
  }, [id, user]);

  const handleToggleFavorite = async () => {
    const uid = user?.id || user?.userId || user?._id || user?.email || 'guest';
    const nextLiked = !isLiked;
    setIsLiked(nextLiked);
    setLikeCount((prev) => (nextLiked ? prev + 1 : Math.max(0, prev - 1)));

    if (isAuthenticated) {
      try {
        await restaurantApi.toggleLike(id, uid);
      } catch (err) {
        console.error('Lỗi lưu yêu thích:', err);
      }
    }
  };

  const handleDecrement = (item) => {
    const itemId = item._id || item.menuItemId || item.name;
    const storeId = restaurant?._id || id;
    const variants = getDishVariants(itemId, item.name, storeId);
    if (!variants || variants.length === 0) return;

    if (variants.length === 1) {
      // Chỉ có 1 biến thể duy nhất -> trừ trực tiếp
      updateVariantQuantity(variants[0].cartItemId, -1);
    } else {
      // Có nhiều biến thể khác nhau (ví dụ 1 Size M, 2 Size L) -> mở UpdateVariantModal chuẩn FoodFast
      setUpdatingDishVariants({
        dish: item,
        variants
      });
    }
  };

  // Trích xuất danh sách danh mục thực đơn của quán (FoodFast Menu Categories)
  const categoriesList = useMemo(() => {
    if (!restaurant) return [];
    if (restaurant.categories && restaurant.categories.length > 0) {
      return restaurant.categories;
    }
    const catsMap = new Map();
    (restaurant.menuItems || []).forEach((item) => {
      const catKey = item.categoryId || item.category || 'Món chính';
      if (!catsMap.has(catKey)) {
        catsMap.set(catKey, { id: catKey, name: catKey });
      }
    });
    return Array.from(catsMap.values());
  }, [restaurant]);

  // Lọc món theo category đang chọn
  const filteredMenuItems = useMemo(() => {
    if (!restaurant?.menuItems) return [];
    if (activeCategoryTab === 'ALL') return restaurant.menuItems;
    return restaurant.menuItems.filter((item) => {
      return (
        item.categoryId === activeCategoryTab ||
        item.category === activeCategoryTab ||
        (activeCategoryTab === 'Món chính' && !item.categoryId)
      );
    });
  }, [restaurant, activeCategoryTab]);

  // Phân trang danh sách món ăn và đánh giá của quán
  const [menuPage, setMenuPage] = useState(1);
  const MENU_PAGE_SIZE = 8;

  const [reviewsPage, setReviewsPage] = useState(1);
  const REVIEWS_PAGE_SIZE = 5;

  useEffect(() => {
    setMenuPage(1);
  }, [activeCategoryTab]);

  const paginatedMenuItems = useMemo(() => {
    const start = (menuPage - 1) * MENU_PAGE_SIZE;
    return filteredMenuItems.slice(start, start + MENU_PAGE_SIZE);
  }, [filteredMenuItems, menuPage]);

  const paginatedReviews = useMemo(() => {
    const start = (reviewsPage - 1) * REVIEWS_PAGE_SIZE;
    return reviews.slice(start, start + REVIEWS_PAGE_SIZE);
  }, [reviews, reviewsPage]);

  const handleOpenReviewModal = async () => {
    if (!isAuthenticated) {
      alert('Vui lòng đăng nhập để gửi đánh giá và nhận 1.000 Xu FoodFast!');
      return;
    }

    try {
      const res = await orderApi.getMyOrders();
      const allOrders = res.data?.data || [];
      const now = Date.now();
      const eligibleOrder = allOrders.find((o) => {
        const isMatchStore = String(o.restaurantId) === String(id);
        const isDelivered = o.status === 'DELIVERED';
        const orderTime = new Date(o.createdAt || o.updatedAt || now).getTime();
        const within7Days = (now - orderTime) <= (7 * 24 * 60 * 60 * 1000);
        return isMatchStore && isDelivered && within7Days;
      });

      if (!eligibleOrder) {
        alert('Cơ chế đánh giá chuẩn FoodFast: Bạn chỉ có thể đánh giá sau khi đã mua hàng và nhận món thành công tại quán trong vòng 7 ngày gần nhất để nhận 1.000 Xu.');
        return;
      }

      setTargetOrderId(eligibleOrder._id);
      const firstItem = eligibleOrder.items?.[0] || {};
      const optionsStr = firstItem.options || (firstItem.size ? `Size ${firstItem.size}` : '') || (eligibleOrder.items?.length > 1 ? `và ${eligibleOrder.items.length - 1} món khác` : 'Khẩu phần chuẩn');
      setTargetPurchasedItem({
        name: firstItem.name || eligibleOrder.restaurantName || 'Món ăn đặc sản',
        image: firstItem.image || restaurant?.image || '',
        options: optionsStr
      });
      setReviewRating(5);
      setReviewComment('');
      setReviewCriteria({
        taste: 'Tuyệt vời',
        packaging: 'Cẩn thận, sạch sẽ',
        deliverySpeed: 'Giao siêu tốc'
      });
      setReviewImages([]);
      setReviewError(null);
      setReviewReward(null);
      setIsReviewModalOpen(true);
    } catch {
      alert('Vui lòng đặt món và nhận hàng thành công tại quán để tham gia đánh giá nhận 1.000 Xu.');
    }
  };

  const handleSubmitReview = async (e) => {
    e.preventDefault();
    if (!reviewComment.trim()) {
      setReviewError('Vui lòng nhập nhận xét của bạn.');
      return;
    }

    setSubmittingReview(true);
    setReviewError(null);

    try {
      const res = await reviewApi.create({
        store_id: id,
        rating: Number(reviewRating),
        comment: reviewComment.trim(),
        order_id: targetOrderId,
        userName: user?.name || 'Khách hàng FoodFast',
        userAvatar: user?.avatar || '',
        criteria: reviewCriteria,
        images: reviewImages,
        purchasedItem: targetPurchasedItem
      });

      if (res.data?.success) {
        if (res.data.newCoinsBalance !== undefined) {
          updateUserProfile({ coins: res.data.newCoinsBalance });
        } else if (user) {
          updateUserProfile({ coins: (user.coins || 0) + 1000 });
        }

        if (reviewRating === 5) {
          setReviewReward({
            type: 'FIVE_STAR',
            title: '🎉 Nhận 1.000 Xu & Voucher Tri Ân 10% (THANKYOU)!',
            message: 'Đã cộng 1.000 Xu FoodFast vào tài khoản của bạn và tặng thêm voucher tri ân giảm 10% cho đơn sau!'
          });
        } else if (reviewRating <= 2) {
          setReviewReward({
            type: 'SORRY',
            title: '🎁 Nhận 1.000 Xu & Voucher Đền Bù 20% (SORRY)!',
            message: 'Đã cộng 1.000 Xu FoodFast vào tài khoản của bạn và tặng thêm voucher đền bù 20% cho đơn kế tiếp!'
          });
        } else {
          setReviewReward({
            type: 'NORMAL',
            title: '✨ Nhận 1.000 Xu FoodFast Thành Công!',
            message: 'Cảm ơn bạn đã đóng góp đánh giá. 1.000 Xu đã được lưu vào ví để giảm trừ vào đơn hàng tiếp theo.'
          });
        }

        setReviewComment('');
        fetchReviews({ silent: true });
        fetchDetail({ silent: true });
        publishRealtimeSignal('review', { storeId: id, rating: Number(reviewRating) });
      } else {
        setReviewError(res.data?.message || 'Không thể gửi đánh giá.');
      }
    } catch (err) {
      setReviewError(err.response?.data?.message || 'Lỗi gửi đánh giá. Vui lòng thử lại.');
    } finally {
      setSubmittingReview(false);
    }
  };

  const [customizingDish, setCustomizingDish] = useState(null);
  const [isCartDrawerOpen, setIsCartDrawerOpen] = useState(false);

  const handleOpenCustomization = (item) => {
    setCustomizingDish(item);
  };

  const handleConfirmCustomization = (customizedItem) => {
    const success = addToCart(customizedItem, restaurant);
    if (success) {
      const itemId = customizedItem._id || customizedItem.menuItemId || customizedItem.name;
      setAddedItemIds((prev) => [...prev, itemId]);
      setTimeout(() => {
        setAddedItemIds((prev) => prev.filter((id) => id !== itemId));
      }, 1200);
    }
  };

  const handleAdd = (item) => {
    if (!storeStatus.isOpenNow) {
      alert(storeStatus.detail || 'Quán hiện đang đóng cửa hoặc tạm ngưng nhận đơn.');
      return;
    }
    // Nếu món có cấu hình tùy chọn (Size, sốt, topping do quán đặt) -> mở Modal tùy chọn
    if (hasDishCustomization(item, restaurant?.toppingGroups || [])) {
      handleOpenCustomization(item);
    } else {
      // Món chỉ có 1 size chuẩn, không topping -> thêm ngay vào giỏ hàng
      const directItem = {
        ...item,
        menuItemId: item._id || item.menuItemId || item.name,
        name: item.name,
        price: Number(item.price) || 0,
        basePrice: Number(item.price) || 0,
        quantity: 1,
        selectedSize: null,
        selectedToppings: [],
        options: {},
        note: '',
        cartItemId: `${item._id || item.name}_std`
      };
      const success = addToCart(directItem, restaurant);
      if (success) {
        const itemId = item._id || item.menuItemId || item.name;
        setAddedItemIds((prev) => [...prev, itemId]);
        setTimeout(() => {
          setAddedItemIds((prev) => prev.filter((id) => id !== itemId));
        }, 1200);
      }
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-8 space-y-6 animate-pulse">
        <div className="h-48 bg-gray-200 dark:bg-[#26211c] rounded-3xl" />
        <div className="h-8 bg-gray-200 dark:bg-[#26211c] rounded w-1/3" />
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 bg-gray-100 dark:bg-[#1e1a16] rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !restaurant) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center space-y-4">
        <AlertCircle className="w-12 h-12 text-red-500 mx-auto" />
        <h2 className="text-xl font-bold text-gray-900 dark:text-[#ede6d8]">{error || 'Không tìm thấy thông tin quán'}</h2>
        <Link
          to="/"
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-orange-600 dark:text-orange-300 bg-orange-50 dark:bg-orange-950/50 rounded-xl hover:bg-orange-100 dark:hover:bg-orange-950/70 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" /> Quay lại trang chủ
        </Link>
      </div>
    );
  }

  const heroBannerImage = restaurant.coverImage || restaurant.image;
  const minOrderDisplay =
    restaurant.min_order_value === 0
      ? 'Không yêu cầu tối thiểu'
      : typeof restaurant.min_order_value === 'number' && restaurant.min_order_value > 0
      ? `Tối thiểu ${restaurant.min_order_value.toLocaleString('vi-VN')}đ`
      : null;

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 pb-28 space-y-6">
      {/* Back button */}
      <Link
        to="/"
        className="inline-flex items-center gap-2 text-sm font-semibold text-[#2b2721]/60 dark:text-[#ede6d8]/60 hover:text-[#9a6a3e] dark:hover:text-[#e5b887] transition-colors"
      >
        <ArrowLeft className="w-4 h-4" /> Danh sách nhà hàng
      </Link>

      {/* Restaurant Header Banner */}
      <div className="rounded-3xl sketch-panel overflow-hidden">
        {heroBannerImage && (
          <div className="h-52 sm:h-64 w-full relative">
            <img
              src={heroBannerImage}
              alt={restaurant.name}
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-transparent" />
            <div className="absolute bottom-4 left-4 right-4 sm:left-6 sm:right-6 text-white flex items-end gap-3.5">
              {restaurant.image && (
                <img
                  src={restaurant.image}
                  alt={`Logo ${restaurant.name}`}
                  className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl object-cover border-2 border-white/85 shadow-lg shrink-0 bg-black/20"
                />
              )}
              <div className="min-w-0 flex-1">
                <h1 className="sketch-title !text-white text-2xl sm:text-4xl font-bold drop-shadow-md leading-tight break-words">
                  {restaurant.name}
                </h1>
                <p className="text-xs sm:text-sm text-gray-200 flex items-center gap-1.5 mt-1">
                  <MapPin className="w-4 h-4 text-orange-400 shrink-0" />
                  <span className="truncate sm:whitespace-normal">{restaurant.address}</span>
                </p>
              </div>
            </div>
            {/* Nút Thả tim lưu quán yêu thích (FoodFast Wishlist) */}
            <button
              onClick={handleToggleFavorite}
              className={`absolute top-4 right-4 px-3 py-2 rounded-2xl backdrop-blur-md transition-all shadow-md flex items-center gap-1.5 cursor-pointer ${
                isLiked
                  ? 'bg-red-500 text-white scale-105 shadow-red-500/30'
                  : 'bg-black/40 text-white hover:bg-black/60 hover:text-red-400'
              }`}
              title={isLiked ? 'Bỏ lưu yêu thích' : 'Lưu quán yêu thích'}
            >
              <Heart className={`w-4 h-4 ${isLiked ? 'fill-white text-white' : ''}`} />
              <span className="text-xs font-bold">{likeCount}</span>
            </button>
          </div>
        )}

        <div className="p-6 sm:p-8 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-2">
              {!heroBannerImage && (
                <div className="flex items-center justify-between gap-4">
                  <h1 className="text-2xl sm:text-3xl font-extrabold text-[#2b2721] dark:text-[#ede6d8]">{restaurant.name}</h1>
                  <button
                    onClick={handleToggleFavorite}
                    className={`px-3 py-1.5 rounded-xl border flex items-center gap-1.5 text-xs font-bold transition-all cursor-pointer ${
                      isLiked
                        ? 'bg-red-50 border-red-300 text-red-600'
                        : 'bg-gray-50 dark:bg-[#25201a] border-gray-200 dark:border-[rgba(240,234,224,0.12)] text-gray-600 dark:text-[#ede6d8]/70 hover:text-red-500'
                    }`}
                  >
                    <Heart className={`w-3.5 h-3.5 ${isLiked ? 'fill-red-500 text-red-500' : ''}`} />
                    <span>{likeCount}</span>
                  </button>
                </div>
              )}
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                    storeStatus.badgeTone === 'open'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/50'
                      : storeStatus.badgeTone === 'busy'
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/50'
                      : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/50'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      storeStatus.badgeTone === 'open'
                        ? 'bg-emerald-500 animate-pulse'
                        : storeStatus.badgeTone === 'busy'
                        ? 'bg-amber-500'
                        : 'bg-red-500'
                    }`}
                  />
                  {storeStatus.label}
                </span>

                <button
                  type="button"
                  onClick={() => setShowWeeklyHours((prev) => !prev)}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#f2ece1] dark:bg-[#2b2520] text-[#5c5044] dark:text-[#ede6d8]/85 border border-[rgba(154,106,62,0.22)] hover:border-[#9a6a3e]/60 transition-colors cursor-pointer"
                  title="Xem giờ mở cửa cả tuần"
                >
                  <Clock className="w-3 h-3 text-[#9a6a3e] dark:text-[#e5b887]" />
                  <span>Hôm nay: {storeStatus.todayHoursText}</span>
                  {showWeeklyHours ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                </button>

                {dataSource && (
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                      dataSource === 'cache'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/50'
                        : 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/50'
                    }`}
                  >
                    <Zap className="w-3 h-3" />
                    {dataSource === 'cache' ? 'Redis Cached' : 'Live Atlas DB'}
                  </span>
                )}
              </div>
              {!heroBannerImage && (
                <div className="flex items-center gap-2 text-sm text-[#2b2721]/60 dark:text-[#ede6d8]/60">
                  <MapPin className="w-4 h-4 text-orange-500 shrink-0" />
                  <span>{restaurant.address}</span>
                </div>
              )}
              {restaurant.description && (
                <p className="text-xs sm:text-sm text-[#2b2721]/80 dark:text-[#ede6d8]/80 leading-relaxed max-w-2xl">
                  {restaurant.description}
                </p>
              )}
              <div className="flex items-center gap-3 flex-wrap text-xs text-[#2b2721]/70 dark:text-[#ede6d8]/70">
                {restaurant.phone && (
                  <div className="inline-flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-orange-500 shrink-0" />
                    <span className="font-semibold">{restaurant.phone}</span>
                    {restaurant.phoneVerified && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/50 px-1.5 py-0.5 rounded-full">
                        <ShieldCheck className="w-3 h-3" /> Đã xác minh
                      </span>
                    )}
                  </div>
                )}
                {restaurant.premisesType && PREMISES_LABELS[restaurant.premisesType] && (
                  <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#f7f4ee] dark:bg-[#26211c] border border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.12)]">
                    <Store className="w-3 h-3 text-[#9a6a3e] dark:text-[#e5b887]" />
                    <span>{PREMISES_LABELS[restaurant.premisesType]}</span>
                  </div>
                )}
                {restaurant.parkingFee && (
                  <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#f7f4ee] dark:bg-[#26211c] border border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.12)]">
                    <span>Gửi xe: <strong>{restaurant.parkingFee}</strong></span>
                  </div>
                )}
                {minOrderDisplay && (
                  <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#f7f4ee] dark:bg-[#26211c] border border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.12)]">
                    <Tag className="w-3 h-3 text-orange-500" />
                    <span>{minOrderDisplay}</span>
                  </div>
                )}
              </div>
              {restaurant.pickupNote && (
                <p className="text-[11px] text-[#7d7165] dark:text-[#ede6d8]/65 bg-[#f7f4ee]/80 dark:bg-[#26211c]/80 border border-[rgba(43,39,33,0.08)] dark:border-[rgba(240,234,224,0.1)] px-2.5 py-1.5 rounded-xl inline-block">
                  Chỉ dẫn mặt bằng: {restaurant.pickupNote}
                </p>
              )}
              {(restaurant.cuisineTypes?.length > 0 || restaurant.serviceTypes?.length > 0) && (
                <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                  {[...(restaurant.cuisineTypes || []), ...(restaurant.serviceTypes || [])]
                    .filter((t, idx, arr) => t && arr.indexOf(t) === idx)
                    .slice(0, 6)
                    .map((tag) => (
                      <span
                        key={tag}
                        className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#f2ece1]/80 dark:bg-[#2b2520] text-[#5c5044] dark:text-[#ede6d8]/80 border border-[rgba(154,106,62,0.15)] dark:border-[rgba(240,234,224,0.1)]"
                      >
                        {tag}
                      </span>
                    ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap self-start">
              <button
                type="button"
                onClick={handleCreateGroupOrder}
                disabled={creatingGroup || !storeStatus.isOpenNow}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-2xl bg-gradient-to-r from-[#EE4D2D] to-orange-500 hover:from-[#dc3f1f] hover:to-[#ea580c] text-white font-bold text-xs shadow-md shadow-[#EE4D2D]/20 active:scale-95 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                title={storeStatus.isOpenNow ? 'Tạo phòng đặt đơn nhóm và chia sẻ link cho bạn bè cùng đặt' : 'Quán hiện đang đóng cửa hoặc tạm bận'}
              >
                <Users className="w-3.5 h-3.5" />
                <span>{creatingGroup ? 'Đang tạo phòng...' : 'Lập kèo ăn trưa'}</span>
              </button>

              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/50 font-bold text-sm shrink-0">
                <Star className="w-4 h-4 fill-amber-500 text-amber-500" />
                {reviews.length > 0
                  ? `${(reviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / reviews.length).toFixed(1)} / 5.0 (${reviews.length})`
                  : restaurant.rating > 0
                  ? `${Number(restaurant.rating).toFixed(1)} / 5.0`
                  : 'Chưa có đánh giá'}
              </div>
            </div>
          </div>

          {/* Khoảng cách & Thời gian giao hàng thực tế (OSRM Routing) */}
          <div className="pt-3 border-t border-[rgba(43,39,33,0.08)] dark:border-[rgba(240,234,224,0.08)] flex items-center justify-between flex-wrap gap-3">
            <DeliveryBadge store={restaurant} userCoord={userCoord} variant="detail" />
            <button
              type="button"
              onClick={() => setIsAddressModalOpen(true)}
              className="text-xs font-bold text-orange-600 dark:text-orange-400 hover:text-orange-700 dark:hover:text-orange-300 hover:underline px-2.5 py-1 bg-orange-50 dark:bg-orange-950/40 rounded-lg transition-colors cursor-pointer"
            >
              Đổi vị trí ({userCoord?.shortAddress || 'TP.HCM'})
            </button>
          </div>

          {!storeStatus.isOpenNow && (
            <div className="p-3 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300 text-xs font-medium flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>
                <strong>{storeStatus.label}:</strong> {storeStatus.detail || 'Hiện chưa thể đặt món tại quán này.'}
              </span>
            </div>
          )}

          {showWeeklyHours && (
            <div className="p-4 rounded-2xl bg-[#f7f4ee] dark:bg-[#221d18] border border-[rgba(154,106,62,0.2)] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#2b2721] dark:text-[#ede6d8] flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-[#9a6a3e] dark:text-[#e5b887]" />
                  Lịch đóng / mở cửa hàng tuần
                </span>
                <span className="text-[11px] text-[#7d7165] dark:text-slate-400">Giờ Việt Nam (GMT+7)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                {storeStatus.weeklyRows.map((row) => (
                  <div
                    key={row.key}
                    className={`flex items-center justify-between px-3 py-1.5 rounded-xl border ${
                      row.isToday
                        ? 'bg-orange-50 dark:bg-orange-950/30 border-orange-300 dark:border-orange-800/60 font-bold text-[#2b2721] dark:text-white'
                        : 'bg-white/70 dark:bg-[#1c1814] border-[rgba(43,39,33,0.08)] dark:border-slate-800 text-[#5c5044] dark:text-slate-300'
                    }`}
                  >
                    <span>
                      {row.label}
                      {row.isToday ? ' (Hôm nay)' : ''}
                    </span>
                    <span className={row.isOpen ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                      {row.hoursText}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Menu Section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-[#2b2721] dark:text-[#ede6d8]">
            Thực đơn món ăn ({restaurant.menuItems?.length || 0})
          </h2>
          <span className="text-xs font-medium text-[#2b2721]/60 dark:text-[#ede6d8]/60">Chọn món yêu thích vào giỏ</span>
        </div>

        {/* Thanh danh mục Sticky phong cách FoodFast */}
        {categoriesList.length > 0 && (
          <div className="sticky top-14 sm:top-16 z-20 bg-[#f7f4ee]/[0.98] dark:bg-[#1c1916]/[0.98] py-2 px-1 border-b border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] flex items-center gap-2 overflow-x-auto scrollbar-none shadow-xs rounded-2xl transition-colors">
            <button
              type="button"
              onClick={() => setActiveCategoryTab('ALL')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all shrink-0 cursor-pointer ${
                activeCategoryTab === 'ALL'
                  ? 'bg-[#9a6a3e] text-white shadow-sm'
                  : 'bg-[#fffdfa] dark:bg-[#25201a] text-[#2b2721] dark:text-[#ede6d8] hover:bg-[#f2ece1] dark:hover:bg-[#2e2820] border border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.12)]'
              }`}
            >
              Tất cả ({restaurant.menuItems?.length || 0})
            </button>
            {categoriesList.map((cat) => {
              const catId = cat.id || cat._id || cat.name;
              return (
                <button
                  key={catId}
                  type="button"
                  onClick={() => setActiveCategoryTab(catId)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all shrink-0 cursor-pointer ${
                    activeCategoryTab === catId
                      ? 'bg-[#9a6a3e] text-white shadow-sm'
                      : 'bg-[#fffdfa] dark:bg-[#25201a] text-[#2b2721] dark:text-[#ede6d8] hover:bg-[#f2ece1] dark:hover:bg-[#2e2820] border border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.12)]'
                  }`}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>
        )}

        {filteredMenuItems.length === 0 ? (
          <div className="p-8 text-center sketch-panel rounded-2xl text-[#2b2721]/50">
            Không có món ăn nào trong danh mục này.
          </div>
        ) : (
          <div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {paginatedMenuItems.map((item, idx) => {
              const itemId = item._id || item.menuItemId || `${item.name}-${idx}`;
              const isAdded = addedItemIds.includes(itemId);
              const dishQty = getDishTotalQuantity(itemId, item.name, restaurant?._id || id);

              return (
                <div
                  key={itemId}
                  className="sketch-card rounded-2xl p-4 hover:border-[#9a6a3e]/60 transition-all flex flex-col justify-between space-y-3"
                >
                  <div className="flex gap-3">
                    {item.image && (
                      <img
                        src={item.image}
                        alt={item.name}
                        className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl object-cover shrink-0"
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                          e.currentTarget.src = '/dishes/res3-1725269549453.jpg';
                        }}
                      />
                    )}
                    <div className="space-y-1 flex-1">
                      <div className="flex justify-between items-start gap-2">
                        <h3 className="font-bold text-[#2b2721] dark:text-[#ede6d8] text-sm sm:text-base leading-snug">{item.name}</h3>
                      </div>
                      <p className="font-black text-orange-600 dark:text-orange-400 text-sm">
                        {Number(item.price).toLocaleString('vi-VN')} đ
                      </p>
                      {item.description && (
                        <p className="text-xs text-[#2b2721]/60 dark:text-[#ede6d8]/60 line-clamp-2">{item.description}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-[rgba(43,39,33,0.08)] dark:border-[rgba(240,234,224,0.08)]">
                    <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">Sẵn sàng phục vụ</span>

                    {dishQty > 0 ? (
                      <div className="flex items-center gap-2 bg-orange-50 dark:bg-orange-950/40 px-2 py-1 rounded-xl border border-orange-200 dark:border-orange-800/50">
                        <button
                          type="button"
                          onClick={() => handleDecrement(item)}
                          className="w-7 h-7 rounded-lg bg-white dark:bg-[#26211c] text-orange-600 dark:text-orange-400 shadow-xs hover:bg-orange-100 dark:hover:bg-[#342b23] flex items-center justify-center transition-colors font-bold cursor-pointer"
                          title="Giảm món / Chọn biến thể để giảm"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-5 text-center font-black text-xs text-orange-600 dark:text-orange-400">{dishQty}</span>
                        <button
                          type="button"
                          onClick={() => handleAdd(item)}
                          className="w-7 h-7 rounded-lg bg-orange-600 text-white shadow-xs hover:bg-orange-700 flex items-center justify-center transition-colors font-bold cursor-pointer"
                          title="Thêm món"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => handleAdd(item)}
                        disabled={!storeStatus.isOpenNow}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
                          !storeStatus.isOpenNow
                            ? 'bg-gray-100 dark:bg-stone-800 text-gray-400 dark:text-stone-500 cursor-not-allowed'
                            : isAdded
                            ? 'bg-emerald-600 text-white scale-105 cursor-pointer'
                            : 'bg-orange-500/10 dark:bg-orange-500/20 text-orange-600 dark:text-orange-400 hover:bg-orange-600 dark:hover:bg-orange-500 hover:text-white dark:hover:text-white cursor-pointer'
                        }`}
                      >
                        {!storeStatus.isOpenNow ? (
                          <span>{storeStatus.badgeTone === 'busy' ? 'Quán đang bận' : 'Đã đóng cửa'}</span>
                        ) : isAdded ? (
                          <>
                            <Check className="w-3.5 h-3.5" /> Đã thêm
                          </>
                        ) : hasDishCustomization(item, restaurant?.toppingGroups || []) ? (
                          <>
                            <Plus className="w-3.5 h-3.5" /> Tùy chọn & Thêm
                          </>
                        ) : (
                          <>
                            <Plus className="w-3.5 h-3.5" /> Thêm vào giỏ
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            </div>

            {/* Phân trang danh sách món ăn */}
            <Pagination
              currentPage={menuPage}
              totalPages={Math.ceil(filteredMenuItems.length / MENU_PAGE_SIZE) || 1}
              totalItems={filteredMenuItems.length}
              pageSize={MENU_PAGE_SIZE}
              itemLabel="món ăn"
              theme="light"
              onPageChange={(p) => setMenuPage(p)}
              className="mt-4"
            />
          </div>
        )}
      </div>

      {/* ===================================================================== */}
      {/* 5. ĐÁNH GIÁ SHOP / QUÁN ĂN (CHUẨN SHOPEE STYLE DỰA THEO HÌNH ẢNH) */}
      {/* ===================================================================== */}
      <div className="sketch-panel rounded-3xl p-6 sm:p-8 space-y-6">
        {/* Header Phân vùng */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] pb-4">
          <div className="space-y-1">
            <h2 className="sketch-title text-2xl sm:text-3xl font-bold text-[#2b2721] dark:text-[#ede6d8] flex items-center gap-2">
              <span>Đánh giá Shop</span>
            </h2>
            <p className="text-xs text-[#2b2721]/60 dark:text-[#ede6d8]/60">
              Đánh giá từ khách hàng đã trải nghiệm và nhận món thực tế tại quán
            </p>
          </div>

          <button
            onClick={handleOpenReviewModal}
            className="px-4 py-2.5 rounded-xl bg-[#EE4D2D] hover:bg-[#d73f21] text-white font-bold text-xs sm:text-sm shadow-md shadow-red-500/20 transition-all flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
          >
            <Star className="w-4 h-4 fill-white" />
            <span>Viết đánh giá & nhận 1.000 Xu</span>
          </button>
        </div>

        {/* Khung Tóm Tắt Điểm Số & Dãy Bộ Lọc (Shopee Summary Box trong ảnh) */}
        {(() => {
          const totalRealReviews = reviewsSummary.totalReviews || reviews.length || 0;
          const displayRating =
            (reviewsSummary.totalReviews || 0) > 0
              ? Number(reviewsSummary.avgRating || 0)
              : Number(restaurant?.rating || 0);
          const hasRealRating = totalRealReviews > 0 || displayRating > 0;
          const filledStars = hasRealRating ? Math.round(displayRating) : 0;

          return (
        <div className="bg-[#fffbf8] dark:bg-[#221c17] border border-[#f53d2d]/20 dark:border-[#f53d2d]/30 rounded-2xl p-5 sm:p-6 flex flex-col md:flex-row items-center gap-6 shadow-xs">
          {/* Cột Trái: Điểm số thật từ đánh giá khách hàng */}
          <div className="flex flex-col items-center justify-center text-center shrink-0 min-w-[170px] border-b md:border-b-0 md:border-r border-orange-100/80 dark:border-orange-950/60 pb-4 md:pb-0 md:pr-6">
            <div className={`flex items-baseline gap-1.5 ${hasRealRating ? 'text-[#EE4D2D]' : 'text-gray-400 dark:text-[#ede6d8]/50'}`}>
              <span className="text-4xl sm:text-5xl font-black tracking-tight">
                {hasRealRating ? displayRating.toFixed(1) : '0.0'}
              </span>
              <span className={`text-base sm:text-lg font-bold ${hasRealRating ? 'text-[#EE4D2D]/90' : 'text-gray-400 dark:text-[#ede6d8]/45'}`}>trên 5</span>
            </div>
            <div className="flex items-center gap-1 mt-2">
              {[1, 2, 3, 4, 5].map((s) => (
                <Star
                  key={s}
                  className={`w-5 h-5 ${
                    s <= filledStars
                      ? 'fill-[#EE4D2D] text-[#EE4D2D]'
                      : 'fill-gray-200 dark:fill-stone-700 text-gray-200 dark:text-stone-700'
                  }`}
                />
              ))}
            </div>
            <span className="text-xs text-gray-400 dark:text-[#ede6d8]/60 mt-1.5">
              {totalRealReviews > 0 ? `(${totalRealReviews} lượt đánh giá)` : '(Chưa có đánh giá)'}
            </span>
          </div>

          {/* Cột Phải: Dãy nút filter theo tab (Tất Cả, 5 Sao, 4 Sao, ..., Có Hình Ảnh, Có Bình Luận) */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 flex-1">
            <button
              onClick={() => handleFilterChange('all')}
              className={`px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all border cursor-pointer ${
                reviewFilter === 'all'
                  ? 'bg-white dark:bg-[#342b23] border-[#EE4D2D] text-[#EE4D2D] shadow-xs'
                  : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-[rgba(240,234,224,0.12)] text-gray-700 dark:text-[#ede6d8]/80 hover:border-orange-300 dark:hover:border-orange-500/50'
              }`}
            >
              Tất Cả
            </button>
            <button
              onClick={() => handleFilterChange('5')}
              className={`px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all border cursor-pointer ${
                reviewFilter === '5'
                  ? 'bg-white dark:bg-[#342b23] border-[#EE4D2D] text-[#EE4D2D] shadow-xs'
                  : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-[rgba(240,234,224,0.12)] text-gray-700 dark:text-[#ede6d8]/80 hover:border-orange-300 dark:hover:border-orange-500/50'
              }`}
            >
              5 Sao ({reviewsSummary.starCounts?.[5] || 0})
            </button>
            <button
              onClick={() => handleFilterChange('4')}
              className={`px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all border cursor-pointer ${
                reviewFilter === '4'
                  ? 'bg-white dark:bg-[#342b23] border-[#EE4D2D] text-[#EE4D2D] shadow-xs'
                  : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-[rgba(240,234,224,0.12)] text-gray-700 dark:text-[#ede6d8]/80 hover:border-orange-300 dark:hover:border-orange-500/50'
              }`}
            >
              4 Sao ({reviewsSummary.starCounts?.[4] || 0})
            </button>
            <button
              onClick={() => handleFilterChange('3')}
              className={`px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all border cursor-pointer ${
                reviewFilter === '3'
                  ? 'bg-white dark:bg-[#342b23] border-[#EE4D2D] text-[#EE4D2D] shadow-xs'
                  : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-[rgba(240,234,224,0.12)] text-gray-700 dark:text-[#ede6d8]/80 hover:border-orange-300 dark:hover:border-orange-500/50'
              }`}
            >
              3 Sao ({reviewsSummary.starCounts?.[3] || 0})
            </button>
            <button
              onClick={() => handleFilterChange('2')}
              className={`px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all border cursor-pointer ${
                reviewFilter === '2'
                  ? 'bg-white dark:bg-[#342b23] border-[#EE4D2D] text-[#EE4D2D] shadow-xs'
                  : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-[rgba(240,234,224,0.12)] text-gray-700 dark:text-[#ede6d8]/80 hover:border-orange-300 dark:hover:border-orange-500/50'
              }`}
            >
              2 Sao ({reviewsSummary.starCounts?.[2] || 0})
            </button>
            <button
              onClick={() => handleFilterChange('1')}
              className={`px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all border cursor-pointer ${
                reviewFilter === '1'
                  ? 'bg-white dark:bg-[#342b23] border-[#EE4D2D] text-[#EE4D2D] shadow-xs'
                  : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-[rgba(240,234,224,0.12)] text-gray-700 dark:text-[#ede6d8]/80 hover:border-orange-300 dark:hover:border-orange-500/50'
              }`}
            >
              1 Sao ({reviewsSummary.starCounts?.[1] || 0})
            </button>
            <button
              onClick={() => handleFilterChange('with_photos')}
              className={`px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all border cursor-pointer ${
                reviewFilter === 'with_photos'
                  ? 'bg-white dark:bg-[#342b23] border-[#EE4D2D] text-[#EE4D2D] shadow-xs'
                  : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-[rgba(240,234,224,0.12)] text-gray-700 dark:text-[#ede6d8]/80 hover:border-orange-300 dark:hover:border-orange-500/50'
              }`}
            >
              Có Hình Ảnh ({reviewsSummary.withPhotosCount || 0})
            </button>
            <button
              onClick={() => handleFilterChange('with_comments')}
              className={`px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all border cursor-pointer ${
                reviewFilter === 'with_comments'
                  ? 'bg-white dark:bg-[#342b23] border-[#EE4D2D] text-[#EE4D2D] shadow-xs'
                  : 'bg-white dark:bg-[#1a1714] border-gray-200 dark:border-[rgba(240,234,224,0.12)] text-gray-700 dark:text-[#ede6d8]/80 hover:border-orange-300 dark:hover:border-orange-500/50'
              }`}
            >
              Có Bình Luận ({reviewsSummary.withCommentsCount || 0})
            </button>
          </div>
        </div>
          );
        })()}

        {/* Danh Sách Đánh Giá Khách Hàng */}
        {reviewsLoading ? (
          <div className="space-y-4 animate-pulse">
            {[1, 2].map((i) => (
              <div
                key={i}
                className="p-4 bg-gray-50 dark:bg-[#201c18] border border-gray-100 dark:border-[rgba(240,234,224,0.08)] rounded-2xl space-y-2.5"
              >
                <div className="h-4 bg-gray-200 dark:bg-[#332c25] rounded w-1/4" />
                <div className="h-3 bg-gray-200 dark:bg-[#2a241e] rounded w-3/4" />
              </div>
            ))}
          </div>
        ) : reviews.length === 0 ? (
          <div className="p-10 text-center bg-gray-50/70 dark:bg-[#201c18] rounded-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)] space-y-2">
            <p className="text-sm font-bold text-gray-700 dark:text-[#ede6d8]">Chưa có đánh giá nào phù hợp với bộ lọc.</p>
            <p className="text-xs text-gray-400 dark:text-[#ede6d8]/50">
              Hãy là người đầu tiên trải nghiệm món ăn và để lại cảm nhận của bạn để nhận 1.000 Xu FoodFast!
            </p>
          </div>
        ) : (
          <div className="divide-y divide-gray-100 dark:divide-[rgba(240,234,224,0.08)]">
            {paginatedReviews.map((rev) => (
              <div key={rev._id} className="py-6 space-y-3 first:pt-2 last:pb-2">
                {/* 1. Header Khách hàng: Avatar + Username + 5 Sao + Meta row */}
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-full bg-gray-100 dark:bg-[#2a241e] border border-gray-200 dark:border-[rgba(240,234,224,0.12)] overflow-hidden shrink-0 flex items-center justify-center text-gray-400 shadow-2xs">
                    {rev.userAvatar ? (
                      <img src={rev.userAvatar} alt={rev.userName} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                    ) : (
                      <User className="w-5 h-5 text-gray-400 dark:text-gray-500" />
                    )}
                  </div>

                  <div className="flex-1 space-y-1">
                    {/* Tên khách hàng */}
                    <p className="text-xs sm:text-sm font-medium text-gray-900 dark:text-[#ede6d8]">
                      {rev.userName || (rev.user_id ? `d***${String(rev.user_id).slice(-4)}` : 'Khách hàng FoodFast')}
                    </p>

                    {/* 5 ngôi sao đỏ/cam chuẩn Shopee */}
                    <div className="flex items-center gap-0.5">
                      {[1, 2, 3, 4, 5].map((s) => (
                        <Star
                          key={s}
                          className={`w-3.5 h-3.5 ${
                            s <= rev.rating ? 'fill-[#EE4D2D] text-[#EE4D2D]' : 'fill-gray-200 dark:fill-stone-700 text-gray-200 dark:text-stone-700'
                          }`}
                        />
                      ))}
                    </div>

                    {/* Meta row: Thời gian | Phân loại hàng */}
                    <div className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50 flex flex-wrap items-center gap-2">
                      <span>
                        {rev.created_at || rev.createdAt
                          ? new Date(rev.created_at || rev.createdAt).toISOString().replace('T', ' ').slice(0, 16)
                          : 'Vừa xong'}
                      </span>
                      <span>|</span>
                      <span>
                        Phân loại hàng: {rev.purchasedItem?.options || rev.purchasedItem?.name || 'Món ăn đặc sản'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 2. Tiêu chí chi tiết (Hương vị, Đóng gói, Thời gian giao - như trong ảnh) */}
                {rev.criteria && (
                  <div className="space-y-1 text-xs text-gray-600 dark:text-[#ede6d8]/70 pl-13 font-normal">
                    {rev.criteria.taste && (
                      <p>
                        <span className="text-gray-400 dark:text-[#ede6d8]/40">Hương vị món ăn:</span>{' '}
                        <span className="text-gray-800 dark:text-[#ede6d8] font-medium">{rev.criteria.taste}</span>
                      </p>
                    )}
                    {rev.criteria.packaging && (
                      <p>
                        <span className="text-gray-400 dark:text-[#ede6d8]/40">Đóng gói & nhiệt độ:</span>{' '}
                        <span className="text-gray-800 dark:text-[#ede6d8] font-medium">{rev.criteria.packaging}</span>
                      </p>
                    )}
                    {rev.criteria.deliverySpeed && (
                      <p>
                        <span className="text-gray-400 dark:text-[#ede6d8]/40">Thời gian giao & phục vụ:</span>{' '}
                        <span className="text-gray-800 dark:text-[#ede6d8] font-medium">{rev.criteria.deliverySpeed}</span>
                      </p>
                    )}
                  </div>
                )}

                {/* 3. Nội dung nhận xét bình luận */}
                {rev.comment && (
                  <p className="text-xs sm:text-sm text-gray-800 dark:text-[#ede6d8] pl-13 leading-relaxed whitespace-pre-line">
                    {rev.comment}
                  </p>
                )}

                {/* 4. Album hình ảnh đính kèm do khách tải lên (thumbnails vuông click phóng to) */}
                {Array.isArray(rev.images) && rev.images.length > 0 && (
                  <div className="flex flex-wrap gap-2 pl-13 pt-1">
                    {rev.images.map((imgUrl, idx) => (
                      <div
                        key={idx}
                        onClick={() => setLightboxImage(imgUrl)}
                        className="w-18 h-18 sm:w-20 sm:h-20 rounded-lg overflow-hidden border border-gray-200 dark:border-[rgba(240,234,224,0.14)] hover:border-[#EE4D2D] cursor-pointer shadow-2xs group relative transition-all"
                        title="Bấm để xem ảnh phóng to"
                      >
                        <img
                          src={imgUrl}
                          alt={`Ảnh đánh giá ${idx + 1}`}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                        />
                      </div>
                    ))}
                  </div>
                )}

                {/* 5. Thẻ món ăn đã mua (Purchased Item Card - như ảnh Shopee) */}
                {rev.purchasedItem?.name && (
                  <div className="ml-13 bg-gray-50/90 dark:bg-[#201c18] border border-gray-200/80 dark:border-[rgba(240,234,224,0.14)] rounded-xl p-2.5 flex items-center gap-3 w-fit max-w-md">
                    {rev.purchasedItem.image ? (
                      <img
                        src={rev.purchasedItem.image}
                        alt={rev.purchasedItem.name}
                        loading="lazy"
                        decoding="async"
                        className="w-12 h-12 rounded-lg object-cover border border-gray-200 dark:border-stone-700 shrink-0"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-lg bg-orange-100 dark:bg-orange-950/40 flex items-center justify-center text-orange-600 dark:text-orange-400 shrink-0">
                        <UtensilsCrossed className="w-6 h-6" />
                      </div>
                    )}
                    <div className="text-xs space-y-0.5">
                      <p className="font-semibold text-gray-800 dark:text-[#ede6d8] line-clamp-1">{rev.purchasedItem.name}</p>
                      {rev.purchasedItem.options && (
                        <p className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50">Phân loại hàng: {rev.purchasedItem.options}</p>
                      )}
                    </div>
                  </div>
                )}

                {/* 6. Phản hồi từ Người Bán / Chủ quán */}
                {rev.sellerReply?.comment && (
                  <div className="ml-13 bg-gray-50 dark:bg-[#201c18] border-l-2 border-[#EE4D2D] rounded-r-xl p-3 text-xs space-y-1">
                    <p className="font-bold text-gray-900 dark:text-[#ede6d8]">Phản Hồi Của Người Bán</p>
                    <p className="text-gray-600 dark:text-[#ede6d8]/70 leading-relaxed">{rev.sellerReply.comment}</p>
                  </div>
                )}

                {/* 7. Nút 👍 Hữu ích? */}
                <div className="flex items-center gap-4 pl-13 pt-1">
                  <button
                    onClick={() => handleToggleLikeReview(rev._id)}
                    className={`flex items-center gap-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      likedReviewIds.has(rev._id) ? 'text-[#EE4D2D] font-bold' : 'text-gray-400 dark:text-[#ede6d8]/50 hover:text-gray-600 dark:hover:text-[#ede6d8]'
                    }`}
                  >
                    <ThumbsUp className={`w-3.5 h-3.5 ${likedReviewIds.has(rev._id) ? 'fill-[#EE4D2D]' : ''}`} />
                    <span>Hữu ích?</span>
                    {(rev.likes || 0) > 0 && <span className="font-semibold">({rev.likes})</span>}
                  </button>
                </div>
              </div>
            ))}

            {/* Phân trang danh sách đánh giá */}
            <Pagination
              currentPage={reviewsPage}
              totalPages={Math.ceil(reviews.length / REVIEWS_PAGE_SIZE) || 1}
              totalItems={reviews.length}
              pageSize={REVIEWS_PAGE_SIZE}
              itemLabel="đánh giá"
              theme="light"
              onPageChange={(p) => setReviewsPage(p)}
              className="mt-4"
            />
          </div>
        )}
      </div>

      {/* Lightbox Xem Ảnh Phóng To (Shopee Style) */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 backdrop-blur-xs animate-fadeIn"
          onClick={() => setLightboxImage(null)}
        >
          <div className="relative max-w-2xl max-h-[90vh]">
            <img
              src={lightboxImage}
              alt="Ảnh đánh giá phóng to"
              className="max-w-full max-h-[85vh] rounded-2xl object-contain shadow-2xl"
            />
            <button
              onClick={() => setLightboxImage(null)}
              className="absolute -top-3 -right-3 w-8 h-8 rounded-full bg-white text-gray-800 flex items-center justify-center shadow-lg font-bold hover:bg-gray-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Modal Viết Đánh Giá Đơn Hàng Mới Chuẩn Shopee */}
      {isReviewModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
          <div className="relative w-full max-w-lg bg-white dark:bg-[#221e1a] rounded-3xl p-6 shadow-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.14)] space-y-4 max-h-[90vh] overflow-y-auto text-[#2b2721] dark:text-[#ede6d8]">
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-[rgba(240,234,224,0.12)] pb-3">
              <h3 className="font-extrabold text-base text-gray-900 dark:text-[#ede6d8] flex items-center gap-2">
                <Gift className="w-5 h-5 text-[#EE4D2D]" />
                Đánh giá quán & Nhận 1.000 Xu
              </h3>
              <button
                onClick={() => setIsReviewModalOpen(false)}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-[#ede6d8] rounded-full cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {reviewReward ? (
              <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/50 space-y-2 text-center">
                <p className="font-extrabold text-sm text-emerald-800 dark:text-emerald-300">{reviewReward.title}</p>
                <p className="text-xs text-emerald-700 dark:text-emerald-400 leading-relaxed">{reviewReward.message}</p>
                <div className="p-2 bg-white dark:bg-[#1a1714] rounded-xl border border-emerald-300 dark:border-emerald-700 font-mono text-xs font-bold text-emerald-800 dark:text-emerald-300">
                  {reviewReward.type === 'FIVE_STAR'
                    ? 'Mã áp dụng: THANKYOU (Giảm 10%)'
                    : reviewReward.type === 'SORRY'
                    ? 'Mã áp dụng: SORRY (Giảm 20%)'
                    : 'Đã ghi nhận!'}
                </div>
                <button
                  onClick={() => setIsReviewModalOpen(false)}
                  className="mt-2 w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold cursor-pointer"
                >
                  Đóng & Tiếp tục đặt món
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitReview} className="space-y-4">
                {/* Thẻ Món Ăn Đã Mua Trong Đơn Hàng */}
                {targetPurchasedItem?.name && (
                  <div className="bg-orange-50/70 dark:bg-orange-950/30 border border-orange-200/70 dark:border-orange-800/40 rounded-2xl p-3 flex items-center gap-3">
                    {targetPurchasedItem.image ? (
                      <img
                        src={targetPurchasedItem.image}
                        alt={targetPurchasedItem.name}
                        className="w-12 h-12 rounded-xl object-cover border border-orange-200 dark:border-stone-700 shrink-0"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-xl bg-orange-200 dark:bg-orange-900/60 text-orange-700 dark:text-orange-300 flex items-center justify-center shrink-0">
                        <UtensilsCrossed className="w-6 h-6" />
                      </div>
                    )}
                    <div className="text-xs space-y-0.5">
                      <p className="font-bold text-gray-900 dark:text-[#ede6d8]">{targetPurchasedItem.name}</p>
                      {targetPurchasedItem.options && (
                        <p className="text-[11px] text-gray-500 dark:text-[#ede6d8]/60">Phân loại: {targetPurchasedItem.options}</p>
                      )}
                    </div>
                  </div>
                )}

                {/* Chọn số sao (Đỏ/cam Shopee) */}
                <div className="space-y-1.5 text-center">
                  <label className="text-xs font-bold text-gray-700 dark:text-[#ede6d8]/90">Chất lượng món ăn & phục vụ:</label>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    {[1, 2, 3, 4, 5].map((num) => (
                      <button
                        key={num}
                        type="button"
                        onClick={() => setReviewRating(num)}
                        className="p-1 hover:scale-110 transition-transform cursor-pointer"
                      >
                        <Star
                          className={`w-7 h-7 ${
                            num <= reviewRating
                              ? 'fill-[#EE4D2D] text-[#EE4D2D]'
                              : 'fill-gray-200 dark:fill-stone-700 text-gray-200 dark:text-stone-700'
                          }`}
                        />
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] font-bold text-[#EE4D2D]">
                    {reviewRating === 5 && 'Tuyệt vời! (Tự động tặng mã THANKYOU giảm 10%)'}
                    {reviewRating === 4 && 'Rất ngon & hài lòng'}
                    {reviewRating === 3 && 'Bình thường'}
                    {reviewRating <= 2 && 'Chưa hài lòng (Tự động kích hoạt mã SORRY đền bù 20%)'}
                  </p>
                </div>

                {/* Chọn các tiêu chí cụ thể (Hương vị, Đóng gói, Tốc độ giao) */}
                <div className="space-y-3 bg-gray-50/70 dark:bg-[#1a1714] p-3.5 rounded-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.12)] text-xs">
                  {/* Tiêu chí 1: Hương vị */}
                  <div>
                    <span className="font-semibold text-gray-700 dark:text-[#ede6d8] block mb-1.5">Hương vị món ăn:</span>
                    <div className="flex flex-wrap gap-1.5">
                      {['Tuyệt vời', 'Rất ngon', 'Tạm ổn', 'Chưa hợp khẩu vị'].map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setReviewCriteria((p) => ({ ...p, taste: t }))}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer transition ${
                            reviewCriteria.taste === t
                              ? 'bg-[#EE4D2D] text-white border-[#EE4D2D]'
                              : 'bg-white dark:bg-[#26211c] text-gray-600 dark:text-[#ede6d8]/80 border-gray-200 dark:border-[rgba(240,234,224,0.14)] hover:border-gray-300 dark:hover:border-stone-600'
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Tiêu chí 2: Đóng gói & Nhiệt độ */}
                  <div>
                    <span className="font-semibold text-gray-700 dark:text-[#ede6d8] block mb-1.5">Đóng gói & nhiệt độ:</span>
                    <div className="flex flex-wrap gap-1.5">
                      {['Cẩn thận, sạch sẽ', 'Nóng hổi', 'Bình thường', 'Cần cải thiện'].map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setReviewCriteria((prev) => ({ ...prev, packaging: p }))}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer transition ${
                            reviewCriteria.packaging === p
                              ? 'bg-[#EE4D2D] text-white border-[#EE4D2D]'
                              : 'bg-white dark:bg-[#26211c] text-gray-600 dark:text-[#ede6d8]/80 border-gray-200 dark:border-[rgba(240,234,224,0.14)] hover:border-gray-300 dark:hover:border-stone-600'
                          }`}
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Tiêu chí 3: Tốc độ giao & chuẩn bị */}
                  <div>
                    <span className="font-semibold text-gray-700 dark:text-[#ede6d8] block mb-1.5">Thời gian giao & phục vụ:</span>
                    <div className="flex flex-wrap gap-1.5">
                      {['Giao siêu tốc', 'Đúng giờ', 'Hơi chậm'].map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => setReviewCriteria((prev) => ({ ...prev, deliverySpeed: d }))}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer transition ${
                            reviewCriteria.deliverySpeed === d
                              ? 'bg-[#EE4D2D] text-white border-[#EE4D2D]'
                              : 'bg-white dark:bg-[#26211c] text-gray-600 dark:text-[#ede6d8]/80 border-gray-200 dark:border-[rgba(240,234,224,0.14)] hover:border-gray-300 dark:hover:border-stone-600'
                          }`}
                        >
                          {d}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Nhập nhận xét */}
                <div className="space-y-1">
                  <label className="text-xs font-bold text-gray-700 dark:text-[#ede6d8]/90">Cảm nhận chi tiết:</label>
                  <textarea
                    rows={3}
                    value={reviewComment}
                    onChange={(e) => setReviewComment(e.target.value)}
                    placeholder="Hãy chia sẻ trải nghiệm chân thực của bạn về món ăn, hương vị và thái độ phục vụ..."
                    className="w-full p-3 text-xs sm:text-sm rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1a1714] text-gray-900 dark:text-[#ede6d8] placeholder:text-gray-400 dark:placeholder:text-[#ede6d8]/40 focus:outline-none focus:ring-2 focus:ring-[#EE4D2D]/20 focus:border-[#EE4D2D]"
                  />
                </div>

                {/* Tải lên hình ảnh chụp món ăn (Tối đa 5 ảnh) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-gray-700 dark:text-[#ede6d8] flex items-center gap-1.5">
                      <Camera className="w-3.5 h-3.5 text-[#EE4D2D]" />
                      Ảnh chụp món ăn ({reviewImages.length}/5)
                    </span>
                    <span className="text-gray-400 dark:text-[#ede6d8]/50 text-[11px]">Định dạng JPG, PNG</span>
                  </div>

                  {/* Preview danh sách ảnh & nút thêm ảnh */}
                  <div className="flex flex-wrap gap-2">
                    {reviewImages.map((img, idx) => (
                      <div key={idx} className="relative w-16 h-16 rounded-xl overflow-hidden border border-gray-200 dark:border-[rgba(240,234,224,0.14)] shadow-2xs group">
                        <img src={img} alt="review upload" className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => handleRemoveReviewImage(idx)}
                          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/60 text-white flex items-center justify-center opacity-80 hover:opacity-100 hover:bg-red-600 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}

                    {reviewImages.length < 5 && (
                      <button
                        type="button"
                        onClick={() => reviewFileInputRef.current?.click()}
                        disabled={uploadingReviewImg}
                        className="w-16 h-16 rounded-xl border-2 border-dashed border-gray-300 dark:border-stone-700 hover:border-[#EE4D2D] hover:bg-orange-50/30 dark:hover:bg-orange-950/20 flex flex-col items-center justify-center text-gray-400 dark:text-[#ede6d8]/60 hover:text-[#EE4D2D] cursor-pointer transition"
                      >
                        {uploadingReviewImg ? (
                          <div className="w-4 h-4 border-2 border-[#EE4D2D] border-t-transparent rounded-full animate-spin" />
                        ) : (
                          <>
                            <Upload className="w-4 h-4" />
                            <span className="text-[10px] font-bold mt-0.5">Thêm ảnh</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  <input
                    ref={reviewFileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={handleReviewImageUpload}
                  />
                </div>

                {reviewError && (
                  <p className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1 font-medium">
                    <AlertCircle className="w-3.5 h-3.5" />
                    <span>{reviewError}</span>
                  </p>
                )}

                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/50 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed flex items-center gap-2">
                  <Coins className="w-4 h-4 text-amber-500 fill-amber-400 shrink-0" />
                  <span>🎁 Đánh giá kèm hình ảnh chân thực nhận ngay <strong>1.000 Xu FoodFast</strong> tích lũy vào ví!</span>
                </div>

                <button
                  type="submit"
                  disabled={submittingReview}
                  className="w-full py-3 bg-[#EE4D2D] hover:bg-[#d73f21] disabled:opacity-50 text-white font-extrabold text-xs sm:text-sm rounded-xl shadow-lg shadow-red-500/30 transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  {submittingReview ? 'Đang gửi đánh giá...' : 'Hoàn Tất Đánh Giá (+1.000 Xu) →'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Floating Bottom Cart Bar + Corner Cart Button: Bấm vào Giỏ để xem chi tiết món & topping đã chọn */}
      {totalItems > 0 && (
        <div className="fixed bottom-18 md:bottom-4 left-3 right-3 sm:left-4 sm:right-4 max-w-4xl mx-auto z-40">
          <div className="bg-gradient-to-r from-gray-900 to-gray-800 text-white rounded-2xl p-3 sm:p-4 shadow-2xl flex items-center justify-between gap-2 border border-gray-700/50">
            <button
              type="button"
              onClick={() => setIsCartDrawerOpen(true)}
              className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 text-left group cursor-pointer"
              title="Bấm để xem chi tiết giỏ hàng & list topping đã chọn"
            >
              <div className="relative p-2 rounded-xl bg-orange-600 group-hover:bg-orange-500 text-white shrink-0 transition-colors">
                <ShoppingBag className="w-5 h-5" />
                <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 bg-white text-orange-600 text-xs font-bold rounded-full flex items-center justify-center">
                  {totalItems}
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-[11px] text-gray-300 font-medium truncate">
                  Giỏ hàng ({totalItems} món) • <span className="text-orange-400 underline">Xem topping & chi tiết</span>
                </p>
                <p className="text-base sm:text-lg font-extrabold text-white truncate">
                  {totalPrice.toLocaleString('vi-VN')} đ
                </p>
              </div>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsCartDrawerOpen(true)}
                className="px-3 py-2 sm:py-2.5 bg-white/10 hover:bg-white/20 text-white text-xs font-bold rounded-xl border border-white/15 transition-colors cursor-pointer"
              >
                Xem giỏ
              </button>
              <Link
                to="/checkout"
                className="px-3.5 sm:px-5 py-2 sm:py-2.5 bg-orange-600 hover:bg-orange-500 text-white text-xs sm:text-sm font-bold rounded-xl shadow-lg shadow-orange-600/30 transition-all text-center"
              >
                <span className="hidden sm:inline">Tiếp tục →</span>
                <span className="sm:hidden">Tiếp tục →</span>
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Modal chọn địa chỉ giao hàng phong cách FoodFast */}
      <AddressPickerModal
        isOpen={isAddressModalOpen}
        onClose={() => setIsAddressModalOpen(false)}
        currentLocation={userCoord}
        onSelectLocation={setManualLocation}
      />

      {/* Modal tùy biến món ăn chuẩn FoodFast (Size, Toppings, Mức ngọt/đá, Ghi chú quán) */}
      <DishCustomizationModal
        dish={customizingDish}
        storeToppingGroups={restaurant?.toppingGroups || []}
        isOpen={!!customizingDish}
        onClose={() => setCustomizingDish(null)}
        onConfirm={handleConfirmCustomization}
      />

      {/* Modal Giỏ hàng xem lại chi tiết danh sách món & topping đã chọn */}
      <CartDrawerModal
        isOpen={isCartDrawerOpen}
        onClose={() => setIsCartDrawerOpen(false)}
      />

      {/* Modal chỉnh sửa / giảm biến thể giỏ hàng phong cách FoodFast */}
      <UpdateVariantModal
        isOpen={Boolean(updatingDishVariants)}
        dish={updatingDishVariants?.dish}
        variants={
          updatingDishVariants
            ? getDishVariants(
                updatingDishVariants.dish._id || updatingDishVariants.dish.menuItemId || updatingDishVariants.dish.name,
                updatingDishVariants.dish.name,
                restaurant?._id || id
              )
            : []
        }
        onClose={() => setUpdatingDishVariants(null)}
        onUpdateQuantity={(cartItemId, delta) => {
          updateVariantQuantity(cartItemId, delta);
          setTimeout(() => {
            if (updatingDishVariants) {
              const remaining = getDishVariants(
                updatingDishVariants.dish._id || updatingDishVariants.dish.menuItemId || updatingDishVariants.dish.name,
                updatingDishVariants.dish.name,
                restaurant?._id || id
              );
              if (remaining.length === 0) setUpdatingDishVariants(null);
            }
          }, 50);
        }}
      />
    </div>
  );
}

