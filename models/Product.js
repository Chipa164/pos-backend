const mongoose = require('mongoose');

// Schema representing individual items in your store or pharmacy inventory
const ProductSchema = new mongoose.Schema({
  businessId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Business',
    required: true
  },
  name: { 
    type: String, 
    required: true, 
    trim: true 
  }, // Product display name (e.g., "Paracetamol 500mg")
  sku: { 
    type: String, 
    required: true, 
    uppercase: true, 
    trim: true 
  }, // Unique barcode or Stock Keeping Unit (e.g., "MED-001")
  category: { 
    type: String, 
    default: 'General' 
  }, // Optional grouping (e.g., "Pharmacy", "Personal Care", "Groceries")
  price: { 
    type: Number, 
    required: true, 
    min: 0 
  }, // Selling price per unit in KES
  stockQuantity: { 
    type: Number, 
    required: true, 
    min: 0 
  }, // Current available inventory count
  expiryDate: { 
    type: Date 
  }, // Optional expiration date for low-shelf-life alerts
  createdAt: { 
    type: Date, 
    default: Date.now 
  }
});

ProductSchema.index({ businessId: 1, sku: 1 }, { unique: true });

module.exports = mongoose.model('Product', ProductSchema);
