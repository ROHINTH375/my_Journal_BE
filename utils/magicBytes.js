const MAGIC_SIGNATURES = {
  '.pdf': (buf) => buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-',
  '.doc': (buf) =>
    buf.length >= 8 &&
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0 &&
    buf[4] === 0xa1 &&
    buf[5] === 0xb1 &&
    buf[6] === 0x1a &&
    buf[7] === 0xe1,
  '.docx': (buf) =>
    buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04,
  '.epub': (buf) =>
    buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04,
  '.jpg': (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  '.jpeg': (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  '.png': (buf) =>
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a,
  '.webp': (buf) =>
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP',
};

const path = require('path');

/**
 * Verify both filename extension and binary magic signature of an uploaded buffer.
 */
function verifyFileMagic(buffer, originalname, allowedExts) {
  const ext = path.extname(String(originalname || '')).toLowerCase();
  if (!allowedExts.includes(ext)) {
    return { ok: false, msg: `Unsupported file extension. Allowed: ${allowedExts.join(', ')}` };
  }
  const checker = MAGIC_SIGNATURES[ext];
  if (!Buffer.isBuffer(buffer) || !checker || !checker(buffer)) {
    return { ok: false, msg: `File contents do not match a valid ${ext} file` };
  }
  return { ok: true, ext };
}

module.exports = { verifyFileMagic };
