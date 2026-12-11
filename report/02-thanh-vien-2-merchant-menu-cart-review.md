# 02. SỔ TAY ÔN TẬP & VẤN ĐÁP — THÀNH VIÊN 2: ĐINH TRUNG KIÊN (`N23DCCN033`)
## Phân hệ: Restaurant Service, Thực đơn & Topping, Voucher, Ví Đối tác (+ Giỏ hàng Đa quán & Đánh giá 1.000 Xu)

> **Thành viên phụ trách:** **Đinh Trung Kiên — `N23DCCN033`**
> **Phạm vi phụ trách (theo `BAO_CAO_CUOI_KY.docx`):** Bạn làm chủ toàn bộ **Restaurant Service, Thực đơn, Voucher và Ví đối tác** (bao gồm Tài chính Ví đối tác, gửi yêu cầu rút tiền kèm ghi chú về Admin và **Thống kê doanh thu Ngày/Tháng/Năm + Lịch chọn khoảng thời gian**) cùng **Hành trình chọn món → bỏ giỏ nhiều quán → áp Voucher (món & phí ship) → Đánh giá nhận 1.000 Xu** của Khách hàng trong `restaurant-service` (`restaurant_db`) và Frontend tương ứng.

---

## 1. Bản đồ File Mã nguồn Cần Thuộc lòng

