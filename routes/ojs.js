const express = require('express');
const router = express.Router();
const { checkOjsHealth, getOjsConfig, syncFromOjs } = require('../utils/ojs');

// @route   GET /api/ojs/status
// @desc    Public OJS configuration & connectivity summary (no secrets exposed)
// @access  Public
router.get('/status', async (req, res) => {
  try {
    const health = await checkOjsHealth();
    res.json(health);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ msg: 'Failed to check OJS status' });
  }
});

// @route   POST /api/ojs/webhook
// @desc    Webhook for OJS (or cron) to trigger an immediate sync of published issues/articles
// @access  Protected by OJS_WEBHOOK_SECRET
router.post('/webhook', async (req, res) => {
  const cfg = getOjsConfig();
  if (!cfg.webhookSecret) {
    return res.status(501).json({ msg: 'OJS_WEBHOOK_SECRET is not configured on this server' });
  }

  const provided = req.get('x-ojs-webhook-secret') || req.query.secret || req.body?.secret;
  if (provided !== cfg.webhookSecret) {
    return res.status(401).json({ msg: 'Invalid webhook secret' });
  }

  try {
    const result = await syncFromOjs();
    res.json(result);
  } catch (err) {
    console.error('OJS webhook sync error:', err.message);
    res.status(err.status || 500).json({ msg: err.message });
  }
});

module.exports = router;
