const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true },
  role: { type: String, enum: ['author', 'reviewer'], required: true },
  affiliation: { type: String, default: '' },
  country: { type: String, default: '' },
  keywords: { type: [String], default: [] },
  bio: { type: String, default: '' },
  tokenVersion: { type: Number, default: 0 },
  resetTokenHash: { type: String, default: null },
  resetTokenExpires: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.model('User', UserSchema);
