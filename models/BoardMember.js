const mongoose = require('mongoose');

const BOARD_ROLES = ['editor-in-chief', 'associate-editor', 'board-member'];

const BoardMemberSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: BOARD_ROLES, default: 'board-member' },
    designation: { type: String, required: true, trim: true },
    department: { type: String, default: '', trim: true },
    field: { type: String, required: true, trim: true },
    affiliation: { type: String, required: true, trim: true },
    country: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    profileUrl: { type: String, required: true, trim: true },
    joinedDate: { type: Date, default: Date.now },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

BoardMemberSchema.statics.ROLES = BOARD_ROLES;

module.exports = mongoose.model('BoardMember', BoardMemberSchema);