### 1.1 Backend (`services/restaurant-service/`)
| File | Nhiệm vụ & Hàm trọng yếu cần mở ngay khi bị hỏi |
| :--- | :--- |
| `services/restaurant-service/src/models/Restaurant.js` | Schema quán ăn: `ownerId`, `status` (`PENDING`/`ACTIVE`/`REJECTED`/`BANNED`), `merchantType` (`HOUSEHOLD`/`INDIVIDUAL`/`ENTERPRISE`), `commissionRate` (mặc định `0.25`), `categories[]`, `toppingGroups[]`, `menuItems[]` (chứa `linkedToppingGroupIds`, `customization`, `isAvailable`), `operatingStatus` (`isOpen`, `isBusy`, `busyUntil`), `wallet` (số dư, lịch sử giao dịch, PIN hash bcrypt, `pinFailedAttempts`), `rating`, `review_count`. |
| `services/restaurant-service/src/controllers/restaurantController.js` | Onboarding & vận hành quán: `registerStore`, `getStoreStatus`, `getMyStore`, `updateMyStore` (cho phép chủ quán tự cập nhật tên quán, mặt bằng, vị trí, giờ giao dự kiến; đổi SĐT bắt buộc xác minh lại OTP Firebase), `getAllRestaurants` (lọc theo món đang bán thật trong `menuItems`), `getTodayDeals` (xếp hạng **Ưu đãi hôm nay** theo quán có voucher thật), `addMenuItem`, `updateMenuItem`, `deleteMenuItem`, `toggleMenuItemAvailability`, `updateStoreOperations` (mở/đóng/quán bận), `manageCategories` (CRUD + sắp xếp danh mục), `manageToppingGroups`, `manageWallet` (thiết lập/đổi PIN bcrypt, rút tiền), `syncMyStoreSettlements`, `adminGrantWallet`, `streamMyStore`, `getStoreNotifications`, cùng các Internal APIs (`internalGetStoreById`, `internalCheckStoreOwner`, `internalGetStoresByOwners`, `internalSyncOwnerDetails`, `internalSuspendStoresByOwner`, `internalDeleteStoresByOwner`). |
| `services/restaurant-service/src/utils/storeAccess.js` | Kiểm soát quyền sở hữu cửa hàng: `OWNER_ONLY_ROLES = ['OWNER']`, `findStoreByUserAccess(userId)` tra `Restaurant.findOne({ ownerId: uid })`, `requireStoreAccess(req, res)` trả `404`/`403` chuẩn hóa. |
| `services/restaurant-service/src/controllers/voucherController.js` | Quản trị & kiểm tra Voucher: `previewVoucher` (xem trước không trừ lượt, hỗ trợ cả voucher giảm tiền món lẫn **voucher giảm phí vận chuyển `FREE_SHIPPING` / `apply_to: 'SHIPPING'`** tính trên `shipping_fee`), `applyVoucher` / `internalRedeemVoucher` (trừ lượt nguyên tử với Redis `DECR/INCR` + MongoDB guard), `internalReleaseVoucher` (hoàn lượt khi hủy đơn/VNPay lỗi), `getVouchers` (ẩn voucher cá nhân `user_id` của người khác), `merchantGetVouchers` / tạo voucher quán (phát SSE `voucher.updated` làm mới **Ưu đãi hôm nay**), `admin*` quản lý voucher sàn. |
| `services/restaurant-service/src/controllers/reviewController.js` | Hệ thống đánh giá Shopee-style: `createReview` (gọi Internal API `order-service` xác minh đơn thật `DELIVERED`, kiểm tra sở hữu & hạn 7 ngày, cộng 1.000 Xu qua `auth-service`, tính lại rating/review_count thật của quán, phát sự kiện `review.submitted`), `getStoreReviews` (lọc theo sao/ảnh/bình luận + phân trang + chống `CastError`), `toggleLikeReview` ("Hữu ích?"), `replyReview` (Chủ quán phản hồi). |
| `services/restaurant-service/src/workers/voucherIncentiveWorker.js` | 2 RabbitMQ Workers cốt lõi của `restaurant-service`: (1) `startVoucherIncentiveWorker` lắng nghe `review.submitted` trên `foodfast_events` tặng mã `SORRY-XXXXXX` (`<= 2 sao`, giảm 20%) hoặc `THANKYOU-XXXXXX` (`5 sao`, giảm 10%) kèm idempotency theo `review_id`; (2) `startRealtimeOrderRelayWorker` lắng nghe `order.created`, `order.status_updated`, `order.completed`, `delivery.completed`, `order.cancelled` để bắn SSE chuông quán (chặn chuông với VNPay `UNPAID`) và tạo `CustomerNotification` (mời đánh giá nhận 1.000 Xu có TTL 7 ngày hoặc báo quán hủy đơn). |
| `services/restaurant-service/src/controllers/uploadController.js` & `utils/cloudinary.js` | Upload ảnh món ăn / quán ăn / đánh giá lên Cloudinary có kiểm tra MIME/URL allowlist. |
| `services/restaurant-service/src/utils/realtimeHub.js` | Quản lý các kết nối SSE (`emitStoreUpdate`, `broadcastAdminEvent`, `emitUserEvent`), cô lập phòng riêng tư khỏi public stream và đồng bộ xuyên replica qua **Redis Pub/Sub** (`foodfast:<prefix>:sse:restaurant`, lọc chống lặp theo `INSTANCE_ID`, luôn publish kể cả khi local có `0` SSE client, tự hồi phục). |
| `services/restaurant-service/src/config/redis.js` | Cache danh sách quán (`restaurants:all`), xóa cache khi cập nhật quán/menu (`invalidateRestaurantCache`), atomic voucher quota (`decrQuota`, `incrQuota`, `setQuota`), `incrementRateLimit` cho Trợ lý AI và helper `publishPubSub`/`subscribePubSub` (`duplicate()` riêng cho subscriber). |
| `services/restaurant-service/src/utils/correlation.js` | Module `AsyncLocalStorage` độc lập duy trì & truyền `X-Correlation-Id` qua mọi log, HTTP nội bộ và RabbitMQ. |

