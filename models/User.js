const mongoose = require('mongoose');

// Schema for POS system users (Cashiers & Admins)
const UserSchema = new mongoose.Schema({
  fullName: { type: String, required: true },
  email: { type: String, required: true, lowercase: true },
  googleId: { type: String, unique: true, sparse: true },
  password: { type: String, required: function () { return !this.googleId; } }, // Stored as a bcrypt hash
  role: { type: String, enum: ['CASHIER', 'ADMIN'], default: 'CASHIER' },
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  createdAt: { type: Date, default: Date.now }
});

// An email may be used by separate businesses, but only once within each business.
UserSchema.index({ businessId: 1, email: 1 }, { unique: true });

module.exports = mongoose.model('User', UserSchema);
