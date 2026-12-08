const mongoose = require('mongoose');

const WithdrawalRequestSchema = new mongoose.Schema(
  {
    requestId: { type: String, required: true, unique: true, index: true },
    code: { type: String, required: true, index: true },
    restaurantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Restaurant',
      required: true,
      index: true
    },
    storeName: { type: String, default: '' },
    storeCity: { type: String, default: '' },
    storePhone: { type: String, default: '' },
    ownerId: { type: String, default: '', index: true },
    requesterUserId: { type: String, default: '' },
    requesterName: { type: String, default: '' },
    requesterEmail: { type: String, default: '' },
    requesterPhone: { type: String, default: '' },
    amount: { type: Number, required: true, min: 0 },
    bankInfo: {
      bankCode: { type: String, default: '' },
      bankName: { type: String, default: '' },
      accountNumber: { type: String, default: '' },
      accountHolder: { type: String, default: '' },
      branch: { type: String, default: '' }
    },
    note: { type: String, default: '' },
    status: {
      type: String,
      enum: ['PENDING', 'SUCCESS', 'REJECTED'],
      default: 'PENDING',
      index: true
    },
    adminNote: { type: String, default: '' },
    processedBy: { type: String, default: '' },
    processedAt: { type: Date, default: null },
    requestedAt: { type: Date, default: Date.now, index: true }
  },
  { timestamps: true }
);

WithdrawalRequestSchema.index({ status: 1, requestedAt: -1 });
WithdrawalRequestSchema.index({ restaurantId: 1, requestedAt: -1 });

module.exports = mongoose.model('WithdrawalRequest', WithdrawalRequestSchema);