### 1.2 Frontend (`frontend/src/`)
| File | Vai trò UI & Logic |
| :--- | :--- |
| `frontend/src/context/CartContext.jsx` | Trái tim **Giỏ hàng Đa quán**: lưu theo từng user (`cart_items_${userId}`), gắn `restaurantId`, `restaurantName`, `restaurantImage`, `lat`, `lng`, `address` lên từng item; tạo `cartItemId` theo quán (`${restId}__${rawKey}`); tách nhóm `cartGroups`; hỗ trợ `addToCart` không đè giỏ quán cũ, `clearRestaurantCart(restaurantId)`, `getDishVariants(..., restaurantId)`, `getDishTotalQuantity(..., restaurantId)`, `updateVariantQuantity`. |
| `frontend/src/utils/dishCustomization.js` | `resolveDishToppingGroups(dish, storeToppingGroups)` (kết hợp topping riêng của món + `linkedToppingGroupIds` từ nhóm topping của quán), `getDishCustomizationConfig` (chuẩn hóa `required`, `multiple`, `minChoices`, `maxChoices`, giá cộng thêm), `formatCartItemOptionsList`. |
| `frontend/src/components/DishCustomizationModal.jsx` & `UpdateVariantModal.jsx` | Popup chọn Size/Topping kiểu Shopee khi món có cấu hình tùy biến (món không có topping thì bấm `+` thêm ngay vào giỏ), và popup chọn giảm đúng biến thể khi cùng 1 món có nhiều lựa chọn khác nhau trong giỏ. |
| `frontend/src/components/CartDrawerModal.jsx` | Ngăn kéo giỏ hàng (React Portal) hiển thị danh sách món tách theo từng quán (`cartGroups`), cho phép chỉnh số lượng, **Xóa quán**, bấm **Đặt riêng quán này →** (`/checkout?store=...`) hoặc **Đặt X quán**. |
| `frontend/src/pages/RestaurantDetail.jsx` | Trang chi tiết quán: danh mục món, thanh tìm kiếm món, nút `+`/`-` truyền đúng `restaurant?._id || id` vào `getDishTotalQuantity`/`getDishVariants`, thanh giỏ hàng nổi, tab Đánh giá Shop chuẩn Shopee (bộ lọc sao/ảnh/bình luận, Lightbox ảnh, nút Hữu ích). |
| `frontend/src/pages/MerchantDashboard.jsx` & `components/MerchantRevenueAnalytics.jsx` | Bảng điều khiển Chủ quán: nhận/xác nhận/nấu xong/hủy đơn realtime, CRUD & sắp xếp Danh mục món, CRUD Món ăn & Toggle Còn/Hết món, CRUD Nhóm Topping, Giờ mở cửa & Quán bận, Voucher của Quán, Ví đối tác (rút tiền gửi `WithdrawalRequest` kèm ghi chú cho Admin) và **Thống kê doanh thu theo Ngày/Tháng/Năm + Lịch 2 tháng chọn khoảng thời gian** (`MerchantRevenueAnalytics.jsx`). |
| `frontend/src/components/VoucherPickerModal.jsx` & `NotificationBell.jsx` | Modal chọn voucher khả dụng từ ví (phân biệt Voucher Quán vs Voucher Sàn) & chuông thông báo khách hàng dùng Authenticated Fetch SSE (`realtimeSync.js`). |

---

## 2. Giải thích Sâu 5 Luồng Nghiệp vụ & Code Cốt lõi

### Luồng 1: Chọn Size/Topping & Giỏ hàng Đa quán (Multi-Restaurant Cart)
```mermaid
flowchart TD
    A["Khách bấm + trên món ở RestaurantDetail.jsx"] --> B{"getDishCustomizationConfig(dish, store.toppingGroups)<br/>Có nhóm Size / Topping không?"}
    B -- "Không có" --> C["addToCart(item, restaurant) thêm thẳng vào giỏ"]
    B -- "Có Size/Topping" --> D["Mở DishCustomizationModal.jsx<br/>Chọn Size bắt buộc, Topping tùy chọn, Ghi chú"]
    D --> E["Tính đơn giá mới = giá gốc + tổng extraPrice<br/>Tạo cartItemId riêng cho tổ hợp topping"]
    E --> C
    C --> F["CartContext gắn restaurantId + prefix targetKey = restId__rawKey<br/>KHÔNG hỏi xóa giỏ quán trước đó!"]
    F --> G["cartGroups tự gom món theo restaurantId<br/>Hiển thị ở CartDrawerModal, OrdersPage & Checkout"]
```
- **Chống đụng độ giữa 2 quán:** Khi khách thêm món *"Trà sữa"* ở Quán A và *"Trà sữa"* ở Quán B:
  - `CartContext.addToCart` tạo `targetKey = ${restId}__${rawKey}` nên 2 item không bao giờ gộp nhầm nhau.
  - Trên `RestaurantDetail.jsx`, hàm `getDishTotalQuantity(itemId, item.name, restaurant?._id || id)` và `handleDecrement` lọc theo `restaurantId`, tránh hiện nhầm số lượng của Quán A sang Quán B.
