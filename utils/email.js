const { Resend } = require('resend');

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

// Throws rather than silently no-op'ing — a password reset or assignment
// notice that silently fails to send is worse than a loud 500, since the
// caller has no other way to know the email never went out.
async function sendEmail({ to, subject, html }) {
  const resend = getClient();
  if (!resend) {
    throw new Error('Email is not configured (RESEND_API_KEY missing) — cannot send this message');
  }
  const from = process.env.EMAIL_FROM;
  if (!from) {
    throw new Error('EMAIL_FROM is not configured — cannot send this message');
  }
  const { error } = await resend.emails.send({ from, to, subject, html });
  if (error) {
    throw new Error(`Resend error: ${error.message || error}`);
  }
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

async function trySendEmail(fn) {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return false;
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
  sendReviewerAssignedEmail,
  sendSubmissionReceivedEmail,
  sendEditorialDecisionEmail,
};
