import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { ShoppingBag, Plus, Minus, Trash2, ArrowLeft, CreditCard, Banknote, QrCode, MapPin, CheckCircle, AlertCircle, Compass, Tag, CloudRain, Moon, Sun, RefreshCw, Zap, Ticket, Coins, Bike, Home, Building2, Check, Clock, Users, Store } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import { useUserLocation } from '../hooks/useUserLocation';
import { orderApi, paymentApi, voucherApi, authApi, restaurantApi } from '../api/client';
import AddressPickerModal from '../components/AddressPickerModal';
import VoucherPickerModal from '../components/VoucherPickerModal';
import { calculateShippingFee } from '../utils/pricingEngine';
import { calculateHaversineDistance } from '../utils/deliveryEstimate';
import { getDishImageByName } from '../utils/menuImageSync';
import { formatCartItemOptionsList } from '../utils/dishCustomization';
import { publishRealtimeSignal } from '../utils/realtimeSync';
import PhoneVerificationBox from '../components/PhoneVerificationBox';
import { isFirebasePhoneConfigured } from '../utils/firebase';
import { peekPendingDealVoucher, clearPendingDealVoucher, isShippingVoucher } from '../utils/todayDeals';

export default function Checkout() {
  const {
    cartItems,
    cartGroups,
    currentRestaurant,
    totalPrice,
    updateQuantity,
    updateVariantQuantity,
    removeFromCart,
    clearRestaurantCart,
    clearCart,
    syncRestaurantSnapshots
  } = useCart();
  const { user, isAuthenticated, loginWithToken, updateUserProfile } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { location: userCoord, setManualLocation } = useUserLocation();
  const [checkoutPhone, setCheckoutPhone] = useState(user?.phone || '');

  // Hỗ trợ đặt nhiều quán cùng lúc hoặc đặt riêng 1 quán qua ?store=...
  const targetStoreId = new URLSearchParams(location.search).get('store') || null;
  const activeGroups = useMemo(
    () => (targetStoreId ? cartGroups.filter((g) => g.restaurantId === targetStoreId) : cartGroups),
    [cartGroups, targetStoreId]
  );
  const [selectedStoreIds, setSelectedStoreIds] = useState([]);

  useEffect(() => {
    setSelectedStoreIds((prev) => {
      const activeIds = activeGroups.map((g) => g.restaurantId);
      if (prev.length === 0) return activeIds;
      const retained = prev.filter((id) => activeIds.includes(id));
      const newlyAdded = activeIds.filter((id) => !prev.includes(id));
      const merged = [...retained, ...newlyAdded];
      return merged.length > 0 ? merged : activeIds;
    });
  }, [activeGroups]);

  const selectedGroups = useMemo(
    () => activeGroups.filter((g) => selectedStoreIds.includes(g.restaurantId)),
    [activeGroups, selectedStoreIds]
  );

  const toggleSelectStore = (storeId) => {
    setSelectedStoreIds((prev) =>
      prev.includes(storeId) ? prev.filter((id) => id !== storeId) : [...prev, storeId]
    );
  };

  // Trạng thái Group Order (R5)
  const groupOrderRoomCode = location.state?.groupOrderRoomCode || new URLSearchParams(location.search).get('groupRoom') || null;

  const [address, setAddress] = useState(
    userCoord?.address || 'Nguyễn Huệ, Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh'
  );
  const [driverNote, setDriverNote] = useState('');
  const [isAddressModalOpen, setIsAddressModalOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('VNPAY');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Sổ địa chỉ đã lưu của khách hàng
  const [savedAddresses, setSavedAddresses] = useState([]);
  const [selectedAddressId, setSelectedAddressId] = useState(null);

  // Nạp sổ địa chỉ khi user đã đăng nhập
  useEffect(() => {
    if (isAuthenticated) {
      const loadAddresses = async () => {
        try {
          const res = await authApi.getAddresses();
          if (res.data?.success && Array.isArray(res.data.data) && res.data.data.length > 0) {
            const list = res.data.data;
            setSavedAddresses(list);
            const def = list.find((a) => a.isDefault) || list[0];
            if (def) {
              setSelectedAddressId(def._id);
              // Nếu địa chỉ hiện tại chưa được người dùng sửa tay thì ưu tiên địa chỉ mặc định của user
              if (!address || address === 'Nguyễn Huệ, Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh') {
                setAddress(def.fullAddress);
                if (def.receiverPhone && !checkoutPhone) {
                  setCheckoutPhone(def.receiverPhone);
                }
                if (setManualLocation && def.latitude && def.longitude) {
                  setManualLocation({
                    lat: def.latitude,
                    lng: def.longitude,
                    address: def.fullAddress,
                    shortAddress: def.label || 'Địa chỉ'
                  });
                }
              }
            }
          }
        } catch (e) {
          console.warn('Lỗi tải sổ địa chỉ tại Checkout:', e.message);
        }
      };
      loadAddresses();
    }
  }, [isAuthenticated]);

  const handleSelectSavedAddress = (addr) => {
    setSelectedAddressId(addr._id);
    setAddress(addr.fullAddress);
    if (addr.receiverPhone) {
      setCheckoutPhone(addr.receiverPhone);
    }
    if (setManualLocation && addr.latitude && addr.longitude) {
      setManualLocation({
        lat: addr.latitude,
        lng: addr.longitude,
        address: addr.fullAddress,
        shortAddress: addr.label || 'Địa chỉ'
      });
    }
  };

  const [invalidStoresMap, setInvalidStoresMap] = useState({});
  const [closedStoresMap, setClosedStoresMap] = useState({});
  const activeGroupIdsKey = activeGroups.map((g) => g.restaurantId).join('|');

  // Đồng bộ dữ liệu quán mới nhất & phát hiện quán đã bị xóa / không hợp lệ trong giỏ hàng
  useEffect(() => {
    const storeIds = activeGroupIdsKey ? activeGroupIdsKey.split('|').filter(Boolean) : [];
    if (storeIds.length === 0) {
      setInvalidStoresMap({});
      setClosedStoresMap({});
      return;
    }

    let isMounted = true;
    const validateCartStores = async () => {
      const nextInvalid = {};
      const nextClosed = {};
      const freshMap = {};

      await Promise.all(
        storeIds.map(async (rid) => {
          if (!rid || rid === 'unknown' || rid === 'default_restaurant' || /^store_/i.test(rid)) {
            nextInvalid[rid] = 'Mã cửa hàng cũ/mẫu trong giỏ không còn hợp lệ để đặt đơn.';
            return;
          }
          try {
            const res = await restaurantApi.getById(rid);
            const st = res?.data?.data;
            if (res?.data?.success && st) {
              freshMap[rid] = st;
              if (st.status === 'BANNED' || st.isActive === false) {
                nextClosed[rid] = 'Quán hiện đang tạm ngưng hoạt động.';
              } else if (st.operatingStatus?.isOpen === false) {
                nextClosed[rid] = 'Quán hiện đang đóng cửa.';
              } else if (
                st.operatingStatus?.isBusy &&
                (!st.operatingStatus.busyUntil || new Date(st.operatingStatus.busyUntil) > new Date())
              ) {
                nextClosed[rid] = 'Quán đang bận tạm ngưng nhận đơn.';
              }
            }
          } catch (err) {
            if (err?.response?.status === 404) {
              nextInvalid[rid] = 'Cửa hàng này không còn tồn tại trên hệ thống (có thể đã bị xóa).';
            }
          }
        })
      );

      if (!isMounted) return;
      if (Object.keys(freshMap).length > 0) {
        syncRestaurantSnapshots?.(freshMap);
      }
      setInvalidStoresMap(nextInvalid);
      setClosedStoresMap(nextClosed);
    };

    validateCartStores();
    return () => {
      isMounted = false;
    };
  }, [activeGroupIdsKey]);

  // Trạng thái mã giảm giá (FoodFast Voucher & Modal — hỗ trợ theo từng quán)
  const [voucherCode, setVoucherCode] = useState('');
  const [appliedVouchersByStore, setAppliedVouchersByStore] = useState({});
  const [activeVoucherStoreId, setActiveVoucherStoreId] = useState(null);
  const [applyingVoucher, setApplyingVoucher] = useState(false);
  const [voucherError, setVoucherError] = useState(null);
  const [isVoucherModalOpen, setIsVoucherModalOpen] = useState(false);
  const [vouchersList, setVouchersList] = useState([]);

  useEffect(() => {
    if (selectedGroups.length === 0) {
      setActiveVoucherStoreId(null);
      return;
    }
    if (!activeVoucherStoreId || !selectedGroups.some((g) => g.restaurantId === activeVoucherStoreId)) {
      setActiveVoucherStoreId(selectedGroups[0].restaurantId);
    }
  }, [selectedGroups, activeVoucherStoreId]);

  const targetVoucherGroup = useMemo(
    () =>
      selectedGroups.find((g) => g.restaurantId === activeVoucherStoreId) ||
      selectedGroups[0] ||
      activeGroups[0] ||
      null,
    [selectedGroups, activeGroups, activeVoucherStoreId]
  );

  const appliedVoucher = targetVoucherGroup ? (appliedVouchersByStore[targetVoucherGroup.restaurantId] || null) : null;
  const setAppliedVoucher = (val) => {
    const sid = targetVoucherGroup?.restaurantId;
    if (!sid) return;
    setAppliedVouchersByStore((prev) => {
      const next = { ...prev };
      if (!val) delete next[sid];
      else next[sid] = val;
      return next;
    });
  };

  // Quản lý Xu tích lũy (FoodFast Coins đồng bộ với tài khoản)
  const currentUserId = (user?.id || user?.userId || user?._id || user?.email || 'guest').toString();
  const coinsStorageKey = `user_coins_${currentUserId}`;
  const [userCoins, setUserCoins] = useState(() => {
    if (user?.coins !== undefined && user?.coins !== null) {
      return Number(user.coins) || 0;
    }
    try {
      const saved = localStorage.getItem(coinsStorageKey);
      if (saved !== null) return Number(saved) || 0;
      return 0;
    } catch {
      return 0;
    }
  });
  const [useCoins, setUseCoins] = useState(false);

  useEffect(() => {
    if (user?.coins !== undefined && user?.coins !== null) {
      setUserCoins(Number(user.coins) || 0);
    }
  }, [user?.coins]);

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    authApi
      .getCoinsBalance?.()
      .then((res) => {
        if (active && res.data?.success && res.data.coins !== undefined) {
          const freshCoins = Math.max(0, Number(res.data.coins) || 0);
          setUserCoins(freshCoins);
          if (typeof updateUserProfile === 'function') {
            updateUserProfile({ coins: freshCoins });
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

  // Trạng thái tính cước phí giao hàng động (Dynamic Surge Pricing & Demo Simulator)
  const [shippingFeeData, setShippingFeeData] = useState(null);
  const [demoHour, setDemoHour] = useState(null); // null: Giờ thực | 15: Giờ thường | 23: Đêm | 12: Trưa | 19: Tối
  const [demoRain, setDemoRain] = useState(null); // null: Open-Meteo thật | true: Mô phỏng mưa | false: Tạnh ráo

  // Làm ấm Order & Payment Service ngay khi mở trang Thanh toán để tránh cold-start Render gây timeout
  useEffect(() => {
    orderApi.warmup?.();
    paymentApi.warmup?.();
  }, []);

  // Tải danh sách voucher khả dụng từ backend (bao gồm cả Voucher Sàn & Voucher riêng của từng Quán trong giỏ)
  useEffect(() => {
    const fetchAvailableVouchers = async () => {
      try {
        const storeIds = activeGroups.length > 0
          ? activeGroups.map((g) => g.restaurantId).filter(Boolean)
          : [currentRestaurant?._id].filter(Boolean);
        const results = await Promise.all(
          (storeIds.length > 0 ? storeIds : [undefined]).map((sid) =>
            voucherApi.getAvailable({ store_id: sid }).catch(() => null)
          )
        );
        const mergedMap = new Map();
        results.forEach((res) => {
          if (res?.data?.success && Array.isArray(res.data.data)) {
            res.data.data.forEach((v) => {
              const key = `${v.code}_${v.store_id || 'platform'}`;
              if (!mergedMap.has(key)) mergedMap.set(key, v);
            });
          }
        });
        if (mergedMap.size > 0) {
          setVouchersList(Array.from(mergedMap.values()));
          return;
        }
        const fallbackRes = await voucherApi.getAvailable({ store_id: currentRestaurant?._id });
        if (fallbackRes.data?.success && Array.isArray(fallbackRes.data.data)) {
          setVouchersList(fallbackRes.data.data);
        }
      } catch (e) {
        // Fallback danh sách voucher mặc định nếu không gọi được API
        setVouchersList([
          {
            code: 'FREESHIP50',
            title: 'Freeship 15.000đ cho đơn từ 50.000đ',
            issuer_type: 'PLATFORM',
            discount_type: 'FREE_SHIPPING',
            apply_to: 'SHIPPING',
            discount_value: 15000,
            min_order_value: 50000
          },
          {
            code: 'FOODFAST10',
            title: 'Giảm 10.000đ cho mọi đơn hàng',
            issuer_type: 'PLATFORM',
            discount_type: 'FIXED_AMOUNT',
            discount_value: 10000,
            min_order_value: 0
          }
        ]);
      }
    };
    fetchAvailableVouchers();
  }, [activeGroups, currentRestaurant?._id]);

  // Tự động điền & áp dụng thử mã ưu đãi khách đã chọn từ mục "Ưu đãi hôm nay"
  const pendingVoucherTriedRef = useRef(false);
  useEffect(() => {
    if (pendingVoucherTriedRef.current || activeGroups.length === 0) return;
    const pending = peekPendingDealVoucher();
    if (!pending?.code) return;

    const matchedGroup =
      (pending.restaurantId
        ? activeGroups.find((g) => String(g.restaurantId) === String(pending.restaurantId))
        : null) ||
      (pending.issuerType === 'PLATFORM' ? activeGroups[0] : null);

    if (!matchedGroup) return;
    pendingVoucherTriedRef.current = true;
    clearPendingDealVoucher();

    if (appliedVouchersByStore[matchedGroup.restaurantId]) return;
    setActiveVoucherStoreId(matchedGroup.restaurantId);

    voucherApi
      .preview({
        voucher_code: pending.code,
        cart_total: matchedGroup.subtotal,
        store_id: matchedGroup.restaurantId
      })
      .then((res) => {
        if (res.data?.success) {
          setAppliedVouchersByStore((prev) => ({
            ...prev,
            [matchedGroup.restaurantId]: res.data.data
          }));
          setVoucherCode('');
        } else {
          setVoucherCode(pending.code);
        }
      })
      .catch(() => {
        // Giữ sẵn mã trong ô nhập để khách xem điều kiện tối thiểu hoặc bấm áp dụng sau khi thêm món
        setVoucherCode(pending.code);
      });
  }, [activeGroups]);

  // Tính khoảng cách giữa khách hàng và quán ăn
  const estimatedDistance = useMemo(() => {
    if (userCoord?.lat && userCoord?.lng && currentRestaurant?.lat && currentRestaurant?.lng) {
      const direct = calculateHaversineDistance(userCoord.lat, userCoord.lng, currentRestaurant.lat, currentRestaurant.lng);
      return Math.max(0.5, Math.round(direct * 1.25 * 10) / 10);
    }
    return 3.5; // Mặc định 3.5 km
  }, [userCoord, currentRestaurant]);

  // Tự động tính phí giao hàng khi khoảng cách, tọa độ hoặc cờ mô phỏng thay đổi
  useEffect(() => {
    let isMounted = true;
    calculateShippingFee({
      distanceKm: estimatedDistance,
      userCoords: userCoord || { lat: 10.78, lng: 106.70 },
      mockParams: {
        hour: demoHour !== null ? demoHour : undefined,
        mock_hour: demoHour !== null ? demoHour : undefined,
        isRaining: demoRain !== null ? demoRain : undefined,
        simulate_rain: demoRain !== null ? demoRain : undefined
      }
    }).then((res) => {
      if (isMounted) setShippingFeeData(res);
    });
    return () => { isMounted = false; };
  }, [estimatedDistance, userCoord, demoHour, demoRain]);

  // Tính khoảng cách và phí ship riêng cho từng quán trong giỏ (khi đặt nhiều quán cùng lúc)
  const [shippingByStoreMap, setShippingByStoreMap] = useState({});
  useEffect(() => {
    let isMounted = true;
    const calcAll = async () => {
      const entries = await Promise.all(
        activeGroups.map(async (g) => {
          const rest = g.restaurant || {};
          let dist = 2.4;
          if (userCoord?.lat && userCoord?.lng && rest.lat && rest.lng) {
            const direct = calculateHaversineDistance(userCoord.lat, userCoord.lng, rest.lat, rest.lng);
            dist = Math.max(0.5, Math.round(direct * 1.25 * 10) / 10);
          }
          const feeData = await calculateShippingFee({
            distanceKm: dist,
            userCoords: userCoord || { lat: 10.78, lng: 106.70 },
            mockParams: {
              hour: demoHour !== null ? demoHour : undefined,
              mock_hour: demoHour !== null ? demoHour : undefined,
              isRaining: demoRain !== null ? demoRain : undefined,
              simulate_rain: demoRain !== null ? demoRain : undefined
            }
          });
          return [g.restaurantId, { distanceKm: dist, feeData }];
        })
      );
      if (isMounted) {
        setShippingByStoreMap(Object.fromEntries(entries));
      }
    };
    calcAll();
    return () => { isMounted = false; };
  }, [activeGroups, userCoord, demoHour, demoRain]);

  useEffect(() => {
    if (userCoord?.address) {
      setAddress(userCoord.address);
    }
  }, [userCoord?.address]);

  const handleApplyVoucher = async (codeOrVoucher, explicitStoreId = null) => {
    const rawCode = typeof codeOrVoucher === 'string' ? codeOrVoucher : (codeOrVoucher?.code || voucherCode);
    const code = (rawCode || '').trim().toUpperCase();
    if (!code) return;

    const targetId = explicitStoreId || targetVoucherGroup?.restaurantId;
    const targetGroup = activeGroups.find((g) => g.restaurantId === targetId) || targetVoucherGroup;
    if (!targetGroup) return;

    const alreadyUsedInOtherStore = Object.entries(appliedVouchersByStore).find(
      ([sid, v]) => sid !== targetGroup.restaurantId && v?.voucher_code === code
    );
    if (alreadyUsedInOtherStore) {
      setVoucherError(`Mã ${code} đã được áp dụng cho quán khác trong cùng đợt đặt hàng này.`);
      return;
    }

    setApplyingVoucher(true);
    setVoucherError(null);
    try {
      // Dùng preview để kiểm tra mã giảm giá mà KHÔNG làm mất lượt trước khi khách bấm Đặt hàng
      const targetShipFee =
        shippingByStoreMap[targetGroup.restaurantId]?.feeData?.totalShippingFee ??
        (shippingFeeData ? shippingFeeData.totalShippingFee : 16000);
      const res = await voucherApi.preview({
        voucher_code: code,
        cart_total: targetGroup.subtotal,
        shipping_fee: targetShipFee,
        store_id: targetGroup.restaurantId
      });
      if (res.data?.success) {
        setAppliedVouchersByStore((prev) => ({
          ...prev,
          [targetGroup.restaurantId]: res.data.data,
        }));
        setVoucherCode('');
      } else {
        setVoucherError(res.data?.message || 'Mã giảm giá không hợp lệ.');
      }
    } catch (err) {
      setVoucherError(
        err.response?.data?.message || 'Không thể kiểm tra mã giảm giá lúc này. Vui lòng thử lại.'
      );
    } finally {
      setApplyingVoucher(false);
    }
  };

  const handleSelectVoucherFromModal = (selectedVoucher) => {
    if (!selectedVoucher) return;
    const code = typeof selectedVoucher === 'string' ? selectedVoucher : selectedVoucher.code;
    if (!code) return;
    handleApplyVoucher(code, targetVoucherGroup?.restaurantId);
  };

  const handleRemoveVoucher = (storeIdToRemove = null) => {
    const sid = storeIdToRemove || targetVoucherGroup?.restaurantId;
    if (sid) {
      setAppliedVouchersByStore((prev) => {
        const next = { ...prev };
        delete next[sid];
        return next;
      });
    }
    setVoucherError(null);
  };

  // Tự động gỡ mã nếu khách giảm món xuống dưới mức đơn tối thiểu của Voucher hoặc xóa quán khỏi giỏ
  useEffect(() => {
    const entries = Object.entries(appliedVouchersByStore);
    if (entries.length === 0) return;

    let changed = false;
    let removedMsg = null;
    const next = { ...appliedVouchersByStore };

    entries.forEach(([sid, voucher]) => {
      const grp = activeGroups.find((g) => g.restaurantId === sid);
      if (!grp) {
        delete next[sid];
        changed = true;
      } else if (voucher?.min_order_value && grp.subtotal < Number(voucher.min_order_value)) {
        const minVal = Number(voucher.min_order_value).toLocaleString('vi-VN');
        delete next[sid];
        changed = true;
        removedMsg = `Mã giảm giá cho ${grp.restaurant.name} đã tự động gỡ do tổng tiền món hiện dưới mức tối thiểu (${minVal} đ).`;
      }
    });

    if (changed) {
      setAppliedVouchersByStore(next);
      if (removedMsg) setVoucherError(removedMsg);
    }
  }, [activeGroups, appliedVouchersByStore]);

  const selectedFoodSubtotal = useMemo(
    () => selectedGroups.reduce((sum, g) => sum + g.subtotal, 0),
    [selectedGroups]
  );

  const selectedTotalItems = useMemo(
    () => selectedGroups.reduce((sum, g) => sum + g.totalItems, 0),
    [selectedGroups]
  );

  const getEffectiveVoucherMeta = (group, rawVoucher) => {
    if (!rawVoucher) {
      return { isShipping: false, effectiveDiscount: 0, shippingFee: 16000 };
    }
    const shipFee =
      shippingByStoreMap[group.restaurantId]?.feeData?.totalShippingFee ??
      (shippingFeeData ? shippingFeeData.totalShippingFee : 16000);
    const isShipping =
      rawVoucher.is_shipping_voucher === true ||
      String(rawVoucher.apply_to || '').toUpperCase() === 'SHIPPING' ||
      isShippingVoucher(rawVoucher);

    if (isShipping) {
      let rawShipDisc = 0;
      if (String(rawVoucher.discount_type || '').toUpperCase() === 'PERCENTAGE') {
        rawShipDisc = Math.round((Math.max(0, shipFee) * (Number(rawVoucher.discount_value) || 0)) / 100);
        if (rawVoucher.max_discount_amount && rawShipDisc > Number(rawVoucher.max_discount_amount)) {
          rawShipDisc = Number(rawVoucher.max_discount_amount);
        }
      } else {
        rawShipDisc = Number(rawVoucher.discount_value ?? rawVoucher.shipping_discount ?? rawVoucher.discount_amount) || 0;
      }
      return {
        isShipping: true,
        effectiveDiscount: Math.min(Math.max(0, shipFee), Math.max(0, rawShipDisc)),
        shippingFee: shipFee
      };
    }

    const foodDisc = Math.min(
      Math.max(0, group.subtotal),
      Math.max(0, Number(rawVoucher.food_discount ?? rawVoucher.discount_amount) || 0)
    );
    return {
      isShipping: false,
      effectiveDiscount: foodDisc,
      shippingFee: shipFee
    };
  };

  const appliedVouchersList = useMemo(
    () =>
      selectedGroups
        .map((g) => {
          const rawVoucher = appliedVouchersByStore[g.restaurantId] || null;
          if (!rawVoucher) return null;
          const meta = getEffectiveVoucherMeta(g, rawVoucher);
          return {
            restaurantId: g.restaurantId,
            restaurantName: g.restaurant.name,
            voucher: rawVoucher,
            isShipping: meta.isShipping,
            effectiveDiscount: meta.effectiveDiscount,
            shippingFee: meta.shippingFee,
          };
        })
        .filter(Boolean),
    [selectedGroups, appliedVouchersByStore, shippingByStoreMap, shippingFeeData]
  );

  const foodVouchersList = useMemo(
    () => appliedVouchersList.filter((e) => !e.isShipping),
    [appliedVouchersList]
  );

  const shippingVouchersList = useMemo(
    () => appliedVouchersList.filter((e) => e.isShipping),
    [appliedVouchersList]
  );

  const totalFoodVoucherDiscount = useMemo(
    () => foodVouchersList.reduce((sum, e) => sum + (Number(e.effectiveDiscount) || 0), 0),
    [foodVouchersList]
  );

  const totalShippingVoucherDiscount = useMemo(
    () => shippingVouchersList.reduce((sum, e) => sum + (Number(e.effectiveDiscount) || 0), 0),
    [shippingVouchersList]
  );

  const totalShippingFee = useMemo(() => {
    if (selectedGroups.length === 0) return 0;
    return selectedGroups.reduce(
      (sum, g) => sum + (shippingByStoreMap[g.restaurantId]?.feeData?.totalShippingFee ?? 16000),
      0
    );
  }, [selectedGroups, shippingByStoreMap]);

  const currentShippingFee = selectedGroups.length === 1
    ? (shippingByStoreMap[selectedGroups[0].restaurantId]?.feeData?.totalShippingFee ?? (shippingFeeData ? shippingFeeData.totalShippingFee : 16000))
    : totalShippingFee;

  const netShippingFee = Math.max(0, currentShippingFee - totalShippingVoucherDiscount);
  const foodTotal = Math.max(0, selectedFoodSubtotal - totalFoodVoucherDiscount);
  const maxCoinsCanUse = Math.min(userCoins, foodTotal);
  const coinDiscountAmount = useCoins ? maxCoinsCanUse : 0;

  // Phân bổ Xu hợp lệ lần lượt qua từng quán đang chọn (chỉ tính trên tiền món sau voucher giảm món, không bị giảm trần bởi voucher Freeship)
  const coinAllocationByStore = useMemo(() => {
    const map = {};
    let remainingCoins = coinDiscountAmount;
    selectedGroups.forEach((g) => {
      const rawV = appliedVouchersByStore[g.restaurantId] || null;
      const meta = getEffectiveVoucherMeta(g, rawV);
      const foodVDisc = meta.isShipping ? 0 : meta.effectiveDiscount;
      const netFood = Math.max(0, g.subtotal - foodVDisc);
      const alloc = Math.min(remainingCoins, netFood);
      map[g.restaurantId] = alloc;
      remainingCoins -= alloc;
    });
    return map;
  }, [selectedGroups, appliedVouchersByStore, coinDiscountAmount, shippingByStoreMap, shippingFeeData]);

  const payableTotal = Math.max(0, foodTotal - coinDiscountAmount) + netShippingFee;

  const handlePlaceOrder = async () => {
    if (!isAuthenticated) {
      navigate('/login', { state: { from: { pathname: '/checkout' } } });
      return;
    }

    if (cartItems.length === 0) {
      setError('Giỏ hàng của bạn đang trống!');
      return;
    }

    if (selectedGroups.length === 0) {
      setError('Vui lòng tick chọn ít nhất 1 quán để đặt hàng!');
      return;
    }

    const invalidSelected = selectedGroups.filter((g) => invalidStoresMap[g.restaurantId]);
    if (invalidSelected.length > 0) {
      const names = invalidSelected.map((g) => `"${g.restaurant?.name || g.restaurantId}"`).join(', ');
      setError(`Cửa hàng ${names} không còn hợp lệ hoặc đã bị xóa khỏi hệ thống. Vui lòng bấm "Gỡ quán khỏi giỏ" để tiếp tục đặt hàng.`);
      return;
    }

    if (isFirebasePhoneConfigured && !user?.phoneVerified) {
      setError('Vui lòng xác thực số điện thoại qua mã OTP SMS bên phải (chỉ cần thực hiện 1 lần) trước khi đặt hàng để chống đơn ảo.');
      return;
    }

    setLoading(true);
    setError(null);

    let lastSubmittingStoreId = null;
    try {
      const toPersistableOrderImage = (img) => {
        if (typeof img !== 'string') return undefined;
        const clean = img.trim();
        if (!clean) return undefined;
        if (clean.startsWith('data:') && clean.length > 250000) return undefined;
        return clean;
      };

      const baseClientRequestId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `ordreq_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

      const createdOrders = [];
      let usedCoinsTotal = 0;

      // Mỗi quán trong giỏ tạo thành 1 đơn hàng độc lập để Bếp & Tài xế xử lý chuẩn xác
      for (let idx = 0; idx < selectedGroups.length; idx += 1) {
        const group = selectedGroups[idx];
        lastSubmittingStoreId = group.restaurantId;
        const storeRest = group.restaurant || {};
        const storeItems = group.items || [];
        const storeVoucher = appliedVouchersByStore[group.restaurantId] || null;
        const storeShipInfo = shippingByStoreMap[group.restaurantId];
        const storeShipFeeData = storeShipInfo?.feeData || shippingFeeData;
        const storeShippingFee = storeShipFeeData ? storeShipFeeData.totalShippingFee : 16000;

        const formattedItems = storeItems.map((item) => {
          const resolvedImg = item.image || item.imageUrl || getDishImageByName(item.name);
          return {
            menuItemId: item.menuItemId || item._id,
            name: item.name,
            quantity: item.quantity,
            price: item.price,
            image: toPersistableOrderImage(resolvedImg),
            selectedSize: item.selectedSize,
            selectedToppings: item.selectedToppings,
            selectedOptionsSummary: item.selectedOptionsSummary,
            options: item.options,
            note: item.note
          };
        });

        const localFormattedItems = storeItems.map((item) => ({
          menuItemId: item.menuItemId || item._id,
          name: item.name,
          quantity: item.quantity,
          price: item.price,
          image: item.image || item.imageUrl || getDishImageByName(item.name),
          selectedSize: item.selectedSize,
          selectedToppings: item.selectedToppings,
          selectedOptionsSummary: item.selectedOptionsSummary,
          options: item.options,
          note: item.note
        }));

        const issuerType = storeVoucher?.issuer_type || (storeVoucher ? 'PLATFORM' : null);
        const voucherMeta = getEffectiveVoucherMeta(group, storeVoucher);
        const isShipVoucher = voucherMeta.isShipping;
        const voucherDisc = voucherMeta.effectiveDiscount;
        const foodVoucherDisc = isShipVoucher ? 0 : voucherDisc;
        const shipVoucherDisc = isShipVoucher ? voucherDisc : 0;
        const storeVoucherDiscount = !isShipVoucher && issuerType === 'STORE' ? voucherDisc : 0;
        const platformVoucherDiscount = (isShipVoucher || issuerType === 'PLATFORM') ? voucherDisc : 0;
        const storeCoins = useCoins ? (Number(coinAllocationByStore[group.restaurantId]) || 0) : 0;
        const storeFoodNet = Math.max(0, group.subtotal - foodVoucherDisc - storeCoins);
        const storeShipNet = Math.max(0, storeShippingFee - shipVoucherDisc);
        const storePayable = storeFoodNet + storeShipNet;

        const orderPayload = {
          customerId: user?.id || user?.userId || 'guest_user',
          restaurantId: storeRest._id || group.restaurantId || 'default_restaurant',
          restaurantName: storeRest.name || 'Quán ăn ngon',
          restaurantImage: toPersistableOrderImage(storeRest.image),
          items: formattedItems,
          totalPrice: storePayable,
          originalTotal: group.subtotal,
          discountAmount: voucherDisc + storeCoins,
          voucherDiscount: voucherDisc,
          coinDiscount: storeCoins,
          voucherCode: storeVoucher?.voucher_code || null,
          voucherIssuerType: issuerType,
          voucherApplyTo: isShipVoucher ? 'SHIPPING' : 'ORDER',
          shippingDiscount: shipVoucherDisc,
          storeVoucherDiscount,
          platformVoucherDiscount,
          driverNote: driverNote.trim() || undefined,
          shippingFee: storeShippingFee,
          shippingFeeDetails: storeShipFeeData,
          paymentMethod,
          deliveryAddress: address,
          isGroupOrder: selectedGroups.length === 1 && Boolean(groupOrderRoomCode),
          groupOrderRoomCode: selectedGroups.length === 1 ? (groupOrderRoomCode || undefined) : undefined,
          clientRequestId: `${baseClientRequestId}_${idx}`
        };

        const res = await orderApi.create(orderPayload);
        if (!res.data?.success) {
          throw new Error(res.data?.message || `Không thể tạo đơn hàng cho quán ${storeRest.name || 'này'}`);
        }

        const orderId = res.data.data?._id || res.data.order?._id || res.data.data?.orderId;
        const serverTotal = res.data.data?.totalPrice ?? storePayable;
        usedCoinsTotal += storeCoins;

        // Lưu đơn hàng vào LocalStorage riêng của tài khoản này
        try {
          const curUid = (user?.id || user?.userId || user?._id || '').toString();
          const curEmail = (user?.email || '').toString().toLowerCase();
          const userOrderKey = `my_orders_${curUid || curEmail}`;

          const prevOrders = JSON.parse(localStorage.getItem(userOrderKey) || '[]');
          const newOrder = {
            _id: orderId,
            customerId: curUid,
            restaurantName: storeRest.name || 'Quán ăn ngon',
            restaurantImage: storeRest.image,
            items: localFormattedItems,
            totalPrice: serverTotal,
            originalTotal: group.subtotal,
            discountAmount: voucherDisc + storeCoins,
            voucherDiscount: voucherDisc,
            voucherCode: storeVoucher?.voucher_code || null,
            voucherIssuerType: issuerType,
            voucherApplyTo: isShipVoucher ? 'SHIPPING' : 'ORDER',
            shippingDiscount: shipVoucherDisc,
            storeVoucherDiscount,
            platformVoucherDiscount,
            coinDiscount: storeCoins,
            driverNote: driverNote.trim() || undefined,
            shippingFee: storeShippingFee,
            paymentMethod,
            paymentStatus: paymentMethod === 'COD' ? 'COD' : (serverTotal <= 0 ? 'PAID' : 'UNPAID'),
            status: 'PENDING',
            createdAt: new Date().toISOString()
          };
          localStorage.setItem(userOrderKey, JSON.stringify([newOrder, ...prevOrders]));
          localStorage.removeItem('my_orders');
        } catch (e) { }

        clearRestaurantCart(group.restaurantId);
        setAppliedVouchersByStore((prev) => {
          const next = { ...prev };
          delete next[group.restaurantId];
          return next;
        });

        publishRealtimeSignal('order', {
          type: 'order.created',
          orderId,
          restaurantId: group.restaurantId
        });

        createdOrders.push({
          orderId,
          storeName: storeRest.name || 'Quán ăn ngon',
          payable: storePayable,
          serverTotal,
        });
      }

      // Đồng bộ số xu tích lũy hiển thị trên UI (backend createOrder đã trừ nguyên tử trên auth_db)
      if (usedCoinsTotal > 0) {
        const remainingCoins = Math.max(0, userCoins - usedCoinsTotal);
        setUserCoins(remainingCoins);
        try {
          localStorage.setItem(coinsStorageKey, remainingCoins.toString());
        } catch (e) { }
        try {
          if (typeof updateUserProfile === 'function') {
            updateUserProfile({ coins: remainingCoins });
          }
        } catch (e) { }
      }

      // Nếu chọn thanh toán qua VNPay Sandbox: gọi VNPay URL cho đơn cần thanh toán đầu tiên
      if (paymentMethod === 'VNPAY') {
        const unpaidOrders = createdOrders.filter((o) => o.payable > 0 && o.serverTotal > 0);
        if (unpaidOrders.length === 0) {
          navigate(createdOrders.length === 1 ? `/orders/${createdOrders[0].orderId}?payment=success` : '/orders?tab=active');
          return;
        }
        try {
          const firstOrder = unpaidOrders[0];
          const vnpRes = await paymentApi.createVNPayUrl({
            orderId: firstOrder.orderId,
            amount: firstOrder.serverTotal,
            orderInfo: `Thanh toan don hang ${firstOrder.orderId} tai FoodFast`
          });

          if (vnpRes.data?.success && vnpRes.data?.paymentUrl) {
            console.log('[Checkout] 🚀 Chuyển hướng tới cổng thanh toán VNPay:', vnpRes.data.paymentUrl);
            window.location.href = vnpRes.data.paymentUrl;
            return;
          }
        } catch (vnpErr) {
          console.error('Lỗi khi tạo VNPay payment URL:', vnpErr);
          setError('Không thể tạo liên kết thanh toán VNPay. Đơn đã được lưu, chuyển hướng theo dõi...');
        }
      }

      if (createdOrders.length === 1) {
        navigate(`/orders/${createdOrders[0].orderId}`);
      } else {
        navigate('/orders?tab=active');
      }
    } catch (err) {
      console.error('Lỗi khi đặt hàng:', err);
      const status = err.response?.status;
      const errCode = err.response?.data?.code;
      const errMsg = err.response?.data?.message || '';
      if (status === 404 && (errCode === 'RESTAURANT_NOT_FOUND' || /không tìm thấy cửa hàng hợp lệ/i.test(errMsg))) {
        const failedStoreId = err.response?.data?.restaurantId || lastSubmittingStoreId;
        if (failedStoreId) {
          setInvalidStoresMap((prev) => ({
            ...prev,
            [failedStoreId]: 'Cửa hàng này không còn tồn tại trên hệ thống hoặc mã quán trong giỏ không hợp lệ.'
          }));
        }
      }
      if (errMsg) {
        setError(errMsg);
      } else if (status === 413) {
        setError('Dữ liệu đơn hàng quá lớn. Vui lòng thử đặt lại hoặc chọn lại món.');
      } else if (status === 502 || status === 503 || status === 504 || err.code === 'ECONNABORTED' || err.code === 'ERR_NETWORK') {
        setError('Order Service đang khởi động lại (mất vài giây trên máy chủ đám mây). Vui lòng bấm đặt hàng lại ngay!');
      } else if (err.message && !err.response) {
        setError(err.message);
      } else {
        setError('Lỗi kết nối Order Service. Vui lòng thử lại.');
      }
    } finally {
      setLoading(false);
    }
  };

  if (cartItems.length === 0 || activeGroups.length === 0) {
    return (
      <div className="max-w-md mx-auto px-4 py-20 text-center space-y-4">
        <div className="w-16 h-16 rounded-full bg-orange-50 dark:bg-orange-950/50 text-orange-600 dark:text-orange-400 flex items-center justify-center mx-auto border border-orange-200/60 dark:border-orange-800/40">
          <ShoppingBag className="w-8 h-8" />
        </div>
        <h2 className="text-2xl font-extrabold text-gray-900 dark:text-[#ede6d8]">Giỏ hàng trống</h2>
        <p className="text-sm text-gray-500 dark:text-[#ede6d8]/65">
          Hãy chọn các món ăn thơm ngon từ nhà hàng để bắt đầu đặt hàng nhé!
        </p>
        <Link
          to="/"
          className="inline-flex items-center gap-2 px-6 py-3 bg-orange-600 hover:bg-orange-700 text-white font-bold text-sm rounded-xl shadow-lg shadow-orange-600/25 transition-all"
        >
          <ArrowLeft className="w-4 h-4" /> Khám phá món ăn ngay
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 pb-20 space-y-6 text-[#2b2721] dark:text-[#ede6d8]">
      {/* Back button */}
      <Link
        to={currentRestaurant ? `/restaurants/${currentRestaurant._id}` : '/'}
        className="inline-flex items-center gap-2 text-sm font-semibold text-gray-500 dark:text-[#ede6d8]/65 hover:text-orange-600 dark:hover:text-orange-400 transition-colors"
      >
        <ArrowLeft className="w-4 h-4" /> Tiếp tục chọn món
      </Link>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-extrabold text-gray-900 dark:text-[#ede6d8]">Xác Nhận & Đặt Hàng</h1>
        {currentRestaurant && (
          <span className="text-xs font-semibold px-3 py-1 bg-orange-50 dark:bg-orange-950/50 text-orange-700 dark:text-orange-300 rounded-full border border-orange-200 dark:border-orange-700/50">
            Quán: {currentRestaurant.name}
          </span>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-200 text-sm font-medium flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <AlertCircle className="w-5 h-5 shrink-0 text-red-600 dark:text-red-400" />
            <span>{error}</span>
          </div>
          {Object.keys(invalidStoresMap).length > 0 && (
            <button
              type="button"
              onClick={() => {
                Object.keys(invalidStoresMap).forEach((rid) => clearRestaurantCart(rid));
                setInvalidStoresMap({});
                setError(null);
              }}
              className="px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shrink-0 cursor-pointer transition-colors"
            >
              Gỡ quán không hợp lệ khỏi giỏ
            </button>
          )}
        </div>
      )}

      {/* Banner Đặt đơn nhóm nếu có (Milestone 3 - R5) */}
      {groupOrderRoomCode && (
        <div className="p-4 rounded-2xl bg-gradient-to-r from-emerald-500/15 to-teal-500/15 border border-emerald-500/40 text-[#2b2520] dark:text-[#ede6d8] flex items-center gap-3 shadow-sm animate-fadeIn">
          <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-md">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-black text-sm text-emerald-700 dark:text-emerald-400">
                🍱 Đơn hàng theo Kèo ăn trưa (Phòng: #{groupOrderRoomCode})
              </span>
            </div>
            <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
              Toàn bộ các món của thành viên trong nhóm được gom chung vào đơn hàng này, phí giao hàng tự động chia đều cho các thành viên.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: Cart Items & Delivery Info */}
        <div className="lg:col-span-2 space-y-6">
          {/* Món ăn đã chọn */}
          <div className="bg-white dark:bg-[#1e1a16] rounded-3xl p-5 sm:p-6 border border-gray-100 dark:border-[rgba(240,234,224,0.12)] shadow-sm space-y-4 transition-colors">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-bold text-gray-900 dark:text-[#ede6d8] text-base flex items-center gap-2">
                <span>Món đã chọn ({cartItems.length} món{activeGroups.length > 1 ? ` • ${activeGroups.length} quán` : ''})</span>
              </h2>
              <div className="flex items-center gap-3">
                {targetStoreId && cartGroups.length > 1 && (
                  <Link
                    to="/checkout"
                    className="text-xs font-semibold text-orange-600 dark:text-orange-400 hover:underline"
                  >
                    Xem tất cả {cartGroups.length} quán
                  </Link>
                )}
                <button
                  onClick={clearCart}
                  className="text-xs font-semibold text-red-500 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Xóa tất cả
                </button>
              </div>
            </div>

            {activeGroups.length > 1 && (
              <p className="text-xs text-gray-500 dark:text-[#ede6d8]/65 bg-orange-50/60 dark:bg-orange-950/20 px-3 py-2 rounded-xl border border-orange-100 dark:border-orange-900/40">
                Bạn đang đặt <strong>{activeGroups.length} quán cùng lúc</strong>. Mỗi quán sẽ tự động tách thành 1 đơn hàng riêng biệt để chế biến & giao hàng song song (tick chọn quán muốn thanh toán ngay).
              </p>
            )}

            <div className="space-y-4">
              {activeGroups.map((group) => {
                const isSelected = selectedStoreIds.includes(group.restaurantId);
                const storeShipInfo = shippingByStoreMap[group.restaurantId];
                const storeDist = storeShipInfo?.distanceKm ?? estimatedDistance;
                const storeFee = storeShipInfo?.feeData?.totalShippingFee ?? 16000;
                const storeAppliedVoucher = appliedVouchersByStore[group.restaurantId];
                const storeVoucherMeta = getEffectiveVoucherMeta(group, storeAppliedVoucher);
                const storeNetShipFee = storeVoucherMeta.isShipping
                  ? Math.max(0, storeFee - storeVoucherMeta.effectiveDiscount)
                  : storeFee;

                return (
                  <div
                    key={group.restaurantId}
                    className={`rounded-2xl border transition-all overflow-hidden ${
                      isSelected
                        ? 'border-orange-200 dark:border-orange-800/60 bg-white dark:bg-[#1a1714]'
                        : 'border-gray-200 dark:border-stone-800 bg-gray-50/50 dark:bg-[#171411] opacity-70'
                    }`}
                  >
                    {/* Header từng quán */}
                    <div className="px-4 py-2.5 bg-orange-50/70 dark:bg-orange-950/25 border-b border-orange-100/80 dark:border-stone-800 flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {activeGroups.length > 1 && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectStore(group.restaurantId)}
                            className="w-4 h-4 accent-[#EE4D2D] rounded cursor-pointer shrink-0"
                            title="Chọn quán này để thanh toán"
                          />
                        )}
                        <Store className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />
                        <Link
                          to={`/restaurants/${group.restaurantId}`}
                          className="font-bold text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] truncate hover:text-orange-600 dark:hover:text-orange-400"
                        >
                          {group.restaurant.name}
                        </Link>
                        <span className="text-[11px] font-semibold text-gray-500 dark:text-stone-400 shrink-0">
                          • {storeDist} km • Ship{' '}
                          {storeVoucherMeta.isShipping && storeVoucherMeta.effectiveDiscount > 0 ? (
                            <>
                              <span className="line-through opacity-60 mr-1">{storeFee.toLocaleString('vi-VN')}đ</span>
                              <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                                {storeNetShipFee === 0 ? 'Miễn phí' : `${storeNetShipFee.toLocaleString('vi-VN')}đ`}
                              </span>
                            </>
                          ) : (
                            `${storeFee.toLocaleString('vi-VN')}đ`
                          )}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => clearRestaurantCart(group.restaurantId)}
                        className="text-[11px] font-semibold text-gray-500 hover:text-red-500 dark:text-stone-400 dark:hover:text-red-400 cursor-pointer shrink-0"
                      >
                        Xóa quán
                      </button>
                    </div>

                    {(invalidStoresMap[group.restaurantId] || closedStoresMap[group.restaurantId]) && (
                      <div
                        className={`px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 border-b ${
                          invalidStoresMap[group.restaurantId]
                            ? 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-200'
                            : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/50 text-amber-800 dark:text-amber-200'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-semibold">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          <span>{invalidStoresMap[group.restaurantId] || closedStoresMap[group.restaurantId]}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => clearRestaurantCart(group.restaurantId)}
                          className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-[11px] shrink-0 cursor-pointer transition-colors"
                        >
                          Gỡ quán khỏi giỏ
                        </button>
                      </div>
                    )}

                    {/* Món ăn của quán */}
                    <div className="px-4 divide-y divide-gray-100 dark:divide-[rgba(240,234,224,0.08)]">
                      {group.items.map((item) => {
                        const itemId = item.cartItemId || item.menuItemId || item._id;
                        const optionTexts = formatCartItemOptionsList(item);

                        return (
                          <div key={itemId} className="py-3.5 flex items-start justify-between gap-4">
                            <div className="flex items-start gap-3 min-w-0">
                              <img
                                src={item.image || getDishImageByName(item.name)}
                                alt={item.name}
                                className="w-12 h-12 rounded-xl object-cover shrink-0 border border-gray-100 dark:border-[rgba(240,234,224,0.12)] shadow-xs mt-0.5"
                              />
                              <div className="space-y-0.5 min-w-0">
                                <p className="font-bold text-gray-900 dark:text-[#ede6d8] text-sm truncate">{item.name}</p>
                                {optionTexts.length > 0 && (
                                  <p className="text-[11px] text-gray-500 dark:text-[#ede6d8]/60 line-clamp-2">
                                    {optionTexts.join(' • ')}
                                  </p>
                                )}
                                {item.note && (
                                  <p className="text-[11px] text-amber-700 dark:text-amber-300 italic">
                                    Ghi chú: {item.note}
                                  </p>
                                )}
                                <p className="text-xs text-orange-600 dark:text-orange-400 font-extrabold pt-0.5">
                                  {Number(item.price).toLocaleString('vi-VN')} đ
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-3 pt-1 shrink-0">
                              <div className="flex items-center gap-2 bg-gray-50 dark:bg-[#24201b] border border-gray-200 dark:border-[rgba(240,234,224,0.16)] rounded-xl px-2 py-1 text-gray-900 dark:text-[#ede6d8]">
                                <button
                                  type="button"
                                  onClick={() => updateVariantQuantity(itemId, -1)}
                                  className="p-1 text-gray-600 dark:text-[#ede6d8]/75 hover:text-orange-600 dark:hover:text-orange-400 transition-colors cursor-pointer"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <span className="text-xs font-bold w-4 text-center text-gray-900 dark:text-[#ede6d8]">{item.quantity}</span>
                                <button
                                  type="button"
                                  onClick={() => updateVariantQuantity(itemId, 1)}
                                  className="p-1 text-gray-600 dark:text-[#ede6d8]/75 hover:text-orange-600 dark:hover:text-orange-400 transition-colors cursor-pointer"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              <span className="font-bold text-gray-800 dark:text-[#ede6d8] text-sm min-w-[70px] text-right whitespace-nowrap">
                                {(item.price * item.quantity).toLocaleString('vi-VN')} đ
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Tổng phụ từng quán */}
                    <div className="px-4 py-2 bg-gray-50/70 dark:bg-[#191512] border-t border-gray-100 dark:border-stone-800 flex items-center justify-between text-xs">
                      <span className="text-gray-500 dark:text-stone-400">
                        Tạm tính {group.totalItems} món
                        {storeAppliedVoucher && (
                          <span className="ml-2 font-mono font-bold text-emerald-600 dark:text-emerald-400">
                            • Mã {storeAppliedVoucher.voucher_code} (
                            {storeVoucherMeta.isShipping ? 'Giảm ship ' : ''}-
                            {storeVoucherMeta.effectiveDiscount.toLocaleString('vi-VN')}đ)
                          </span>
                        )}
                      </span>
                      <span className="font-extrabold text-gray-900 dark:text-[#ede6d8]">
                        {group.subtotal.toLocaleString('vi-VN')} đ
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Địa chỉ nhận hàng & Ghi chú cho tài xế */}
          <div className="bg-white dark:bg-[#1e1a16] rounded-3xl p-6 border border-gray-100 dark:border-[rgba(240,234,224,0.12)] shadow-sm space-y-3 transition-colors">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="font-bold text-gray-900 dark:text-[#ede6d8] text-base flex items-center gap-2">
                <MapPin className="w-5 h-5 text-orange-600 dark:text-orange-400" />
                Địa chỉ nhận hàng
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddressModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-orange-50 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-950/60 text-orange-600 dark:text-orange-300 text-xs font-bold border border-orange-200 dark:border-orange-700/50 transition-colors cursor-pointer"
                >
                  <Compass className="w-3.5 h-3.5" />
                  <span>Chọn trên bản đồ</span>
                </button>
              </div>
            </div>

            {/* Danh sách địa chỉ đã lưu (Đổi nhanh địa chỉ) */}
            {savedAddresses.length > 0 && (
              <div className="space-y-1.5 pt-0.5">
                <div className="flex items-center justify-between text-[11px] font-bold text-gray-500 dark:text-[#ede6d8]/60">
                  <span>Chọn nhanh từ sổ địa chỉ của bạn:</span>
                  <Link
                    to="/profile?tab=address"
                    target="_blank"
                    className="text-orange-600 dark:text-orange-400 hover:text-orange-700 dark:hover:text-orange-300 hover:underline"
                  >
                    + Quản lý sổ địa chỉ
                  </Link>
                </div>

                <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
                  {savedAddresses.map((addr) => {
                    const isSelected = selectedAddressId === addr._id || address === addr.fullAddress;
                    const LabelIcon = addr.label === 'Văn phòng' ? Building2 : addr.label === 'Nhà riêng' ? Home : MapPin;

                    return (
                      <button
                        key={addr._id}
                        type="button"
                        onClick={() => handleSelectSavedAddress(addr)}
                        className={`px-3 py-2 rounded-xl text-xs font-bold shrink-0 flex items-center gap-2 border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-orange-50/80 dark:bg-orange-950/40 border-orange-500 text-orange-600 dark:text-orange-300 ring-1 ring-orange-200 dark:ring-orange-500/30 shadow-xs'
                            : 'bg-gray-50/80 dark:bg-[#24201b] border-gray-200 dark:border-[rgba(240,234,224,0.14)] text-gray-700 dark:text-[#ede6d8] hover:bg-gray-100 dark:hover:bg-[#2d2721] hover:border-gray-300 dark:hover:border-[rgba(240,234,224,0.28)]'
                        }`}
                        title={addr.fullAddress}
                      >
                        <LabelIcon className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                        <span>{addr.label || 'Địa chỉ'}</span>
                        {addr.isDefault && (
                          <span className="text-[10px] bg-orange-100 dark:bg-orange-500/20 text-orange-800 dark:text-orange-200 px-1.5 py-0.5 rounded font-extrabold">
                            Mặc định
                          </span>
                        )}
                        {isSelected && <Check className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400 stroke-[3]" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <textarea
              rows={2}
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                setSelectedAddressId(null);
              }}
              className="w-full p-3 text-sm rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-[#ede6d8]/40 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 dark:focus:border-[#b5814c] transition-colors"
              placeholder="Nhập địa chỉ nhận món..."
            />

            {/* Ô Ghi chú cho tài xế giao hàng (FoodFast Standard) */}
            <div className="pt-2 border-t border-gray-100 dark:border-[rgba(240,234,224,0.1)]">
              <label className="text-xs font-semibold text-gray-700 dark:text-[#ede6d8]/85 flex items-center gap-1.5 mb-1.5">
                <Bike className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                <span>Ghi chú cho tài xế giao hàng</span>
              </label>
              <input
                type="text"
                value={driverNote}
                onChange={(e) => setDriverNote(e.target.value)}
                placeholder="VD: Gửi lễ tân, lên lầu 3, bấm chuông khi đến, gọi trước..."
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-[#ede6d8]/40 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 dark:focus:border-[#b5814c] transition-colors"
              />
            </div>
          </div>

          {/* Phương thức thanh toán */}
          <div className="bg-white dark:bg-[#1e1a16] rounded-3xl p-6 border border-gray-100 dark:border-[rgba(240,234,224,0.12)] shadow-sm space-y-3 transition-colors">
            <h2 className="font-bold text-gray-900 dark:text-[#ede6d8] text-base">Phương thức thanh toán</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  id: 'VNPAY',
                  label: 'VNPay (Sandbox)',
                  desc: 'Thẻ ATM / QR / Ngân hàng',
                  icon: QrCode,
                  badge: 'Khuyên dùng'
                },
                {
                  id: 'COD',
                  label: 'Tiền mặt (COD)',
                  desc: 'Thanh toán khi nhận hàng',
                  icon: Banknote,
                  badge: 'Tiện lợi'
                },
              ].map((m) => {
                const Icon = m.icon;
                const isSelected = paymentMethod === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPaymentMethod(m.id)}
                    className={`relative p-4 rounded-2xl border text-left transition-all flex flex-col justify-between space-y-2 cursor-pointer ${isSelected
                        ? 'border-orange-500 bg-orange-50/50 dark:bg-orange-950/35 ring-2 ring-orange-500/20'
                        : 'border-gray-200 dark:border-[rgba(240,234,224,0.14)] hover:border-gray-300 dark:hover:border-[rgba(240,234,224,0.28)] bg-white dark:bg-[#24201b]'
                      }`}
                  >
                    {m.badge && (
                      <span className="absolute -top-2.5 right-3 px-2 py-0.5 text-[9px] font-bold bg-gradient-to-r from-orange-600 to-amber-500 text-white rounded-full shadow-sm">
                        {m.badge}
                      </span>
                    )}
                    <div className="flex items-center justify-between">
                      <Icon className={`w-5 h-5 ${isSelected ? 'text-orange-600 dark:text-orange-400' : 'text-gray-400 dark:text-[#ede6d8]/50'}`} />
                      {isSelected && <CheckCircle className="w-4 h-4 text-orange-600 dark:text-orange-400" />}
                    </div>
                    <div>
                      <p className="font-bold text-xs text-gray-900 dark:text-[#ede6d8]">{m.label}</p>
                      <p className="text-[10px] text-gray-500 dark:text-[#ede6d8]/60">{m.desc}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Order Summary */}
        <div className="space-y-6">
          {/* Card Áp dụng Voucher (FoodFast Style) */}
          <div className="bg-white dark:bg-[#1e1a16] rounded-3xl p-5 sm:p-6 border border-gray-100 dark:border-[rgba(240,234,224,0.12)] shadow-sm space-y-3 overflow-hidden w-full transition-colors">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-gray-900 dark:text-[#ede6d8]">
                <Tag className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />
                <span>Mã Giảm Giá / Voucher</span>
              </div>
              <button
                type="button"
                onClick={() => setIsVoucherModalOpen(true)}
                className="inline-flex items-center gap-1 text-xs font-bold text-orange-600 dark:text-orange-300 hover:text-orange-700 dark:hover:text-orange-200 bg-orange-50 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-950/60 px-2.5 py-1 rounded-xl border border-orange-200 dark:border-orange-700/50 transition-colors shrink-0 cursor-pointer"
              >
                <Ticket className="w-3.5 h-3.5" />
                <span>Chọn từ Ví</span>
              </button>
            </div>

            {/* Chọn quán muốn áp mã khi đặt nhiều quán */}
            {selectedGroups.length > 1 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                {selectedGroups.map((g) => {
                  const isActiveTarget = targetVoucherGroup?.restaurantId === g.restaurantId;
                  const hasV = Boolean(appliedVouchersByStore[g.restaurantId]);
                  return (
                    <button
                      key={g.restaurantId}
                      type="button"
                      onClick={() => {
                        setActiveVoucherStoreId(g.restaurantId);
                        setVoucherError(null);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 border transition-colors cursor-pointer ${
                        isActiveTarget
                          ? 'bg-orange-600 text-white border-orange-600 shadow-xs'
                          : 'bg-[#f8f4ec] dark:bg-[#24201b] text-[#2b2721] dark:text-[#ede6d8]/85 border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.14)] hover:border-orange-400 dark:hover:border-orange-500/60'
                      }`}
                    >
                      {g.restaurant.name}{hasV ? ' ✓' : ''}
                    </button>
                  );
                })}
              </div>
            )}

            {appliedVouchersList.length > 0 && (
              <div className="space-y-2">
                {appliedVouchersList.map(({ restaurantId, restaurantName, voucher, isShipping, effectiveDiscount }) => (
                  <div
                    key={restaurantId}
                    className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-700/50 rounded-2xl flex items-center justify-between animate-fadeIn gap-2"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-extrabold text-sm text-emerald-700 dark:text-emerald-300 bg-white dark:bg-[#1a1714] px-2 py-0.5 rounded border border-emerald-300 dark:border-emerald-700/60">
                          {voucher.voucher_code}
                        </span>
                        <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300">
                          - {Number(effectiveDiscount).toLocaleString('vi-VN')} đ{isShipping ? ' ship' : ''}
                        </span>
                      </div>
                      <p className="text-[11px] text-emerald-700 dark:text-emerald-300/80 truncate">
                        {selectedGroups.length > 1 ? `${restaurantName} • ` : ''}
                        {isShipping
                          ? 'Giảm phí vận chuyển • Tài trợ FoodFast'
                          : voucher.issuer_type === 'STORE'
                          ? 'Ưu đãi riêng của Quán'
                          : 'Ưu đãi tài trợ bởi FoodFast'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveVoucher(restaurantId)}
                      className="shrink-0 text-xs font-semibold text-red-500 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 px-2 py-1 rounded-lg hover:bg-white dark:hover:bg-[#1a1714] transition-colors cursor-pointer"
                    >
                      Gỡ bỏ
                    </button>
                  </div>
                ))}
              </div>
            )}

            {!appliedVoucher && (
              <div className="space-y-2 w-full">
                <div className="flex items-center gap-2 w-full">
                  <div className="relative flex-1 min-w-0">
                    <input
                      type="text"
                      value={voucherCode}
                      onChange={(e) => setVoucherCode(e.target.value.toUpperCase())}
                      placeholder="VD: FREESHIP50..."
                      className="w-full px-3 py-2 text-xs sm:text-sm uppercase font-mono tracking-wider rounded-xl border border-gray-200 dark:border-[rgba(240,234,224,0.16)] bg-white dark:bg-[#1f1b17] text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-[#ede6d8]/40 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 dark:focus:border-[#b5814c] truncate transition-colors"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => handleApplyVoucher()}
                    disabled={applyingVoucher || !voucherCode.trim()}
                    className="shrink-0 whitespace-nowrap px-3.5 sm:px-4 py-2 bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white font-bold text-xs sm:text-sm rounded-xl transition-all shadow-sm cursor-pointer"
                  >
                    {applyingVoucher ? 'Đang áp dụng...' : 'Áp dụng'}
                  </button>
                </div>
                {voucherError && (
                  <p className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{voucherError}</span>
                  </p>
                )}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <span className="text-[10px] text-gray-400 dark:text-[#ede6d8]/50 self-center">Gợi ý:</span>
                  {['FREESHIP50', 'QUANNGON20', 'FOODFAST10'].map((code) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => handleApplyVoucher(code)}
                      className="text-[10px] font-mono bg-orange-50 dark:bg-orange-950/40 text-orange-600 dark:text-orange-300 hover:bg-orange-100 dark:hover:bg-orange-950/70 px-2 py-0.5 rounded border border-orange-200/60 dark:border-orange-700/50 transition-colors cursor-pointer"
                    >
                      {code}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Card Dùng Xu tích lũy (FoodFast Coins) */}
          <div className="bg-white dark:bg-[#1e1a16] rounded-3xl p-5 sm:p-6 border border-gray-100 dark:border-[rgba(240,234,224,0.12)] shadow-sm space-y-3 transition-colors">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-gray-900 dark:text-[#ede6d8]">
                <span className="w-5 h-5 rounded-full bg-amber-400 text-amber-950 font-black text-[11px] flex items-center justify-center border border-amber-500 shadow-xs">
                  F
                </span>
                <span>Dùng FoodFast Xu</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={useCoins}
                  disabled={userCoins <= 0}
                  onChange={(e) => setUseCoins(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-gray-200 dark:bg-[#332c25] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 dark:after:border-transparent after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-500"></div>
              </label>
            </div>
            <div className="flex items-center justify-between text-xs text-gray-600 dark:text-[#ede6d8]/75 pt-1">
              <span>Khả dụng: <strong className="text-amber-600 dark:text-amber-400 font-extrabold">{userCoins.toLocaleString('vi-VN')}</strong> Xu</span>
              <span className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50">1 Xu = 1 VNĐ</span>
            </div>
            {useCoins && coinDiscountAmount > 0 && (
              <div className="p-2.5 bg-amber-50 dark:bg-amber-950/40 rounded-xl border border-amber-200 dark:border-amber-700/50 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between animate-fadeIn">
                <span>Đã áp dụng trừ trực tiếp:</span>
                <span className="font-extrabold text-amber-700 dark:text-amber-300">-{coinDiscountAmount.toLocaleString('vi-VN')} đ</span>
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-[#1e1a16] rounded-3xl p-6 border border-gray-100 dark:border-[rgba(240,234,224,0.12)] shadow-sm space-y-4 sticky top-24 transition-colors">
            <h2 className="font-bold text-gray-900 dark:text-[#ede6d8] text-base">Chi tiết thanh toán</h2>

            <div className="space-y-2 text-sm">
              <div className="flex justify-between text-gray-500 dark:text-[#ede6d8]/70">
                <span>Tiền món ăn ({selectedTotalItems} món{selectedGroups.length > 1 ? ` • ${selectedGroups.length} quán` : ''})</span>
                <span className="font-medium text-gray-900 dark:text-[#ede6d8] whitespace-nowrap">{selectedFoodSubtotal.toLocaleString('vi-VN')} đ</span>
              </div>
              {foodVouchersList.map(({ restaurantId, restaurantName, voucher, effectiveDiscount }) => (
                <div key={restaurantId} className="flex justify-between text-emerald-600 dark:text-emerald-400 font-semibold animate-fadeIn gap-2">
                  <span className="truncate">
                    Giảm giá ({voucher.voucher_code}{selectedGroups.length > 1 ? ` • ${restaurantName}` : ''})
                  </span>
                  <span className="whitespace-nowrap shrink-0">- {Number(effectiveDiscount).toLocaleString('vi-VN')} đ</span>
                </div>
              ))}
              {useCoins && coinDiscountAmount > 0 && (
                <div className="flex justify-between text-amber-600 dark:text-amber-400 font-semibold animate-fadeIn">
                  <span className="flex items-center gap-1">
                    <Coins className="w-3.5 h-3.5 text-amber-500" />
                    <span>Dùng FoodFast Xu</span>
                  </span>
                  <span className="whitespace-nowrap">- {coinDiscountAmount.toLocaleString('vi-VN')} đ</span>
                </div>
              )}
              <div className="space-y-1.5 pt-1 border-t border-dashed border-gray-200 dark:border-[rgba(240,234,224,0.14)]">
                <div className="flex justify-between items-center text-gray-700 dark:text-[#ede6d8]/85 font-medium gap-2">
                  <span className="flex items-center gap-1.5">
                    <span>
                      {selectedGroups.length > 1
                        ? `Tổng phí vận chuyển (${selectedGroups.length} quán)`
                        : `Phí vận chuyển (${shippingByStoreMap[selectedGroups[0]?.restaurantId]?.distanceKm ?? estimatedDistance} km)`}
                    </span>
                  </span>
                  <span className="font-bold text-gray-900 dark:text-[#ede6d8] whitespace-nowrap shrink-0 flex items-center gap-1.5">
                    {totalShippingVoucherDiscount > 0 ? (
                      <>
                        <span className="text-xs font-normal text-gray-400 dark:text-[#ede6d8]/45 line-through">
                          {currentShippingFee.toLocaleString('vi-VN')} đ
                        </span>
                        <span className="text-emerald-600 dark:text-emerald-400 font-extrabold">
                          {netShippingFee === 0 ? 'Miễn phí' : `${netShippingFee.toLocaleString('vi-VN')} đ`}
                        </span>
                      </>
                    ) : (
                      `${currentShippingFee.toLocaleString('vi-VN')} đ`
                    )}
                  </span>
                </div>
                {shippingVouchersList.map(({ restaurantId, restaurantName, voucher, effectiveDiscount }) => (
                  <div key={`ship_${restaurantId}`} className="flex justify-between text-emerald-600 dark:text-emerald-400 font-semibold text-xs animate-fadeIn gap-2">
                    <span className="truncate flex items-center gap-1">
                      <Bike className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Giảm phí ship ({voucher.voucher_code}{selectedGroups.length > 1 ? ` • ${restaurantName}` : ''})
                      </span>
                    </span>
                    <span className="whitespace-nowrap shrink-0">- {Number(effectiveDiscount).toLocaleString('vi-VN')} đ</span>
                  </div>
                ))}

                {(() => {
                  const firstFeeData = shippingByStoreMap[selectedGroups[0]?.restaurantId]?.feeData || shippingFeeData;
                  const timeSurcharge = firstFeeData?.surcharges?.time;
                  const weatherSurcharge = firstFeeData?.surcharges?.weather;

                  if (selectedGroups.length > 1) {
                    return (
                      <div className="text-[11px] space-y-1.5 text-gray-500 dark:text-[#ede6d8]/65 bg-gray-50 dark:bg-[#24201b] p-2.5 rounded-xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)]">
                        {selectedGroups.map((g) => {
                          const info = shippingByStoreMap[g.restaurantId];
                          const dist = info?.distanceKm ?? estimatedDistance;
                          const fee = info?.feeData?.totalShippingFee ?? 16000;
                          const base = info?.feeData?.baseFee ?? fee;
                          return (
                            <div key={g.restaurantId} className="flex justify-between gap-2">
                              <span className="truncate">• {g.restaurant.name} ({dist} km • gốc {base.toLocaleString('vi-VN')}đ):</span>
                              <span className="font-medium text-gray-700 dark:text-[#ede6d8] whitespace-nowrap shrink-0">
                                {fee.toLocaleString('vi-VN')} đ
                              </span>
                            </div>
                          );
                        })}

                        {timeSurcharge?.amount > 0 && (
                          <div className="flex justify-between items-start gap-2 pt-1 border-t border-gray-200/70 dark:border-stone-700/60 text-amber-700 dark:text-amber-300 font-medium animate-fadeIn">
                            <span className="flex items-start gap-1">
                              <Moon className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                              <span>{timeSurcharge.reason} (×{selectedGroups.length} quán):</span>
                            </span>
                            <span className="whitespace-nowrap shrink-0 font-semibold">
                              +{(timeSurcharge.amount * selectedGroups.length).toLocaleString('vi-VN')} đ
                            </span>
                          </div>
                        )}

                        {weatherSurcharge?.amount > 0 && (
                          <div className="flex justify-between items-start gap-2 text-blue-700 dark:text-blue-300 font-medium animate-fadeIn">
                            <span className="flex items-start gap-1">
                              <CloudRain className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                              <span>{weatherSurcharge.reason} (×{selectedGroups.length} quán):</span>
                            </span>
                            <span className="whitespace-nowrap shrink-0 font-semibold">
                              +{(weatherSurcharge.amount * selectedGroups.length).toLocaleString('vi-VN')} đ
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  }

                  return firstFeeData ? (
                    <div className="text-[11px] space-y-1 text-gray-500 dark:text-[#ede6d8]/65 bg-gray-50 dark:bg-[#24201b] p-2.5 rounded-xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)]">
                      <div className="flex justify-between gap-2">
                        <span>• Cước cơ bản ({shippingByStoreMap[selectedGroups[0]?.restaurantId]?.distanceKm ?? estimatedDistance} km):</span>
                        <span className="font-medium text-gray-700 dark:text-[#ede6d8] whitespace-nowrap shrink-0">{firstFeeData.baseFee.toLocaleString('vi-VN')} đ</span>
                      </div>

                      {timeSurcharge?.amount > 0 && (
                        <div className="flex justify-between items-start gap-2 text-amber-700 dark:text-amber-300 font-medium animate-fadeIn">
                          <span className="flex items-start gap-1">
                            <Moon className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                            <span>{timeSurcharge.reason}:</span>
                          </span>
                          <span className="whitespace-nowrap shrink-0 font-semibold">+{timeSurcharge.amount.toLocaleString('vi-VN')} đ</span>
                        </div>
                      )}

                      {weatherSurcharge?.amount > 0 && (
                        <div className="flex justify-between items-start gap-2 text-blue-700 dark:text-blue-300 font-medium animate-fadeIn">
                          <span className="flex items-start gap-1">
                            <CloudRain className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                            <span>{weatherSurcharge.reason}:</span>
                          </span>
                          <span className="whitespace-nowrap shrink-0 font-semibold">+{weatherSurcharge.amount.toLocaleString('vi-VN')} đ</span>
                        </div>
                      )}
                    </div>
                  ) : null;
                })()}
              </div>

              {/* Box Demo Simulator dành cho Giảng viên / Hội đồng */}
              <div className="p-3 bg-gradient-to-br from-amber-50/90 to-orange-50/90 dark:from-amber-950/35 dark:to-orange-950/30 rounded-2xl border border-amber-300/70 dark:border-amber-600/40 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-bold text-amber-950 dark:text-amber-200">
                  <span className="flex items-center gap-1">
                    <Zap className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                    <span>Mô phỏng Demo Hội đồng (Surge Pricing)</span>
                  </span>
                  {(demoHour !== null || demoRain !== null) && (
                    <button
                      type="button"
                      onClick={() => { setDemoHour(null); setDemoRain(null); }}
                      className="text-[10px] text-amber-800 dark:text-amber-300 hover:text-amber-950 dark:hover:text-amber-100 underline flex items-center gap-0.5 shrink-0 cursor-pointer"
                    >
                      <RefreshCw className="w-2.5 h-2.5" /> Thực tế
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setDemoRain(demoRain === true ? null : true)}
                    className={`px-2 py-2 rounded-lg border flex items-center justify-center gap-1 transition-all whitespace-nowrap cursor-pointer ${demoRain === true
                        ? 'bg-blue-600 text-white font-bold border-blue-600 shadow-sm'
                        : 'bg-white dark:bg-[#24201b] hover:bg-blue-50/70 dark:hover:bg-[#2f2922] text-gray-800 dark:text-[#ede6d8] border-gray-200 dark:border-[rgba(240,234,224,0.16)] hover:border-blue-400'
                      }`}
                  >
                    <CloudRain className="w-3 h-3 shrink-0" />
                    <span>{demoRain === true ? 'Đang mưa (+5k)' : 'Mô phỏng mưa'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDemoRain(demoRain === false ? null : false)}
                    className={`px-2 py-2 rounded-lg border flex items-center justify-center gap-1 transition-all whitespace-nowrap cursor-pointer ${demoRain === false
                        ? 'bg-emerald-600 text-white font-bold border-emerald-600 shadow-sm'
                        : 'bg-white dark:bg-[#24201b] hover:bg-emerald-50/70 dark:hover:bg-[#2f2922] text-gray-800 dark:text-[#ede6d8] border-gray-200 dark:border-[rgba(240,234,224,0.16)] hover:border-emerald-400'
                      }`}
                  >
                    <Sun className="w-3 h-3 shrink-0" />
                    <span>{demoRain === false ? 'Tạnh ráo (+0k)' : 'Nắng ráo (+0k)'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDemoHour(demoHour === 15 ? null : 15)}
                    className={`px-2 py-2 rounded-lg border flex items-center justify-center gap-1 transition-all whitespace-nowrap cursor-pointer ${demoHour === 15
                        ? 'bg-teal-600 text-white font-bold border-teal-600 shadow-sm'
                        : 'bg-white dark:bg-[#24201b] hover:bg-teal-50/70 dark:hover:bg-[#2f2922] text-gray-800 dark:text-[#ede6d8] border-gray-200 dark:border-[rgba(240,234,224,0.16)] hover:border-teal-400'
                      }`}
                  >
                    <Clock className="w-3 h-3 shrink-0" />
                    <span>{demoHour === 15 ? 'Thường 15h (+0k)' : 'Giờ thường 15h'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDemoHour(demoHour === 23 ? null : 23)}
                    className={`px-2 py-2 rounded-lg border flex items-center justify-center gap-1 transition-all whitespace-nowrap cursor-pointer ${demoHour === 23
                        ? 'bg-indigo-600 text-white font-bold border-indigo-600 shadow-sm'
                        : 'bg-white dark:bg-[#24201b] hover:bg-indigo-50/70 dark:hover:bg-[#2f2922] text-gray-800 dark:text-[#ede6d8] border-gray-200 dark:border-[rgba(240,234,224,0.16)] hover:border-indigo-400'
                      }`}
                  >
                    <Moon className="w-3 h-3 shrink-0" />
                    <span>{demoHour === 23 ? 'Đêm 23h (+8k)' : 'Mô phỏng 23h'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDemoHour(demoHour === 12 ? null : 12)}
                    className={`px-2 py-2 rounded-lg border flex items-center justify-center gap-1 transition-all whitespace-nowrap cursor-pointer ${demoHour === 12
                        ? 'bg-amber-600 text-white font-bold border-amber-600 shadow-sm'
                        : 'bg-white dark:bg-[#24201b] hover:bg-amber-50/70 dark:hover:bg-[#2f2922] text-gray-800 dark:text-[#ede6d8] border-gray-200 dark:border-[rgba(240,234,224,0.16)] hover:border-amber-400'
                      }`}
                  >
                    <Sun className="w-3 h-3 shrink-0" />
                    <span>{demoHour === 12 ? 'Trưa 12h (+5k)' : 'Cao điểm trưa'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDemoHour(demoHour === 19 ? null : 19)}
                    className={`px-2 py-2 rounded-lg border flex items-center justify-center gap-1 transition-all whitespace-nowrap cursor-pointer ${demoHour === 19
                        ? 'bg-orange-600 text-white font-bold border-orange-600 shadow-sm'
                        : 'bg-white dark:bg-[#24201b] hover:bg-orange-50/70 dark:hover:bg-[#2f2922] text-gray-800 dark:text-[#ede6d8] border-gray-200 dark:border-[rgba(240,234,224,0.16)] hover:border-orange-400'
                      }`}
                  >
                    <Sun className="w-3 h-3 shrink-0" />
                    <span>{demoHour === 19 ? 'Tối 19h (+5k)' : 'Cao điểm tối'}</span>
                  </button>
                </div>
              </div>

              <div className="pt-3 border-t border-gray-100 dark:border-[rgba(240,234,224,0.12)] flex justify-between items-baseline gap-2">
                <span className="font-bold text-gray-900 dark:text-[#ede6d8] whitespace-nowrap">Tổng thanh toán</span>
                <span className="text-xl sm:text-2xl font-extrabold text-orange-600 dark:text-orange-400 whitespace-nowrap">
                  {payableTotal.toLocaleString('vi-VN')} đ
                </span>
              </div>
            </div>

            {/* Xác thực SMS SĐT 1 lần trước khi đặt đơn (khi đã cấu hình Firebase) */}
            {isAuthenticated && isFirebasePhoneConfigured && !user?.phoneVerified && (
              <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-700/50 space-y-2.5">
                <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
                  Xác thực SĐT 1 lần để bảo vệ đơn hàng &amp; chống spam
                </p>
                <PhoneVerificationBox
                  phone={checkoutPhone}
                  onPhoneChange={setCheckoutPhone}
                  isVerified={false}
                  purpose="CHECKOUT"
                  syncWithBackend={true}
                  compact={true}
                  stacked={true}
                  label="Số điện thoại nhận hàng"
                  onVerified={({ phone, token, user: updatedUser }) => {
                    setCheckoutPhone(phone);
                    if (token && updatedUser) {
                      loginWithToken(token, updatedUser);
                    }
                    setError(null);
                  }}
                />
              </div>
            )}

            <button
              onClick={handlePlaceOrder}
              disabled={loading || selectedGroups.length === 0 || (isFirebasePhoneConfigured && isAuthenticated && !user?.phoneVerified)}
              className="w-full py-3.5 bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-700 hover:to-amber-700 text-white font-extrabold text-sm rounded-xl shadow-lg shadow-orange-600/30 transition-all disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading ? (
                <>Đang phát sự kiện tạo đơn...</>
              ) : selectedGroups.length > 1 ? (
                <>Xác nhận đặt {selectedGroups.length} đơn hàng →</>
              ) : (
                <>Xác nhận đặt hàng →</>
              )}
            </button>

            <p className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50 text-center leading-relaxed">
              * Hệ thống tự động xác thực thanh toán và kết nối tài xế giao hàng ngay sau khi đặt đơn.
            </p>
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* THANH CỐ ĐỊNH ĐẶT HÀNG TRÊN MOBILE (Fixed Mobile Checkout Bar) */}
      {/* =================================================================== */}
      <div className="sm:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#fffdfa]/95 dark:bg-[#1c1916]/95 backdrop-blur-md border-t border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] p-3 px-4 shadow-[0_-4px_20px_rgba(0,0,0,0.1)] pb-[env(safe-area-inset-bottom,12px)] transition-colors">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <span className="text-[11px] text-gray-500 dark:text-gray-400 font-medium block">
              Tổng thanh toán{selectedGroups.length > 1 ? ` (${selectedGroups.length} quán)` : ''}
            </span>
            <span className="text-lg font-black text-orange-600 dark:text-orange-400 whitespace-nowrap">
              {payableTotal.toLocaleString('vi-VN')} đ
            </span>
          </div>

          <button
            onClick={handlePlaceOrder}
            disabled={loading || selectedGroups.length === 0 || (isFirebasePhoneConfigured && isAuthenticated && !user?.phoneVerified)}
            className="flex-1 max-w-[210px] py-3 px-4 bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-700 hover:to-amber-700 text-white font-extrabold text-sm rounded-xl shadow-lg shadow-orange-600/30 active:scale-98 transition-all disabled:opacity-60 flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
          >
            {loading ? 'Đang tạo đơn...' : selectedGroups.length > 1 ? `Đặt ${selectedGroups.length} đơn →` : 'Đặt đơn hàng →'}
          </button>
        </div>
      </div>

      {/* Modal chọn địa chỉ trên bản đồ */}
      <AddressPickerModal
        isOpen={isAddressModalOpen}
        onClose={() => setIsAddressModalOpen(false)}
        currentLocation={userCoord}
        onSelectLocation={(loc) => {
          setManualLocation(loc);
          setAddress(loc.address);
        }}
      />

      {/* Modal chọn Voucher từ ví FoodFast */}
      <VoucherPickerModal
        isOpen={isVoucherModalOpen}
        onClose={() => setIsVoucherModalOpen(false)}
        vouchers={vouchersList.filter(
          (v) => !v.store_id || !targetVoucherGroup?.restaurantId || String(v.store_id) === String(targetVoucherGroup.restaurantId)
        )}
        currentAppliedCode={appliedVoucher?.voucher_code}
        onSelectVoucher={handleSelectVoucherFromModal}
        currentTotal={targetVoucherGroup?.subtotal || 0}
      />
    </div>
  );
}