- **Tương thích dữ liệu giỏ cũ (`localStorage`):** Nếu trình duyệt còn lưu item cũ chưa gắn `restaurantId`, `CartContext` tự fallback dùng `currentRestaurant?._id` để không làm mất giỏ hàng của người dùng.

### Luồng 2: Quản trị Thực đơn, Danh mục & Topping của Chủ quán
- **Quản lý Danh mục (`manageCategories` trong `restaurantController.js`):**
  - Chủ quán có thể **thêm mới**, **đổi tên**, **sắp xếp thứ tự (`↑`/`↓`)**, và **xóa danh mục**.
  - Khi xóa 1 danh mục đang chứa món ăn, backend tự động chuyển các món mồ côi (`menuItems`) sang danh mục mặc định khác để món không biến mất khỏi thực đơn khách hàng.
- **Nhóm Topping dùng chung cấp Quán (`linkedToppingGroupIds`):**
  - Thay vì phải nhập lại danh sách *"Chọn đường / Chọn đá / Trân châu"* cho từng ly trà sữa, chủ quán tạo 1 nhóm topping dùng chung trong `Restaurant.toppingGroups` rồi tick liên kết vào các món qua `linkedToppingGroupIds`.
  - Khi khách mở món, `resolveDishToppingGroups` hợp nhất topping gắn trực tiếp trên món và topping liên kết từ quán (chống trùng bằng `Set`).
- **Xác thực giá món có topping phía Server:** Khi tạo đơn ở `order-service`, nếu món không có topping (`!hasOptions`), backend ép dùng đúng `matchedMenu.price` trong DB để chống sửa giá từ DevTools; nếu món có Size/Topping (`hasOptions === true`), backend ràng buộc `safePrice = Math.max(baseMenuPrice, Number(item.price))` (không bao giờ thấp hơn giá gốc).

### Luồng 3: Voucher 3 Bước (`preview` → `redeem` → `release`) & Cô lập Voucher Cá nhân
- **Vấn đề trước đây:** Nếu bấm *"Áp dụng"* ở trang Checkout mà trừ ngay `used_count`, khách chưa đặt hàng rồi thoát ra sẽ làm mất oan lượt voucher (hoặc hết mã giả).
- **Giải pháp chuẩn hóa trong `voucherController.js`:**
  1. **Xem trước (`POST /api/v1/vouchers/preview`):** `Checkout.jsx` chỉ gọi `previewVoucher` để tính số tiền giảm dự kiến và kiểm tra điều kiện (`min_order_value`, hạn sử dụng, đúng `store_id`, đúng chủ sở hữu `user_id`), **tuyệt đối không trừ lượt**.
  2. **Trừ lượt nguyên tử (`POST /api/v1/vouchers/internal/redeem`):** Chỉ khi khách bấm **Xác nhận đặt hàng**, `order-service` mới gọi Internal API này để trừ lượt thật (kết hợp Redis `decrQuota` chống overselling khi nhiều người cùng săn 1 mã cuối cùng).
  3. **Hoàn lượt tự động (`POST /api/v1/vouchers/internal/release`):** Nếu tạo đơn thất bại, thanh toán VNPay thất bại (`payment.failed`), hoặc đơn bị hủy hợp lệ, `order-service` gọi `releaseOrderVoucherIfNeeded` cộng lại lượt sử dụng và khôi phục Redis quota.
- **Tách riêng Voucher Giảm phí vận chuyển (`FREE_SHIPPING` / `apply_to: 'SHIPPING'`):** Các mã miễn/giảm phí ship (như `FREESHIP50`) có `discount_type: 'FREE_SHIPPING'` hoặc prefix `FREESHIP` được tính trực tiếp trên `shipping_fee` (trả về `apply_to: 'SHIPPING'`, `shipping_discount`), không trừ nhầm vào tiền món và không ảnh hưởng trần dùng FoodFast Xu của tiền món.
- **Cô lập Voucher cá nhân:** Các voucher thưởng riêng cho 1 user (như `SORRY-XXXXXX`, `THANKYOU-XXXXXX`) có trường `user_id`. API `getVouchers` ẩn mã này với user khác và `validateVoucherForCheckout` trả `403` nếu user khác cố nhập tay mã của người ta.

