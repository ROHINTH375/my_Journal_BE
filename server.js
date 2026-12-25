const dns = require('dns');
const http = require('http');
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const dotenv = require('dotenv');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const cookie = require('cookie');
const jwt = require('jsonwebtoken');
const { Server: SocketIOServer } = require('socket.io');

dotenv.config();

// The local/VPN DNS resolver can fail to answer the SRV+TXT queries that
// mongodb+srv:// needs (seen as ETIMEOUT on queryTxt), even though the
// hostname otherwise resolves fine. Point Node at public resolvers so the
// Atlas SRV lookup succeeds regardless of the host's default DNS setup.
dns.setServers(['8.8.8.8', '1.1.1.1']);

const app = express();

// Render terminates TLS behind a reverse proxy and sets X-Forwarded-For;
// trust 1 proxy hop so express-rate-limit identifies client IPs accurately.
app.set('trust proxy', 1);

app.use(helmet());

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false
});
app.use('/api/', limiter);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { msg: 'Too many authentication attempts. Please try again in 15 minutes.' }
});
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/password', authLimiter);
app.use('/api/users/login', authLimiter);
app.use('/api/users/register', authLimiter);
app.use('/api/users/password', authLimiter);
app.use('/api/ojs/webhook', authLimiter);

app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

const allowedOrigins = [
  process.env.CLIENT_URL,
  process.env.FRONTEND_URL,
  process.env.PUBLISHER_URL,
  process.env.OJS_URL,
  process.env.OJS_PUBLIC_URL,
  'https://crossfieldjournal.org',
  'https://www.crossfieldjournal.org',
  'https://publishers.crossfieldjournal.org',
  'https://press.crossfieldjournal.org',
  'https://ojs.crossfieldjournal.org',
  'https://my-journal-fe.rohinths-dev.workers.dev',
  'https://crossfield-publishers.rohinths-dev.workers.dev',
  'https://rohinth375.github.io',
  'https://journalwebsite1904-one.vercel.app',
  ...(process.env.NODE_ENV !== 'production' ? ['http://localhost:3000', 'http://localhost:3001'] : [])
].filter(Boolean);

// Shared by the REST CORS middleware and the Socket.IO CORS check below, so
// the two surfaces can't drift out of sync.
function isOriginAllowed(origin) {
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  if (
    process.env.NODE_ENV !== 'production' &&
    (origin.startsWith('http://localhost') || origin.startsWith('http://127.0.0.1'))
  ) {
    return true;
  }
  return false;
}

app.use(cors({
  origin: function (origin, callback) {
    if (isOriginAllowed(origin)) {
      callback(null, true);
    } else {
      console.error('CORS blocked request from origin:', origin);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true
}));

// Strip Mongo operator keys ($, .) from user input — express-mongo-sanitize is
// skipped for the same Express 5 compatibility reason tyreshop-server dropped it.
const sanitizeObject = (obj) => {
  if (!obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    if (
      key.startsWith('$') ||
      key.includes('.') ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      delete obj[key];
    } else if (typeof obj[key] === 'object') {
      sanitizeObject(obj[key]);
    }
  }
};
app.use((req, res, next) => {
  ['body', 'params', 'query'].forEach((k) => {
    if (req[k]) sanitizeObject(req[k]);
  });
  next();
});

mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('MongoDB Connected'))
  .catch((err) => console.log('MongoDB Connection Error:', err));

app.use('/api/auth', require('./routes/auth'));
app.use('/api/users', require('./routes/userAuth'));
app.use('/api/articles', require('./routes/articles'));
app.use('/api/board', require('./routes/board').router);
app.use('/api/books', require('./routes/books').router);
app.use('/api/issues', require('./routes/issues'));
app.use('/api/files', require('./routes/files'));
app.use('/api/submissions', require('./routes/submissions'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/admin/board', require('./routes/adminBoard'));
app.use('/api/admin/books', require('./routes/adminBooks'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/ojs', require('./routes/ojs'));

const { getOjsConfig, syncFromOjs } = require('./utils/ojs');

app.get('/api/health', (req, res) => {
  const ojs = getOjsConfig();
  res.json({
    ok: true,
    mongoConnected: mongoose.connection.readyState === 1,
    ojsConfigured: ojs.configured,
    ojsApiConfigured: ojs.apiConfigured
  });
});

// Catches multer errors (bad file type, too large) and the CORS rejection
// thrown in the origin callback above, so they come back as JSON instead of
// Express's default HTML error page / stack trace.
app.use((err, req, res, next) => {
  if (!err) return next();
  console.error(err.message);
  res.status(400).json({ msg: err.message || 'Request error' });
});

const server = http.createServer(app);

const io = new SocketIOServer(server, {
  cors: {
    origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
    credentials: true
  }
});

// Authenticate the socket using the same JWT cookies the REST API reads —
// either an Editor ('token') or a User ('user_token') session — then join a
// room keyed exactly the way utils/notify.js addresses notifications:
// `${recipientType.toLowerCase()}:${id}`.
io.use((socket, next) => {
  try {
    const cookies = cookie.parse(socket.handshake.headers.cookie || '');
    if (cookies.user_token) {
      const decoded = jwt.verify(cookies.user_token, process.env.JWT_SECRET);
      socket.data.room = `user:${decoded.user.id}`;
    } else if (cookies.token) {
      const decoded = jwt.verify(cookies.token, process.env.JWT_SECRET);
      socket.data.room = `editor:${decoded.editor.id}`;
    } else {
      return next(new Error('Unauthorized'));
    }
    next();
  } catch (err) {
    next(new Error('Unauthorized'));
  }
});

io.on('connection', (socket) => {
  socket.join(socket.data.room);
});

app.set('io', io);

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  const intervalMs = Number(process.env.OJS_SYNC_INTERVAL_MS || 0);
  const ojs = getOjsConfig();
  if (intervalMs > 0 && ojs.apiConfigured) {
    setInterval(() => {
      syncFromOjs().catch((err) => console.error('Scheduled OJS sync failed:', err.message));
    }, intervalMs);
  }
});
