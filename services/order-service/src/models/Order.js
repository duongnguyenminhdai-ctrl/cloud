const mongoose = require('mongoose');

// Schema Đơn hàng (Order)
const orderSchema = new mongoose.Schema(
  {
    customerId: {
      type: String,
      required: [true, 'customerId không được để trống'],
      trim: true
    },
    restaurantId: {
      type: String,
      default: null
    },
    restaurantName: {
      type: String,
      default: null
    },
    restaurantImage: {
      type: String,
      default: null
    },
    items: {
      type: Array,
      required: [true, 'items không được để trống'],
      default: []
    },
    totalPrice: {
      type: Number,
      required: [true, 'totalPrice không được để trống'],
      min: [0, 'Tổng tiền phải lớn hơn hoặc bằng 0']
    },
    originalTotal: {
      type: Number,
      default: 0
    },
    status: {
      type: String,
      default: 'PENDING'
    },
    driver_info: {
      name: { type: String, default: null },
      vehicle: { type: String, default: null },
      phone: { type: String, default: null }
    },
    paymentMethod: {
      type: String,
      default: 'VNPAY'
    },
    paymentStatus: {
      type: String,
      enum: ['UNPAID', 'PAID', 'COD', 'FAILED', 'REFUND_PENDING', 'REFUNDED'],
      default: 'UNPAID'
    },
    deliveryAddress: {
      type: String,
      default: ''
    },
    driverNote: {
      type: String,
      default: ''
    },
    coinDiscount: {
      type: Number,
      default: 0
    },
    voucherDiscount: {
      type: Number,
      default: 0
    },
    voucherCode: {
      type: String,
      default: null
    },
    voucherIssuerType: {
      type: String,
      enum: ['PLATFORM', 'STORE', null],
      default: null
    },
    voucherApplyTo: {
      type: String,
      enum: ['ORDER', 'SHIPPING'],
      default: 'ORDER'
    },
    storeVoucherDiscount: {
      type: Number,
      default: 0
    },
    platformVoucherDiscount: {
      type: Number,
      default: 0
    },
    shippingDiscount: {
      type: Number,
      default: 0
    },
    shippingFee: {
      type: Number,
      default: 16000
    },
    isModifiedByMerchant: {
      type: Boolean,
      default: false
    },
    modifyReason: {
      type: String,
      default: ''
    },
    rouletteSessionId: {
      type: String,
      default: null
    },
    coinBonusMultiplier: {
      type: Number,
      default: 1
    },
    rouletteMenuItemId: {
      type: String,
      default: null
    },
    coinsRefunded: {
      type: Boolean,
      default: false
    },
    vnpayRefundedToCoins: {
      type: Boolean,
      default: false
    },
    vnpayRefundCoinsAmount: {
      type: Number,
      default: 0
    },
    voucherRedeemed: {
      type: Boolean,
      default: false
    },
    voucherReleased: {
      type: Boolean,
      default: false
    },
    cancelReason: {
      type: String,
      default: ''
    },
    cancelledBy: {
      type: String,
      enum: ['CUSTOMER', 'MERCHANT', 'ADMIN', 'SYSTEM', null],
      default: null
    },
    cancelledAt: {
      type: Date,
      default: null
    },
    confirmedAt: {
      type: Date,
      default: null
    },
    readyAt: {
      type: Date,
      default: null
    },
    deliveredAt: {
      type: Date,
      default: null
    },
    isGroupOrder: {
      type: Boolean,
      default: false
    },
    groupOrderRoomCode: {
      type: String,
      default: null
    },
    groupOrderInfo: {
      type: Object,
      default: null
    },
    clientRequestId: {
      type: String,
      default: null,
      index: true
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('Order', orderSchema);