### Luồng 4: Đánh giá Đơn hàng Shopee-style (1.000 Xu thật & TTL 7 ngày) & RabbitMQ Tặng Voucher
```mermaid
sequenceDiagram
    participant C as Khách hàng (OrdersPage)
    participant R as restaurant-service (reviewController)
    participant O as order-service (Internal API)
    participant A as auth-service (Internal API)
    participant MQ as RabbitMQ (foodfast_events)
    participant W as voucherIncentiveWorker

    C->>R: POST /api/v1/reviews { order_id, store_id, rating, comment, images }
    R->>O: GET /api/v1/orders/internal/:orderId (Zero useDb)
    O-->>R: Xác nhận đúng customerId, đúng store_id, status === DELIVERED
    R->>R: Kiểm tra chưa từng review order_id & còn trong hạn 7 ngày
    R->>R: Lưu Review + tính lại rating trung bình & review_count thật của quán
    R->>A: POST /api/v1/auth/coins/reward (+1.000 Xu thật vào auth_db)
    R->>MQ: Publish event "review.submitted"
    MQ->>W: Consume q.voucher_incentive (idempotent theo review_id)
    alt rating <= 2 sao
        W->>W: Tạo Voucher đền bù SORRY-XXXXXX (giảm 20%, tối đa 50k)
    else rating === 5 sao
        W->>W: Tạo Voucher tri ân THANKYOU-XXXXXX (giảm 10%, tối đa 30k)
    end
```

### Luồng 5: Ví Đối tác, Bảo mật PIN `bcrypt` & SSE Chuông Chủ quán
- **Ví Đối tác (`manageWallet` & `syncMyStoreSettlements`):**
  - Toàn bộ số dư ví, doanh thu hôm nay, số đơn thành công đều tính từ đơn `DELIVERED` thật trên `order-service` (qua Internal HTTP API `/api/v1/orders/internal/by-store/:restaurantId`) hoặc lệnh **Admin tặng tiền ví test** (`adminGrantWallet`), không hardcode số ảo.
  - Mã PIN ví đối tác được băm bằng **`bcrypt`**, xóa bỏ hoàn toàn PIN mặc định `'123456'`, và khóa tạm chống brute-force sau **5 lần nhập sai**.
- **Chuông Chủ quán & Quy tắc Không báo đơn VNPay chưa trả tiền:**
  - Trong `voucherIncentiveWorker.js` (`startRealtimeOrderRelayWorker`), khi nhận event `order.created` từ RabbitMQ, nếu `paymentMethod === 'VNPAY'` và `paymentStatus === 'UNPAID'`, worker **không phát SSE tới bếp quán** (tránh quán nấu oan khi khách đóng tab VNPay giữa chừng). Chỉ khi `payment.success` xác nhận `PAID` thì `order.status_updated` mới bắn chuông SSE để hiện vào tab **Đơn mới** trên `MerchantDashboard.jsx`.

---

## 3. Bộ 20 Câu hỏi & Đáp án Vấn đáp Chuyên sâu (Thành viên 2)

1. **Làm thế nào hệ thống cho phép khách thêm món từ 2 quán khác nhau cùng lúc mà không bị mất giỏ hàng cũ?**
   - Trong `CartContext.jsx`, mình gỡ bỏ logic `window.confirm` ghi đè `cartItems` cũ, gắn đầy đủ thông tin quán (`restaurantId`, `restaurantName`, `lat`, `lng`...) lên từng item và chuẩn hóa khóa `cartItemId = ${restId}__${rawKey}`. Sau đó nhóm động thành mảng `cartGroups` theo `restaurantId` để `CartDrawerModal`, `OrdersPage` và `Checkout` hiển thị độc lập từng quán.
2. **Nếu 2 quán đều bán món tên *"Trà sữa"* với cùng mã món, bấm giảm số lượng ở Quán B có trừ nhầm Quán A không?**
   - Không. Vì `cartItemId` đã có tiền tố `${restId}__`, đồng thời `getDishVariants`, `getDishTotalQuantity` và `removeFromCart` đều nhận tham số `restaurantId` (`restaurant?._id || id` từ `RestaurantDetail.jsx`) để cô lập tuyệt đối theo từng quán.
