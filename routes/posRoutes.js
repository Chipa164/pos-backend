const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Product = require('../models/Product');
const Sale = require('../models/Sale');
const { protect } = require('../middleware/authmiddleware');

// Apply authentication check to ALL POS routes below
router.use(protect);
router.use((req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.user.businessId)) {
    return res.status(403).json({ message: 'Your account is not associated with a business.' });
  }
  next();
});

// 1. GET /api/pos/products
router.get('/products', async (req, res) => {
  try {
    const products = await Product.find({ businessId: req.user.businessId }).sort({ name: 1 });
    res.json(products);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching products', error });
  }
});

// 2. POST /api/pos/products
router.post('/products', async (req, res) => {
  try {
    const { name, sku, category, price, stockQuantity, expiryDate } = req.body;
    if (req.user.role !== 'ADMIN') {
      return res.status(403).json({ message: 'Only administrators can manage inventory.' });
    }
    const numericPrice = Number(price);
    const numericStock = Number(stockQuantity);
    if (!name || !sku || !Number.isFinite(numericPrice) || numericPrice < 0 ||
        !Number.isInteger(numericStock) || numericStock < 0) {
      return res.status(400).json({ message: 'Name, SKU, a non-negative price, and whole-number stock quantity are required.' });
    }
    const newProduct = await Product.create({
      businessId: req.user.businessId,
      name,
      sku,
      category,
      price: numericPrice,
      stockQuantity: numericStock,
      expiryDate: expiryDate || null
    });
    res.status(201).json(newProduct);
  } catch (error) {
    res.status(400).json({ message: 'Failed to add product. Ensure SKU is unique.', error });
  }
});

// 3. PUT /api/pos/products/:id
router.put('/products/:id', async (req, res) => {
  if (req.user.role !== 'ADMIN') {
    return res.status(403).json({ message: 'Only administrators can manage inventory.' });
  }
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ message: 'Invalid product ID.' });
  }

  const { name, sku, category, price, stockQuantity, expiryDate } = req.body;
  const numericPrice = Number(price);
  const numericStock = Number(stockQuantity);
  if (!name || !sku || !Number.isFinite(numericPrice) || numericPrice < 0 ||
      !Number.isInteger(numericStock) || numericStock < 0) {
    return res.status(400).json({ message: 'Name, SKU, a non-negative price, and whole-number stock quantity are required.' });
  }

  try {
    const product = await Product.findOneAndUpdate(
      { _id: req.params.id, businessId: req.user.businessId },
      {
        name,
        sku,
        category: category || 'General',
        price: numericPrice,
        stockQuantity: numericStock,
        expiryDate: expiryDate || null
      },
      { new: true, runValidators: true }
    );
    if (!product) {
      return res.status(404).json({ message: 'Product not found.' });
    }
    res.json(product);
  } catch (error) {
    res.status(400).json({
      message: error.code === 11000 ? 'A product with that SKU already exists.' : 'Failed to update product.',
      error
    });
  }
});

// 4. DELETE /api/pos/products/:id
router.delete('/products/:id', async (req, res) => {
  if (req.user.role !== 'ADMIN') {
    return res.status(403).json({ message: 'Only administrators can manage inventory.' });
  }
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ message: 'Invalid product ID.' });
  }

  try {
    const product = await Product.findOneAndDelete({
      _id: req.params.id,
      businessId: req.user.businessId
    });
    if (!product) {
      return res.status(404).json({ message: 'Product not found.' });
    }
    res.json({ message: 'Product removed successfully.', product });
  } catch (error) {
    res.status(500).json({ message: 'Failed to remove product.', error });
  }
});

