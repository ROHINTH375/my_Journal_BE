const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const auth = require('../middleware/auth');
const BoardMember = require('../models/BoardMember');
const { sortMembers } = require('./board');

const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'yahoo.co.in',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'aol.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
]);

function hasPersonalEmailDomain(email) {
  const domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
  return PERSONAL_EMAIL_DOMAINS.has(domain);
}

router.use(auth);

// @route   GET /api/admin/board
router.get('/', async (req, res) => {
  try {
    const members = await BoardMember.find({}).lean();
    res.json(sortMembers(members));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   POST /api/admin/board
router.post('/', async (req, res) => {
  try {
    const {
      name,
      role,
      designation,
      department,
      field,
      affiliation,
      country,
      email,
      profileUrl,
      joinedDate,
      active,
    } = req.body || {};

    if (!name || !designation || !field || !affiliation || !country || !profileUrl) {
      return res.status(400).json({
        msg: 'Name, designation, field, complete affiliation/address, country, and institutional profile URL are required.',
      });
    }
    if (!/^https?:\/\//i.test(String(profileUrl).trim())) {
      return res.status(400).json({ msg: 'Institutional profile URL must begin with http:// or https://' });
    }

    const member = new BoardMember({
      name: String(name).trim(),
      role: BoardMember.ROLES.includes(role) ? role : 'board-member',
      designation: String(designation).trim(),
      department: String(department || '').trim(),
      field: String(field).trim(),
      affiliation: String(affiliation).trim(),
      country: String(country).trim(),
      email: String(email || '').trim().toLowerCase(),
      profileUrl: String(profileUrl).trim(),
      joinedDate: joinedDate ? new Date(joinedDate) : new Date(),
      active: active === undefined ? true : Boolean(active),
    });

    await member.save();
    res.status(201).json({
      member,
      warning: member.email && hasPersonalEmailDomain(member.email)
        ? 'Note: ISSN India requires official institutional email IDs (personal domains like Gmail/Yahoo may be rejected).'
        : null,
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   PUT /api/admin/board/:id
router.put('/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid board member id' });
    }
    const member = await BoardMember.findById(req.params.id);
    if (!member) return res.status(404).json({ msg: 'Editorial board member not found' });

    const {
      name,
      role,
      designation,
      department,
      field,
      affiliation,
      country,
      email,
      profileUrl,
      joinedDate,
      active,
    } = req.body || {};

    if (name !== undefined) member.name = String(name).trim();
    if (role && BoardMember.ROLES.includes(role)) member.role = role;
    if (designation !== undefined) member.designation = String(designation).trim();
    if (department !== undefined) member.department = String(department).trim();
    if (field !== undefined) member.field = String(field).trim();
    if (affiliation !== undefined) member.affiliation = String(affiliation).trim();
    if (country !== undefined) member.country = String(country).trim();
    if (email !== undefined) member.email = String(email).trim().toLowerCase();
    if (profileUrl !== undefined) {
      const cleanUrl = String(profileUrl).trim();
      if (!/^https?:\/\//i.test(cleanUrl)) {
        return res.status(400).json({ msg: 'Institutional profile URL must begin with http:// or https://' });
      }
      member.profileUrl = cleanUrl;
    }
    if (joinedDate !== undefined && joinedDate) member.joinedDate = new Date(joinedDate);
    if (active !== undefined) member.active = Boolean(active);

    await member.save();
    res.json({
      member,
      warning: member.email && hasPersonalEmailDomain(member.email)
        ? 'Note: ISSN India requires official institutional email IDs (personal domains like Gmail/Yahoo may be rejected).'
        : null,
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

// @route   DELETE /api/admin/board/:id
router.delete('/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ msg: 'Invalid board member id' });
    }
    const member = await BoardMember.findById(req.params.id);
    if (!member) return res.status(404).json({ msg: 'Editorial board member not found' });
    await member.deleteOne();
    res.json({ msg: 'Editorial board member removed' });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server error');
  }
});

module.exports = router;