3. **Khi món ăn có Size/Topping và món không có Topping, trải nghiệm bấm `+` khác nhau thế nào?**
   - `getDishCustomizationConfig(dish, restaurant.toppingGroups)` trong `dishCustomization.js` kiểm tra món có cấu hình tùy biến (hoặc liên kết `linkedToppingGroupIds`) hay không. Nếu không có → thêm trực tiếp vào giỏ ngay lập tức. Nếu có → mở `DishCustomizationModal.jsx` bắt buộc chọn các nhóm `required`, cộng giá `extraPrice` và lưu biến thể riêng.
4. **Nếu cùng 1 món khách đặt 1 ly Size M ít đường và 2 ly Size L full topping, bấm nút `-` trên thẻ món sẽ trừ ly nào?**
   - Hàm `handleDecrement` ở `RestaurantDetail.jsx` gọi `getDishVariants(itemId, item.name, storeId)`. Nếu chỉ có 1 biến thể thì trừ thẳng; nếu có `>= 2` biến thể khác nhau thì tự mở `UpdateVariantModal.jsx` để khách chọn đúng biến thể muốn giảm số lượng.
5. **Chủ quán xóa 1 danh mục món ăn đang có 5 món bên trong thì 5 món đó có bị mất không?**
   - Không. Trong `manageCategories` (`restaurantController.js`), khi xóa danh mục, backend tự động gán lại `category` cho các món thuộc danh mục đó về danh mục mặc định còn lại trước khi lưu.
6. **Tại sao phải tách riêng `/vouchers/preview` và `/vouchers/internal/redeem`?**
   - `previewVoucher` chỉ kiểm tra hợp lệ và tính số tiền giảm để hiện lên UI Checkout mà **không làm giảm quota**. Chỉ khi khách bấm đặt đơn thật, `order-service` mới gọi `internal/redeem` để trừ lượt thật; tránh tình trạng khách thử mã rồi không đặt làm cạn mã khuyến mãi.
7. **Nếu 100 khách cùng bấm đặt đơn sử dụng 1 mã Voucher chỉ còn đúng 1 lượt cuối cùng (Flash Sale), hệ thống xử lý Race Condition thế nào?**
   - `voucherController.applyVoucher` dùng Redis `decrQuota` (lệnh `DECR` nguyên tử trên single-threaded Redis). Nếu giá trị sau khi giảm `< 0`, server lập tức gọi `incrQuota` hoàn lại và từ chối khách đến sau, đảm bảo không bao giờ bị âm lượt (overselling).
8. **Người dùng A được tặng mã `SORRY-AB12CD` sau khi đánh giá 1 sao. Nếu người dùng B biết mã này nhập vào Checkout có dùng được không?**
   - Không. Voucher này lưu `user_id = A`. Hàm `getVouchers` lọc ẩn khỏi danh sách của B, và `validateVoucherForCheckout` so sánh `voucher.user_id` với `currentUserId` — nếu khác sẽ trả về HTTP `403`.
9. **Làm sao ngăn khách hàng gian lận gửi đánh giá giả để "farm" 1.000 Xu liên tục?**
   - `reviewController.createReview` kiểm tra 5 lớp liên tiếp: (1) gọi Internal HTTP API sang `order-service` xác minh `order_id` có tồn tại thật; (2) `realOrder.customerId === userId`; (3) `realOrder.restaurantId === store_id`; (4) `realOrder.status` bắt buộc là `DELIVERED`/`COMPLETED`; (5) kiểm tra chưa từng có bản ghi `Review` cho `order_id` đó và còn trong thời hạn **7 ngày** (TTL index trên `CustomerNotification`).
10. **Nếu RabbitMQ bị gửi lặp (at-least-once delivery) sự kiện `review.submitted` 2 lần, khách có nhận 2 mã `THANKYOU` không?**
    - Không. Trong `voucherIncentiveWorker.js`, trước khi tạo voucher mới, worker tạo `dedupCodePrefix` từ 6 ký tự cuối của `review_id` và kiểm tra `Voucher.findOne({ user_id, code: { $in: [...] } })`. Nếu đã tồn tại thì bỏ qua (Idempotency guard).