// 5. POST /api/pos/checkout
router.post('/checkout', async (req, res) => {
  const { cartItems, paymentMethod } = req.body;

  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    return res.status(400).json({ message: 'Cart is empty.' });
  }
  if (paymentMethod && !['CASH', 'MPESA', 'CARD'].includes(paymentMethod)) {
    return res.status(400).json({ message: 'Payment method must be CASH, MPESA, or CARD.' });
  }

  // Merge duplicate product lines so stock is checked and deducted once per SKU.
  const quantities = new Map();
  for (const item of cartItems) {
    if (!item || !mongoose.Types.ObjectId.isValid(item.productId) || !Number.isInteger(item.quantity) || item.quantity <= 0) {
      return res.status(400).json({ message: 'Each cart item needs a valid productId and a positive whole-number quantity.' });
    }
    quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.quantity);
  }

  const updatedProducts = [];
  try {
    let totalAmount = 0;
    const saleItems = [];

    for (const [productId, quantity] of quantities) {
      const product = await Product.findOneAndUpdate(
        { _id: productId, businessId: req.user.businessId, stockQuantity: { $gte: quantity } },
        { $inc: { stockQuantity: -quantity } },
        { new: true }
      );
      if (!product) {
        const exists = await Product.exists({ _id: productId, businessId: req.user.businessId });
        const error = new Error(exists ? 'Insufficient stock. Refresh inventory and try again.' : 'A product in this cart no longer exists.');
        error.status = exists ? 400 : 404;
        throw error;
      }

      const quantityInCart = quantity;
      updatedProducts.push({ id: product._id, quantity: quantityInCart });
      totalAmount += product.price * quantityInCart;
      saleItems.push({
        productId: product._id,
        name: product.name,
        quantity: quantityInCart,
        priceAtSale: product.price
      });
    }

    const receiptNumber = `RCP-${Date.now()}`;

    const sale = await Sale.create({
      businessId: req.user.businessId,
      receiptNumber,
      cashierName: req.user.fullName, // Automatically recorded from JWT user
      items: saleItems,
      totalAmount,
      paymentMethod: paymentMethod || 'CASH'
    });

    res.status(201).json({ message: 'Sale completed successfully!', sale });
  } catch (error) {
    // Compensate for stock decrements if a later item or sale write fails.
    await Promise.all(updatedProducts.map(({ id, quantity }) =>
      Product.updateOne(
        { _id: id, businessId: req.user.businessId },
        { $inc: { stockQuantity: quantity } }
      )
    )).catch((rollbackError) => console.error('Checkout stock rollback failed:', rollbackError));
    res.status(error.status || 500).json({ message: error.message || 'Checkout failed' });
  }
});

// 6. GET /api/pos/sales
router.get('/sales', async (req, res) => {
  try {
    const sales = await Sale.find({ businessId: req.user.businessId }).sort({ createdAt: -1 }).limit(10);
    res.json(sales);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching sales history', error });
  }
});

// 7. GET /api/pos/reports
router.get('/reports', async (req, res) => {
  if (req.user.role !== 'ADMIN') {
    return res.status(403).json({ message: 'Only administrators can view business reports.' });
  }

  const { startDate, endDate } = req.query;
  const parseDate = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
  };
  const start = parseDate(startDate);
  const end = parseDate(endDate);
  if (!start || !end || start > end) {
    return res.status(400).json({ message: 'Provide a valid startDate and endDate in YYYY-MM-DD format; startDate must not be after endDate.' });
  }

  const endExclusive = new Date(end.getTime() + 24 * 60 * 60 * 1000);
  try {
    const [report] = await Sale.aggregate([
      {
        $match: {
          businessId: new mongoose.Types.ObjectId(req.user.businessId),
          createdAt: { $gte: start, $lt: endExclusive }
        }
      },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                revenue: { $sum: '$totalAmount' },
                transactions: { $sum: 1 }
              }
            },
            { $project: { _id: 0, revenue: 1, transactions: 1 } }
          ],
          units: [
            { $unwind: '$items' },
            { $group: { _id: null, unitsSold: { $sum: '$items.quantity' } } },
            { $project: { _id: 0, unitsSold: 1 } }
          ],
          daily: [
            {
              $group: {
                _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } },
                revenue: { $sum: '$totalAmount' },
                transactions: { $sum: 1 }
              }
            },
            { $sort: { _id: 1 } },
            { $project: { _id: 0, date: '$_id', revenue: 1, transactions: 1 } }
          ],
          topProducts: [
            { $unwind: '$items' },
            {
              $group: {
                _id: { productId: '$items.productId', name: '$items.name' },
                quantity: { $sum: '$items.quantity' },
                revenue: { $sum: { $multiply: ['$items.quantity', '$items.priceAtSale'] } }
              }
            },
            { $sort: { quantity: -1, revenue: -1, '_id.name': 1 } },
            { $limit: 10 },
            { $project: { _id: 0, productId: '$_id.productId', name: '$_id.name', quantity: 1, revenue: 1 } }
          ],
          payments: [
            {
              $group: {
                _id: '$paymentMethod',
                transactions: { $sum: 1 },
                revenue: { $sum: '$totalAmount' }
              }
            },
            { $sort: { revenue: -1, _id: 1 } },
            { $project: { _id: 0, method: '$_id', transactions: 1, revenue: 1 } }
          ]
        }
      }
    ]);

    const summary = report.summary[0] || { revenue: 0, transactions: 0 };
    res.json({
      startDate,
      endDate,
      ...summary,
      unitsSold: report.units[0]?.unitsSold || 0,
      averageSale: summary.transactions ? summary.revenue / summary.transactions : 0,
      daily: report.daily,
      topProducts: report.topProducts,
      payments: report.payments
    });
  } catch (error) {
    res.status(500).json({ message: 'Error generating business report', error });
  }
});

module.exports = router;
