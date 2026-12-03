/**
 * Outgoing email (red-zone escalation to trusted contacts) through Gmail SMTP with an app password.
 * Without GMAIL_USER / GMAIL_APP_PASSWORD nothing is sent: the email is logged (recipient only)
 * and reported as not sent, so the rest of the escalation still works.
 */
const config = require('../config/env');
const logger = require('../utils/logger');

let transport = null;
function getTransport() {
  if (transport) return transport;
  const nodemailer = require('nodemailer');
  transport = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: config.mail.gmailUser, pass: config.mail.gmailAppPassword }
  });
  return transport;
}

const isConfigured = () => Boolean(config.mail.gmailUser && config.mail.gmailAppPassword);

/** Returns { sent: boolean, reason? }. Never throws. */
async function send({ to, subject, html, text }) {
  if (!isConfigured()) {
    logger.warn('Email not sent: GMAIL_USER / GMAIL_APP_PASSWORD are not set', { to });
    return { sent: false, reason: 'not_configured' };
  }
  try {
    await getTransport().sendMail({
      from: `"${config.mail.fromName}" <${config.mail.gmailUser}>`,
      to,
      subject,
      html,
      text
    });
    return { sent: true };
  } catch (err) {
    logger.error('Email send failed', { to, error: err.message });
    return { sent: false, reason: 'send_failed' };
  }
}

module.exports = { send, isConfigured };