11. **Tại sao đơn hàng chưa hoàn thành thanh toán VNPay (`UNPAID`) không hiện trong hàng đợi bếp và không reo chuông ở `MerchantDashboard`?**
    - Để chống quán làm món oan nếu khách bỏ ngang ở trang VNPay. `startRealtimeOrderRelayWorker` kiểm tra `routingKey === 'order.created' && paymentMethod === 'VNPAY' && paymentStatus === 'UNPAID'` để bỏ qua không bắn SSE. Khi VNPay báo thành công, sự kiện `order.status_updated` (`paymentStatus: 'PAID'`) mới phát chuông tới quán.
12. **Vì sao `getRestaurantById` và `getStoreReviews` không trả lỗi 500 khi người dùng gõ sai URL như `/restaurants/abc`?**
    - Đã bổ sung kiểm tra `mongoose.isValidObjectId` / bắt `CastError` để trả về HTTP `404`/`400` thân thiện thay vì để Mongoose ném lỗi `500`.
13. **Redis Cache ở `restaurant-service` hoạt động thế nào khi Chủ quán vừa sửa giá 1 món ăn?**
    - Khi đọc danh sách quán (`getAllRestaurants`), server kiểm tra Redis Cache trước (`Cache Hit`). Ngay khi chủ quán thêm/sửa/xóa món, cập nhật thông tin hoặc Admin duyệt/cấm quán, controller gọi `invalidateRestaurantCache()` xóa các key cache liên quan để khách thấy giá mới ngay lập tức.
14. **Chống Mass-Assignment khi Chủ quán sửa hồ sơ (`PUT /stores/my-store`) được làm thế nào, nhất là khi cho phép chủ quán tự đổi thông tin và SĐT?**
    - `updateMyStore` chỉ **whitelist** các trường thông tin được phép sửa (tên quán, mô tả, địa chỉ, tọa độ/mặt bằng, giờ mở cửa, thời gian giao dự kiến...); riêng đổi SĐT yêu cầu xác minh lại OTP Firebase trước khi cập nhật, và tuyệt đối bỏ qua các trường nhạy cảm nếu kẻ tấn công cố chèn vào body như `wallet.balance`, `commissionRate`, `status`, `ownerId`.
15. **Làm sao bảo vệ upload ảnh lên Cloudinary (`uploadController.js`) tránh bị lợi dụng up file độc hại hoặc SSRF?**
    - Kiểm tra định dạng MIME allowlist (chỉ chấp nhận định dạng ảnh hợp lệ), giới hạn dung lượng và kiểm tra URL an toàn trước khi đẩy lên Cloudinary; đồng thời endpoint `/upload` bắt buộc đã đăng nhập (`verifyToken`).
16. **Bảo mật Ví Đối tác (rút tiền) khác gì so với phiên bản ban đầu?**
    - Phiên bản hiện tại không còn fallback mã PIN `'123456'`, bắt buộc chủ quán tự thiết lập PIN và lưu dưới dạng hash **`bcrypt`**, đồng thời đếm số lần nhập sai (`pinFailedAttempts`) để khóa tạm sau **5 lần sai** chống brute-force 6 chữ số.
17. **Phân quyền truy cập cửa hàng trong `storeAccess.js` hiện được kiểm tra ra sao?**
    - Mọi route quản lý cửa hàng đều đi qua `verifyToken` và gọi `requireStoreAccess(req, res)` trong `storeAccess.js`, xác minh `Restaurant.findOne({ ownerId: uid })` khớp chính xác `userId` từ JWT (vai trò `OWNER`), trả `404` nếu chưa có quán hoặc `403` nếu không đủ quyền.
18. **Tại sao `NotificationBell.jsx` không dùng `new EventSource('/api/v1/notifications/stream?token=...')`?**
    - Vì truyền JWT trên query string dễ bị lộ trong lịch sử trình duyệt và log proxy. Thay vào đó dùng hàm Authenticated Fetch SSE (`realtimeSync.js`) gửi token qua header `Authorization: Bearer`.
