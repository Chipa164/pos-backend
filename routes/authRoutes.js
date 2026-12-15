const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const User = require('../models/User');
const Business = require('../models/Business');
const { protect } = require('../middleware/authmiddleware');
const { ensureBusinessScopedUserEmailIndex } = require('../utils/userIndexes');

const router = express.Router();
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// Helper function to generate JWT token
const generateToken = (user) => {
  return jwt.sign(
    {
      id: user._id,
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      businessId: user.businessId
    },
    process.env.JWT_SECRET,
    { expiresIn: '12h' } // Cashier shift session lasts 12 hours
  );
};

// 1. POST /api/auth/register - Create a new POS account
router.post('/register', async (req, res) => {
  const { email, password } = req.body || {};
  const fullName = req.body?.fullName ?? req.body?.fullname;
  const businessName = req.body?.businessName;

  if (
    typeof fullName !== 'string' || !fullName.trim() ||
    typeof businessName !== 'string' || !businessName.trim() ||
    typeof email !== 'string' || !email.trim() ||
    typeof password !== 'string' || password.length < 8
  ) {
    return res.status(400).json({ message: 'Business name, full name, email, and a password of at least 8 characters are required.' });
  }

  try {
    // Hash password before saving
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const business = await Business.create({ name: businessName.trim() });
    let user;
    try {
      user = await User.create({
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        password: hashedPassword,
        role: 'ADMIN',
        businessId: business._id
      });
    } catch (error) {
      await Business.deleteOne({ _id: business._id });
      throw error;
    }

    res.status(201).json({
      message: 'Registration successful!',
      token: generateToken(user),
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        businessId: user.businessId,
        businessName: business.name
      }
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: 'An account with this email already exists.' });
    }
    res.status(500).json({ message: 'Server error during registration', error });
  }
});

// 2. POST /api/auth/staff - Add an account to the authenticated admin's business
router.post('/staff', protect, async (req, res) => {
  if (req.user.role !== 'ADMIN') {
    return res.status(403).json({ message: 'Only business admins can register staff.' });
  }

  const { fullName, email, password, role } = req.body || {};
  if (
    typeof fullName !== 'string' || !fullName.trim() ||
    typeof email !== 'string' || !email.trim() ||
    typeof password !== 'string' || password.length < 8 ||
    !['ADMIN', 'CASHIER'].includes(role)
  ) {
    return res.status(400).json({ message: 'Full name, email, a valid role, and a password of at least 8 characters are required.' });
  }

  try {
    const normalizedEmail = email.trim().toLowerCase();
    const existingUser = await User.findOne({ email: normalizedEmail, businessId: req.user.businessId });
    if (existingUser) {
      return res.status(400).json({ message: 'An account with this email already exists.' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const userDetails = {
      fullName: fullName.trim(),
      email: normalizedEmail,
      password: hashedPassword,
      role,
      businessId: req.user.businessId
    };
    let user;
    try {
      user = await User.create(userDetails);
    } catch (error) {
      if (error.code !== 11000) throw error;

      await ensureBusinessScopedUserEmailIndex();
      try {
        user = await User.create(userDetails);
      } catch (retryError) {
        if (retryError.code === 11000) {
          return res.status(409).json({ message: 'This email is already registered for this business.' });
        }
        throw retryError;
      }
    }

    res.status(201).json({
      message: `${role === 'ADMIN' ? 'Admin' : 'Cashier'} account registered successfully.`,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        businessId: user.businessId
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error during staff registration', error });
  }
});

// 3. POST /api/auth/google - Sign in or register with a verified Google account
router.post('/google', async (req, res) => {
  const { credential, businessName } = req.body || {};
  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(503).json({ message: 'Google sign-in is not configured on this server.' });
  }
  if (typeof credential !== 'string' || !credential) {
    return res.status(400).json({ message: 'A Google credential is required.' });
  }

  let googlePayload;
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID
    });
    googlePayload = ticket.getPayload();
  } catch {
    return res.status(401).json({ message: 'Google sign-in failed. Please try again.' });
  }

  if (
    !googlePayload?.sub ||
    !googlePayload.email ||
    googlePayload.email_verified !== true
  ) {
    return res.status(401).json({ message: 'Google must provide a verified email address.' });
  }

  try {
    const email = googlePayload.email.trim().toLowerCase();
    let user = await User.findOne({ googleId: googlePayload.sub });

    if (!user) {
      user = await User.findOne({ email });
      if (user) {
        if (user.googleId && user.googleId !== googlePayload.sub) {
          return res.status(409).json({ message: 'This account is linked to a different Google account.' });
        }
        user.googleId = googlePayload.sub;
        await user.save();
      } else {
        if (typeof businessName !== 'string' || !businessName.trim()) {
          return res.status(400).json({ message: 'Enter a business name to register with Google.' });
        }

        const business = await Business.create({ name: businessName.trim() });
        try {
          user = await User.create({
            fullName: (googlePayload.name || email).trim(),
            email,
            googleId: googlePayload.sub,
            role: 'ADMIN',
            businessId: business._id
          });
        } catch (error) {
          await Business.deleteOne({ _id: business._id });
          throw error;
        }
      }
    }

    const business = user.businessId
      ? await Business.findById(user.businessId).select('name')
      : null;
    if (!business) {
      return res.status(403).json({ message: 'This account is not linked to a business. Contact support to migrate it.' });
    }

    res.json({
      message: 'Google sign-in successful!',
      token: generateToken(user),
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        businessId: user.businessId,
        businessName: business.name
      }
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: 'An account with this email already exists. Please try Google sign-in again.' });
    }
    res.status(500).json({ message: 'Server error during Google sign-in', error });
  }
});

// 2. POST /api/auth/login - Authenticate user and return token
router.post('/login', async (req, res) => {
  const { email, password, businessName } = req.body || {};

  if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
    return res.status(400).json({ message: 'Email and password are required.' });
  }

  try {
    const users = await User.find({ email: email.trim().toLowerCase() });
    const matches = [];
    for (const candidate of users) {
      if (candidate.password && await bcrypt.compare(password, candidate.password)) {
        matches.push(candidate);
      }
    }
    if (!matches.length) {
      return res.status(400).json({ message: 'Invalid email or password.' });
    }

    let user = matches[0];
    if (typeof businessName === 'string' && businessName.trim()) {
      const businesses = await Business.find({ _id: { $in: matches.map((match) => match.businessId) } }).select('name');
      const selected = businesses.find((business) => business.name.toLowerCase() === businessName.trim().toLowerCase());
      user = selected ? matches.find((match) => String(match.businessId) === String(selected._id)) : null;
      if (!user) return res.status(400).json({ message: 'No matching account was found for that business.' });
    } else if (matches.length > 1) {
      return res.status(400).json({ message: 'This email and password match multiple businesses. Enter the business name to sign in.' });
    }

    const business = user.businessId
      ? await Business.findById(user.businessId).select('name')
      : null;
    if (!business) {
      return res.status(403).json({ message: 'This account is not linked to a business. Contact support to migrate it.' });
    }

    res.json({
      message: 'Login successful!',
      token: generateToken(user),
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        businessId: user.businessId,
        businessName: business.name
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error during login', error });
  }
});

module.exports = router;
