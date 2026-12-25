const jwt = require('jsonwebtoken');
const Editor = require('../models/Editor');

module.exports = async function (req, res, next) {
  // Get token from cookie (or fallback to header for curl/Postman testing)
  const token = req.cookies.token || req.header('x-auth-token');

  if (!token) {
    return res.status(401).json({ msg: 'No token, authorization denied' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const editorId = decoded?.editor?.id;
    if (!editorId) {
      return res.status(401).json({ msg: 'Token is not valid' });
    }
    const editor = await Editor.findById(editorId).select('_id role tokenVersion');
    if (!editor || (editor.tokenVersion || 0) !== (decoded.editor.tokenVersion || 0)) {
      return res.status(401).json({ msg: 'Session expired. Please log in again.' });
    }
    req.editor = { id: editor.id, role: editor.role };
    next();
  } catch (err) {
    res.status(401).json({ msg: 'Token is not valid' });
  }
};