19. **Làm sao đánh giá sao trung bình (`rating`) của quán luôn là số liệu thật 100%?**
    - Mỗi khi `createReview` lưu xong 1 đánh giá mới vào `Review` collection, controller tự tổng hợp lại từ toàn bộ đánh giá thật của quán đó trong DB để cập nhật `Restaurant.rating` và `Restaurant.review_count`, không hardcode hay cộng ảo.
20. **Khi Chủ quán bấm "Quán đang bận" (`isBusy = true`), điều gì xảy ra nếu khách cố bấm đặt hàng ở trang Checkout?**
    - `updateStoreOperations` lưu `operatingStatus.isBusy` và `busyUntil` vào DB, đồng thời xóa Redis cache. Lúc khách bấm đặt hàng, `order-service` gọi `GET /api/v1/stores/internal/:id` lấy trạng thái mới nhất của quán và từ chối tạo đơn ngay với HTTP `400` (*"Quán đang bận tạm ngưng nhận đơn lúc này"*).
21. **Chủ quán xem doanh thu theo Ngày / Tháng / Năm và chọn khoảng thời gian trên Lịch trong Tab Tài chính hoạt động như thế nào để không bị thiếu đơn cũ?**
    - Thay vì tính trên mảng 50 đơn hàng gần nhất ở Frontend, `MerchantRevenueAnalytics.jsx` gọi API chuyên dụng `GET /api/v1/orders/restaurant/:restaurantId/revenue-stats` của `order-service` để tổng hợp toàn bộ đơn hoàn tất thật trong khoảng ngày theo giờ Việt Nam (`+07:00`), hiển thị 4 thẻ KPI (Hôm nay, Tháng này, Năm nay, Khoảng lịch chọn), biểu đồ cột và bảng kê có phân trang.
22. **Khi Chủ quán bấm rút tiền trong Ví đối tác, thông tin được gửi đi đâu và xử lý thế nào nếu Admin từ chối hoặc xóa lệnh?**
    - `manageWallet` (`action: 'withdraw'`) trừ ngay `availableBalance`, tạo bản ghi ở `WithdrawalRequest` (kèm tên/email/SĐT chủ quán, thông tin ngân hàng thụ hưởng, ghi chú) và bắn SSE `withdrawal.created` tới tab **Yêu cầu rút tiền** của Admin (`AdminWithdrawalsPanel.jsx`). Nếu Admin từ chối (`REJECTED`) hoặc xóa lệnh đang `PENDING` (có chọn hoàn tiền), số tiền được hoàn tự động về `availableBalance` và ghi vào sổ cái `walletTransactions`.
23. **Vì sao khi lọc món (ví dụ "Trà sữa") hệ thống không dùng tag lớn của quán, và mục "Ưu đãi hôm nay" hoạt động ra sao?**
    - Lọc theo tag/mô tả chung dễ hiển thị nhầm quán không bán món đó; do vậy `restaurantController` đối chiếu trực tiếp vào các món `isAvailable !== false` trong `menuItems` của quán (đồng bộ cả thanh tìm kiếm, danh mục món ngon và bộ lọc trên Trang chủ). Mục **Ưu đãi hôm nay** (`getTodayDeals`) chỉ xếp hạng quán thật có voucher khả dụng, tự động phát SSE `voucher.updated` khi tạo/sửa/ẩn voucher để Trang chủ làm mới ngay và tự động mang mã ưu đãi sang điền sẵn ở `Checkout.jsx`.
24. **Nếu `restaurant-service` chạy 2 container trên AWS ECS, Chủ quán mở tab `MerchantDashboard` ở Container A nhưng đơn mới lại rơi vào Container B — chuông báo có kêu ngay không?**
    - Có (`< 50ms`). Trong `realtimeHub.js`, hàm `broadcast()` luôn publish gói tin lên **Redis Pub/Sub** (`foodfast:<prefix>:sse:restaurant`) **trước khi kiểm tra `clients.size === 0`**, nên Container B dù đang giữ `0` SSE client vẫn đẩy được sự kiện sang Container A. Container A nhận lại từ Redis, bỏ qua bản echo cùng `origin === INSTANCE_ID` (chống gửi lặp 2 lần) và đẩy thẳng xuống trình duyệt chủ quán; nếu Redis tạm ngắt thì tự fallback về SSE cục bộ trên RAM không lỗi 500.
