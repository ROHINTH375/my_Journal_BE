const { Resend } = require('resend');
const nodemailer = require('nodemailer');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let client = null;
function getClient() {
  if (!process.env.RESEND_API_KEY) return null;
  if (!client) client = new Resend(process.env.RESEND_API_KEY);
  return client;
}

let smtpTransporter = null;
function getSmtpTransporter() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  if (!smtpTransporter) {
    const port = Number(process.env.SMTP_PORT || 465);
    smtpTransporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
  }
  return smtpTransporter;
}

// Supports either Resend (RESEND_API_KEY) or Hostinger/generic SMTP (SMTP_HOST + SMTP_USER + SMTP_PASS).
async function sendEmail({ to, subject, html }) {
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER || 'editor@crossfieldjournal.org';
  const resend = getClient();
  if (resend) {
    const { error } = await resend.emails.send({ from, to, subject, html });
    if (error) {
      throw new Error(`Resend error: ${error.message || error}`);
    }
    return;
  }

  const transporter = getSmtpTransporter();
  if (transporter) {
    await transporter.sendMail({ from, to, subject, html });
    return;
  }

  throw new Error('Email is not configured (set RESEND_API_KEY or SMTP_HOST/SMTP_USER/SMTP_PASS)');
}

function sendPasswordResetEmail(to, resetUrl) {
  const safeUrl = escapeHtml(resetUrl);
  return sendEmail({
    to,
    subject: 'Reset your Crossfield password',
    html: `
      <p>Someone requested a password reset for this Crossfield account.</p>
      <p><a href="${safeUrl}">Click here to set a new password</a>. This link expires in 1 hour.</p>
      <p>If you didn't request this, you can ignore this email.</p>
    `
  });
}

function sendReviewerAssignedEmail(to, submissionTitle, dashboardUrl) {
  const safeTitle = escapeHtml(submissionTitle);
  const safeUrl = escapeHtml(dashboardUrl);
  return sendEmail({
    to,
    subject: 'You have been assigned a manuscript to review',
    html: `
      <p>You've been assigned to review <strong>${safeTitle}</strong> for Crossfield Journal.</p>
      <p><a href="${safeUrl}">Accept or decline this invitation on your dashboard</a>.</p>
    `
  });
}

function sendSubmissionReceivedEmail(to, referenceId, title, dashboardUrl) {
  const safeRef = escapeHtml(referenceId);
  const safeTitle = escapeHtml(title);
  const safeUrl = escapeHtml(dashboardUrl);
  return sendEmail({
    to,
    subject: `Submission Received (${referenceId}) — Crossfield Journal`,
    html: `
      <p>Thank you for submitting your manuscript <strong>${safeTitle}</strong> to Crossfield Journal.</p>
      <p>Reference ID: <strong>${safeRef}</strong></p>
      <p><a href="${safeUrl}">Track your submission status on your dashboard</a>.</p>
    `
  });
}

function sendEditorialDecisionEmail(to, referenceId, title, status, note, dashboardUrl) {
  const label = String(status || '').replace(/_/g, ' ');
  const safeRef = escapeHtml(referenceId);
  const safeTitle = escapeHtml(title);
  const safeLabel = escapeHtml(label);
  const safeNote = escapeHtml(note);
  const safeUrl = escapeHtml(dashboardUrl);
  return sendEmail({
    to,
    subject: `Editorial Update (${referenceId}): ${label}`,
    html: `
      <p>There is an editorial update on your manuscript <strong>${safeTitle}</strong> (${safeRef}).</p>
      <p>Current status: <strong style="text-transform:capitalize">${safeLabel}</strong></p>
      ${note ? `<p>Editorial note: ${safeNote}</p>` : ''}
      <p><a href="${safeUrl}">View details on your dashboard</a>.</p>
    `
  });
}

function sendAdminPasswordResetEmail(to, resetUrl) {
  const safeUrl = escapeHtml(resetUrl);
  return sendEmail({
    to,
    subject: 'Reset your Crossfield Admin password',
    html: `
      <p>Someone requested a password reset for your Crossfield Editorial / Publisher Admin account.</p>
      <p><a href="${safeUrl}">Click here to set a new admin password</a>. This link expires in 1 hour.</p>
      <p>If you didn't request this, you can safely ignore this email.</p>
    `
  });
}

async function trySendEmail(fn) {
  const hasResend = Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
  const hasSmtp = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  if (!hasResend && !hasSmtp) return false;
  try {
    await fn();
    return true;
  } catch (err) {
    console.error('Best-effort email error:', err.message);
    return false;
  }
}

module.exports = {
  sendEmail,
  trySendEmail,
  sendPasswordResetEmail,
  sendAdminPasswordResetEmail,
  sendReviewerAssignedEmail,
  sendSubmissionReceivedEmail,
  sendEditorialDecisionEmail,
};
