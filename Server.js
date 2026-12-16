const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const dns = require('node:dns');
require('dotenv').config();

const authRoutes = require('./routes/authRoutes');
const posRoutes = require('./routes/posRoutes');
const { ensureBusinessScopedUserEmailIndex } = require('./utils/userIndexes');

const app = express();
let databaseReady = false;

app.use(cors());
app.use(express.json());

app.get('/', (_req, res) => {
  res.json({
    name: 'POS API',
    status: 'running',
    health: '/api/health'
  });
});

app.get('/api/health', (_req, res) => {
  const connected = databaseReady && mongoose.connection.readyState === 1;
  res.status(connected ? 200 : 503).json({
    status: connected ? 'ok' : 'unavailable',
    database: connected ? 'connected' : 'disconnected'
  });
});

// Keep API requests responsive while MongoDB is temporarily unavailable.
app.use('/api', (_req, res, next) => {
  if (!databaseReady || mongoose.connection.readyState !== 1) {
    return res.status(503).json({ message: 'Database is initializing or unavailable. Please try again shortly.' });
  }
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api/pos', posRoutes);

app.use((error, _req, res, next) => {
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({
      message: 'Invalid JSON request body. Use double-quoted property names and string values.'
    });
  }
  next(error);
});

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function connectWithRetry() {
  let retryDelay = 2000;

  while (!databaseReady) {
    try {
      if (mongoose.connection.readyState !== 1) {
        await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
      }
      await ensureBusinessScopedUserEmailIndex();
      databaseReady = true;
      console.log('MongoDB connected');
      return;
    } catch (error) {
      const reason = error.code || error.name || 'connection error';
      console.error(`MongoDB setup failed (${reason}); retrying in ${Math.round(retryDelay / 1000)}s.`);
      await wait(retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30000);
    }
  }
}

async function startServer() {
  const missing = ['MONGO_URI', 'JWT_SECRET'].filter((key) => !process.env[key]);
  if (missing.length) {
    throw new Error(`Missing required environment variable(s): ${missing.join(', ')}. Copy .env.example to .env and configure it.`);
  }

  const dnsServers = (process.env.MONGODB_DNS_SERVERS || '')
    .split(',')
    .map((server) => server.trim())
    .filter(Boolean);
  if (dnsServers.length) {
    try {
      dns.setServers(dnsServers);
      console.log(`Using configured DNS resolver(s) for MongoDB: ${dnsServers.join(', ')}`);
    } catch (error) {
      throw new Error(`Invalid MONGODB_DNS_SERVERS setting: ${error.message}`);
    }
  }

  const port = Number(process.env.PORT) || 5000;
  const server = app.listen(port, () => {
    console.log(`Server is running on port ${port}`);
  });
  void connectWithRetry();
  return server;
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(`POS API startup failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { app, startServer };
