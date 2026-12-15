const mongoose = require('mongoose');

const SaleItemSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  name: { type: String, required: true },
  quantity: { type: Number, required: true },
  priceAtSale: { type: Number, required: true }
});

const SaleSchema = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  receiptNumber: { type: String, required: true },
  cashierName: { type: String, required: true }, // Logs logged-in user
  items: [SaleItemSchema],
  totalAmount: { type: Number, required: true },
  paymentMethod: { type: String, enum: ['CASH', 'MPESA', 'CARD'], default: 'CASH' },
  createdAt: { type: Date, default: Date.now }
});

SaleSchema.index({ businessId: 1, receiptNumber: 1 }, { unique: true });
SaleSchema.index({ businessId: 1, createdAt: 1 });

module.exports = mongoose.model('Sale', SaleSchema);
