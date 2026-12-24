const express = require('express');
const router = express.Router();
const BoardMember = require('../models/BoardMember');

const ROLE_ORDER = {
  'editor-in-chief': 0,
  'associate-editor': 1,
  'board-member': 2,
};

function sortMembers(list) {
  return [...list].sort((a, b) => {
    const ra = ROLE_ORDER[a.role] ?? 9;
    const rb = ROLE_ORDER[b.role] ?? 9;
    if (ra !== rb) return ra - rb;
    return new Date(a.joinedDate || a.createdAt || 0) - new Date(b.joinedDate || b.createdAt || 0);
  });
}

// @route   GET /api/board
// @desc    Public verified Editorial Board members
router.get('/', async (req, res) => {
  try {
    const members = await BoardMember.find({ active: true }).lean();
    res.json(sortMembers(members));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

module.exports = { router, sortMembers };
