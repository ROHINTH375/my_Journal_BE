const multer = require('multer');
const path = require('path');

// Manuscripts are PDF/DOC/DOCX (matches the accept list + validation in
// submission-form.tsx); memory storage because files stream straight into
// GridFS rather than touching disk (Render's filesystem is ephemeral anyway).
const ALLOWED_MIMETYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
]);
const ALLOWED_EXTS = new Set(['.pdf', '.doc', '.docx']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(String(file.originalname || '')).toLowerCase();
    if (ALLOWED_MIMETYPES.has(file.mimetype) && ALLOWED_EXTS.has(ext)) cb(null, true);
    else cb(new Error('Only PDF, DOC, or DOCX files are allowed'));
  }
});

module.exports = upload;
