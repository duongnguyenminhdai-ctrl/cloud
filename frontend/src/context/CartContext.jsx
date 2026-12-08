import React, { createContext, useContext, useState, useEffect } from 'react';
import { useAuth } from './AuthContext';

const CartContext = createContext(null);

export const CartProvider = ({ children }) => {
  const { user, isAuthenticated } = useAuth();
  const userId = user?.id || user?.userId || user?._id || user?.email;

  const [cartItems, setCartItems] = useState([]);
  const [currentRestaurant, setCurrentRestaurant] = useState(null);

  // Đồng bộ giỏ hàng theo trạng thái xác thực của người dùng
  useEffect(() => {
    if (!isAuthenticated || !userId) {
      // Khi CHƯA ĐĂNG NHẬP: Giỏ hàng bắt buộc rỗng 100%
      setCartItems([]);
      setCurrentRestaurant(null);
      // Dọn dẹp các key giỏ hàng vãng lai cũ nếu có
      localStorage.removeItem('cart_items');
      localStorage.removeItem('cart_restaurant');
    } else {
      // Khi ĐÃ ĐĂNG NHẬP: Tải giỏ hàng riêng biệt theo userId
      try {
        const userCartKey = `cart_items_${userId}`;
        const userRestKey = `cart_restaurant_${userId}`;
        const savedItems = localStorage.getItem(userCartKey) || localStorage.getItem('cart_items');
        const savedRest = localStorage.getItem(userRestKey) || localStorage.getItem('cart_restaurant');

        setCartItems(savedItems ? JSON.parse(savedItems) : []);
        setCurrentRestaurant(savedRest ? JSON.parse(savedRest) : null);

        // Xóa key dùng chung để tránh rò rỉ dữ liệu giữa các phiên
        localStorage.removeItem('cart_items');
        localStorage.removeItem('cart_restaurant');
      } catch {
        setCartItems([]);
        setCurrentRestaurant(null);
      }
    }
  }, [isAuthenticated, userId]);

  // Lưu giỏ hàng vào LocalStorage riêng của từng user
  useEffect(() => {
    if (isAuthenticated && userId) {
      const userCartKey = `cart_items_${userId}`;
      const userRestKey = `cart_restaurant_${userId}`;

      if (cartItems.length > 0) {
        localStorage.setItem(userCartKey, JSON.stringify(cartItems));
        if (currentRestaurant) {
          localStorage.setItem(userRestKey, JSON.stringify(currentRestaurant));
        }
      } else {
        localStorage.removeItem(userCartKey);
        localStorage.removeItem(userRestKey);
      }
    }
  }, [cartItems, currentRestaurant, isAuthenticated, userId]);

  // Thêm món vào giỏ hàng (Hỗ trợ đặt nhiều quán cùng lúc)
  const addToCart = (item, restaurant) => {
    if (!isAuthenticated) {
      alert('Vui lòng đăng nhập để thêm món vào giỏ hàng và đặt món!');
      window.location.href = '/login';
      return false;
    }

    const addQty = Number(item.quantity) || 1;
    const restId = String(restaurant?._id || restaurant?.id || item.restaurantId || '').trim() || 'unknown';
    const rawKey = item.cartItemId || item.menuItemId || item._id;
    const targetKey = String(rawKey).startsWith(`${restId}__`) ? rawKey : `${restId}__${rawKey}`;
    const restLat = restaurant?.lat ?? restaurant?.latitude ?? item.restaurantLat;
    const restLng = restaurant?.lng ?? restaurant?.longitude ?? item.restaurantLng;

    if (restId !== 'unknown') {
      setCurrentRestaurant({
        ...(restaurant || {}),
        _id: restId,
        name: restaurant?.name || item.restaurantName || 'Cửa hàng',
        image: restaurant?.image || item.restaurantImage || '',
        address: restaurant?.address || item.restaurantAddress || '',
        lat: restLat,
        lng: restLng
      });
    }

    setCartItems((prevItems) => {
      const existingIndex = prevItems.findIndex((i) => {
        const iRestId = i.restaurantId || currentRestaurant?._id;
        const iKey = i.cartItemId || i.menuItemId || i._id;
        return iKey === targetKey || (iRestId === restId && iKey === rawKey);
      });

      if (existingIndex > -1) {
        const newItems = [...prevItems];
        const prevItem = newItems[existingIndex];
        newItems[existingIndex] = {
          ...prevItem,
          cartItemId: targetKey,
          restaurantId: prevItem.restaurantId && prevItem.restaurantId !== 'unknown' ? prevItem.restaurantId : restId,
          restaurantName: restaurant?.name || prevItem.restaurantName || 'Cửa hàng',
          restaurantImage: restaurant?.image || prevItem.restaurantImage || '',
          restaurantAddress: restaurant?.address || prevItem.restaurantAddress || '',
          restaurantLat: restLat ?? prevItem.restaurantLat,
          restaurantLng: restLng ?? prevItem.restaurantLng,
          quantity: (Number(prevItem.quantity) || 1) + addQty,
        };
        return newItems;
      } else {
        return [
          ...prevItems,
          {
            ...item,
            cartItemId: targetKey,
            menuItemId: item.menuItemId || item._id,
            restaurantId: restId,
            restaurantName: restaurant?.name || item.restaurantName || 'Cửa hàng',
            restaurantImage: restaurant?.image || item.restaurantImage || '',
            restaurantAddress: restaurant?.address || item.restaurantAddress || '',
            restaurantLat: restLat,
            restaurantLng: restLng,
            quantity: addQty,
          }
        ];
      }
    });

    return true;
  };

  // Giảm bớt số lượng hoặc xóa món
  const removeFromCart = (itemId, restaurantId = null) => {
    setCartItems((prevItems) => {
      const isMatch = (i) => {
        const iRestId = i.restaurantId || currentRestaurant?._id;
        if (restaurantId && iRestId !== restaurantId) return false;
        return (i.cartItemId || i.menuItemId || i._id) === itemId || (restaurantId && (i.menuItemId || i._id) === itemId);
      };
      const existing = prevItems.find(isMatch);
      if (existing && existing.quantity > 1) {
        return prevItems.map((i) =>
          isMatch(i) ? { ...i, quantity: i.quantity - 1 } : i
        );
      }
      const filtered = prevItems.filter((i) => !isMatch(i));
      if (filtered.length === 0) {
        setCurrentRestaurant(null);
      }
      return filtered;
    });
  };

  // Lấy tất cả biến thể của một món ăn cụ thể đang có trong giỏ hàng (Chuẩn FoodFast)
  const getDishVariants = (menuItemId, dishName, restaurantId = null) => {
    return cartItems.filter((i) => {
      if (restaurantId && (i.restaurantId || currentRestaurant?._id) !== restaurantId) {
        return false;
      }
      const matchId = menuItemId && (i.menuItemId === menuItemId || i._id === menuItemId);
      const matchName = dishName && i.name === dishName;
      return matchId || matchName;
    });
  };

  // Tính tổng số lượng của tất cả các biến thể của món ăn trong giỏ
  const getDishTotalQuantity = (menuItemId, dishName, restaurantId = null) => {
    const variants = getDishVariants(menuItemId, dishName, restaurantId);
    return variants.reduce((sum, i) => sum + (Number(i.quantity) || 1), 0);
  };

  // Tăng/giảm số lượng của một biến thể cụ thể
  const updateVariantQuantity = (cartItemId, delta) => {
    setCartItems((prevItems) => {
      const index = prevItems.findIndex(
        (i) => (i.cartItemId || i._id) === cartItemId
      );
      if (index === -1) return prevItems;

      const currentItem = prevItems[index];
      const newQty = (currentItem.quantity || 1) + delta;

      if (newQty <= 0) {
        const remaining = prevItems.filter((_, idx) => idx !== index);
        if (remaining.length === 0) {
          setCurrentRestaurant(null);
        }
        return remaining;
      } else {
        const next = [...prevItems];
        next[index] = { ...currentItem, quantity: newQty };
        return next;
      }
    });
  };

  // Cập nhật trực tiếp số lượng
  const updateQuantity = (itemId, quantity) => {
    if (quantity <= 0) {
      removeFromCart(itemId);
      return;
    }
    setCartItems((prevItems) =>
      prevItems.map((i) =>
        (i.cartItemId || i.menuItemId || i._id) === itemId ? { ...i, quantity } : i
      )
    );
  };

  // Xóa toàn bộ giỏ hàng
  const clearCart = () => {
    setCartItems([]);
    setCurrentRestaurant(null);
    if (userId) {
      localStorage.removeItem(`cart_items_${userId}`);
      localStorage.removeItem(`cart_restaurant_${userId}`);
    }
    localStorage.removeItem('cart_items');
    localStorage.removeItem('cart_restaurant');
  };

  // Tính tổng tiền & tổng số lượng món (Nếu chưa đăng nhập luôn trả về 0)
  const totalPrice = isAuthenticated
    ? cartItems.reduce(
        (sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 1),
        0
      )
    : 0;

  const totalItems = isAuthenticated
    ? cartItems.reduce(
        (sum, item) => sum + (Number(item.quantity) || 1),
        0
      )
    : 0;

  // Cập nhật thông tin quán mới nhất vào giỏ (khi quán vừa đổi tên, ảnh, địa chỉ hoặc tọa độ)
  const syncRestaurantSnapshots = (storeMap = {}) => {
    if (!storeMap || typeof storeMap !== 'object') return;
    setCartItems((prevItems) => {
      let changed = false;
      const nextItems = prevItems.map((it) => {
        const rid = String(it.restaurantId || currentRestaurant?._id || '');
        const fresh = storeMap[rid];
        if (!fresh) return it;
        const nextName = fresh.name || it.restaurantName;
        const nextImg = fresh.image ?? it.restaurantImage;
        const nextAddr = fresh.address || it.restaurantAddress;
        const nextLat = fresh.latitude ?? fresh.lat ?? it.restaurantLat;
        const nextLng = fresh.longitude ?? fresh.lng ?? it.restaurantLng;
        if (
          nextName !== it.restaurantName ||
          nextImg !== it.restaurantImage ||
          nextAddr !== it.restaurantAddress ||
          nextLat !== it.restaurantLat ||
          nextLng !== it.restaurantLng
        ) {
          changed = true;
          return {
            ...it,
            restaurantName: nextName,
            restaurantImage: nextImg,
            restaurantAddress: nextAddr,
            restaurantLat: nextLat,
            restaurantLng: nextLng
          };
        }
        return it;
      });
      return changed ? nextItems : prevItems;
    });

    setCurrentRestaurant((prevRest) => {
      const rid = String(prevRest?._id || '');
      const fresh = storeMap[rid];
      if (!fresh) return prevRest;
      return {
        ...prevRest,
        ...fresh,
        lat: fresh.latitude ?? fresh.lat ?? prevRest.lat,
        lng: fresh.longitude ?? fresh.lng ?? prevRest.lng
      };
    });
  };

  // Xóa giỏ hàng của riêng một quán cụ thể (khi đặt xong quán đó hoặc khách xóa nhóm quán)
  const clearRestaurantCart = (restaurantId) => {
    if (!restaurantId) return;
    setCartItems((prevItems) => {
      const remaining = prevItems.filter(
        (i) => (i.restaurantId || currentRestaurant?._id) !== restaurantId
      );
      if (remaining.length === 0) {
        setCurrentRestaurant(null);
      } else if (currentRestaurant?._id === restaurantId) {
        const nextFirst = remaining[0];
        setCurrentRestaurant({
          _id: nextFirst.restaurantId || 'unknown',
          name: nextFirst.restaurantName || 'Cửa hàng',
          image: nextFirst.restaurantImage || '',
          address: nextFirst.restaurantAddress || '',
          lat: nextFirst.restaurantLat,
          lng: nextFirst.restaurantLng,
        });
      }
      return remaining;
    });
  };

  const effectiveCartItems = isAuthenticated ? cartItems : [];
  const cartGroupsMap = {};
  effectiveCartItems.forEach((item) => {
    const restId = item.restaurantId || currentRestaurant?._id || 'unknown';
    if (!cartGroupsMap[restId]) {
      const isFallbackRest = currentRestaurant && currentRestaurant._id === restId;
      cartGroupsMap[restId] = {
        restaurantId: restId,
        restaurant: {
          _id: restId,
          name: item.restaurantName || (isFallbackRest ? currentRestaurant.name : 'Cửa hàng'),
          image: item.restaurantImage || (isFallbackRest ? currentRestaurant.image : ''),
          address: item.restaurantAddress || (isFallbackRest ? currentRestaurant.address : ''),
          lat: item.restaurantLat ?? (isFallbackRest ? currentRestaurant.lat : undefined),
          lng: item.restaurantLng ?? (isFallbackRest ? currentRestaurant.lng : undefined),
        },
        items: [],
        subtotal: 0,
        totalItems: 0,
      };
    }
    const qty = Number(item.quantity) || 1;
    cartGroupsMap[restId].items.push(item);
    cartGroupsMap[restId].subtotal += (Number(item.price) || 0) * qty;
    cartGroupsMap[restId].totalItems += qty;
  });
  const cartGroups = Object.values(cartGroupsMap);

  return (
    <CartContext.Provider
      value={{
        cartItems: effectiveCartItems,
        cartGroups,
        currentRestaurant: isAuthenticated ? (currentRestaurant || cartGroups[0]?.restaurant || null) : null,
        totalPrice,
        totalItems,
        subtotal: totalPrice,
        addToCart,
        removeFromCart,
        updateQuantity,
        getDishVariants,
        getDishTotalQuantity,
        updateVariantQuantity,
        clearRestaurantCart,
        clearCart,
        syncRestaurantSnapshots,
      }}
    >
      {children}
    </CartContext.Provider>
  );
};

export const useCart = () => {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart phải được sử dụng bên trong CartProvider');
  }
  return context;
};
