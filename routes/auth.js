const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Editor = require('../models/Editor');
const auth = require('../middleware/auth');
const { sendAdminPasswordResetEmail } = require('../utils/email');

function setTokenCookie(res, token) {
  const isProd = process.env.NODE_ENV === 'production';
  res.cookie('token', token, {
    httpOnly: true,
    secure: isProd, // required for cross-origin cookies in production (HTTPS)
    sameSite: isProd ? 'none' : 'lax',
    maxAge: 4 * 24 * 60 * 60 * 1000
  });
}

function signEditorToken(editor) {
  return new Promise((resolve, reject) => {
    const payload = {
      editor: { id: editor.id, role: editor.role, tokenVersion: editor.tokenVersion || 0 }
    };
    jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '4d' }, (err, token) => {
      if (err) reject(err);
      else resolve(token);
    });
  });
}

// @route   POST api/auth/login
// @desc    Authenticate editor & get token
// @access  Public
router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !password) {
    return res.status(400).json({ msg: 'Email and password are required' });
  }

  try {
    const editor = await Editor.findOne({ email: cleanEmail });
    if (!editor) {
      return res.status(400).json({ msg: 'Invalid credentials' });
    }

    const isMatch = await bcrypt.compare(password, editor.password);
    if (!isMatch) {
      return res.status(400).json({ msg: 'Invalid credentials' });
    }

    const token = await signEditorToken(editor);
    setTokenCookie(res, token);
    res.json({ token, editor: { id: editor.id, name: editor.name, email: editor.email, role: editor.role } });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   POST api/auth/logout
// @desc    Clear the auth cookie
// @access  Public
router.post('/logout', (req, res) => {
  const isProd = process.env.NODE_ENV === 'production';
  res.cookie('token', '', {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    expires: new Date(0)
  });
  res.json({ msg: 'Logged out successfully' });
});

// @route   GET api/auth/me
// @desc    Get the current editor
// @access  Private
router.get('/me', auth, async (req, res) => {
  try {
    const editor = await Editor.findById(req.editor.id).select('-password -resetTokenHash -resetTokenExpires');
    if (!editor) {
      return res.status(404).json({ msg: 'Editor not found' });
    }
    res.json(editor);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   PATCH api/auth/me/password
// @desc    Change logged-in admin password and invalidate older sessions
// @access  Private
router.patch('/me/password', auth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ msg: 'currentPassword and newPassword are required' });
    }
    if (String(newPassword).length < 10) {
      return res.status(400).json({ msg: 'Admin password must be at least 10 characters' });
    }

    const editor = await Editor.findById(req.editor.id);
    if (!editor) return res.status(404).json({ msg: 'Editor not found' });

    const isMatch = await bcrypt.compare(currentPassword, editor.password);
    if (!isMatch) {
      return res.status(400).json({ msg: 'Current password is incorrect' });
    }

    const salt = await bcrypt.genSalt(10);
    editor.password = await bcrypt.hash(newPassword, salt);
    editor.tokenVersion = (editor.tokenVersion || 0) + 1;
    await editor.save();

    const token = await signEditorToken(editor);
    setTokenCookie(res, token);
    res.json({ msg: 'Password updated', token });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   POST api/auth/password/forgot
// @desc    Send a 1-hour SHA-256 admin password reset link
// @access  Public
router.post('/password/forgot', async (req, res) => {
  const { email, portal } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return res.status(400).json({ msg: 'Email is required' });

  const generic = { msg: 'If an admin account exists for that email, a reset link has been sent.' };

  try {
    const editor = await Editor.findOne({ email: cleanEmail });
    if (!editor) return res.json(generic);

    const rawToken = crypto.randomBytes(32).toString('hex');
    editor.resetTokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    editor.resetTokenExpires = new Date(Date.now() + 60 * 60 * 1000);
    await editor.save();

    const journalBase = (process.env.FRONTEND_URL || process.env.CLIENT_URL || 'https://crossfieldjournal.org').replace(/\/+$/, '');
    const publisherBase = (process.env.PUBLISHER_URL || 'https://publishers.crossfieldjournal.org').replace(/\/+$/, '');
    const targetBase = portal === 'publisher' ? publisherBase : journalBase;
    const resetUrl = `${targetBase}/admin/login/?token=${rawToken}&email=${encodeURIComponent(cleanEmail)}`;
    await sendAdminPasswordResetEmail(cleanEmail, resetUrl);

    res.json(generic);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ msg: err.message || 'Could not send admin reset email' });
  }
});

// @route   POST api/auth/password/reset
// @desc    Reset admin password with valid token & revoke prior sessions
// @access  Public
router.post('/password/reset', async (req, res) => {
  const { email, token, newPassword } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !token || !newPassword) {
    return res.status(400).json({ msg: 'email, token, and newPassword are required' });
  }
  if (String(newPassword).length < 10) {
    return res.status(400).json({ msg: 'Admin password must be at least 10 characters' });
  }

  try {
    const tokenHash = crypto.createHash('sha256').update(String(token)).digest('hex');
    const editor = await Editor.findOne({
      email: cleanEmail,
      resetTokenHash: tokenHash,
      resetTokenExpires: { $gt: new Date() }
    });
    if (!editor) {
      return res.status(400).json({ msg: 'That reset link is invalid or has expired' });
    }

    const salt = await bcrypt.genSalt(10);
    editor.password = await bcrypt.hash(newPassword, salt);
    editor.resetTokenHash = null;
    editor.resetTokenExpires = null;
    editor.tokenVersion = (editor.tokenVersion || 0) + 1;
    await editor.save();

    res.json({ msg: 'Admin password reset — you can now sign in' });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

module.exports = router;
