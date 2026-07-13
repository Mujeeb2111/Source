import nodemailer from 'nodemailer';

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;

  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;

  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: parseInt(SMTP_PORT || '587', 10),
    secure: parseInt(SMTP_PORT || '587', 10) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
  return transporter;
}

/**
 * Send the signup OTP to a user's email.
 * Falls back to console.log if SMTP is not configured or if sending fails.
 * Never throws — a broken email server must not block user signup.
 */
export async function sendOtpEmail(email, code) {
  const t = getTransporter();

  if (!t) {
    console.log(`[DEV — no SMTP] OTP for ${email}: ${code}`);
    return;
  }

  const from = process.env.SMTP_FROM || process.env.SMTP_USER;

  try {
    await t.sendMail({
      from: `"Gigaplug" <${from}>`,
      to: email,
      subject: 'Your Gigaplug verification code',
      text: `Your verification code is: ${code}\n\nThis code expires in 10 minutes.`,
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px">
          <h2 style="color:#7c3aed;margin-bottom:8px">Gigaplug</h2>
          <p style="color:#374151;font-size:16px">Your verification code:</p>
          <div style="background:#f3f4f6;border-radius:8px;padding:24px;text-align:center;margin:24px 0">
            <span style="font-size:36px;font-weight:700;letter-spacing:12px;color:#111827">${code}</span>
          </div>
          <p style="color:#6b7280;font-size:14px">This code expires in <strong>10 minutes</strong>.</p>
          <p style="color:#6b7280;font-size:14px">If you didn't request this, ignore this email.</p>
        </div>
      `,
    });
  } catch (err) {
    // Reset cached transporter so a future request gets a fresh connection attempt.
    transporter = null;
    // Log but do NOT re-throw — the OTP is already persisted in the DB.
    // An admin can retrieve it from the console or the pending_verifications table.
    console.error(`[email] Failed to send OTP to ${email}: ${err.message}`);
    console.log(`[email-fallback] OTP for ${email}: ${code}`);
  }
}
