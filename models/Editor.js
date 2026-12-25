const mongoose = require('mongoose');

const EditorSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true },
  role: { type: String, enum: ['editor', 'admin'], default: 'editor' },
  tokenVersion: { type: Number, default: 0 },
  resetTokenHash: { type: String, default: null },
  resetTokenExpires: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.model('Editor', EditorSchema);
