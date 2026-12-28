
import nodemailer from 'nodemailer';

interface AuthEmailOptions {
  to: string;
  subject: string;
  message: string;
  link: string;
}

const isProduction = process.env.NODE_ENV === 'production';

const smtpHost = process.env.SMTP_HOST;
const smtpPort = Number(process.env.SMTP_PORT || 587);
const smtpUser = process.env.SMTP_USER;
const smtpPass = process.env.SMTP_PASS;
const emailFrom = process.env.EMAIL_FROM;

const smtpConfigured = Boolean(
  smtpHost && smtpUser && smtpPass && emailFrom
);

const transporter = smtpConfigured
  ? nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: process.env.SMTP_SECURE === 'true',
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    })
  : null;

export async function sendAuthEmail({
  to,
  subject,
  message,
  link,
}: AuthEmailOptions): Promise<void> {
  if (!isProduction) {
    console.info(`[AUTH EMAIL] To: ${to}`);
    console.info(`[AUTH EMAIL] Subject: ${subject}`);
    console.info(`[AUTH EMAIL] Link: ${link}`);
    return;
  }

  if (!transporter || !emailFrom) {
    throw new Error('SMTP email configuration is missing.');
  }

  await transporter.sendMail({
    from: emailFrom,
    to,
    subject,
    text: `${message}\n\n${link}\n\nThis link expires in 15 minutes.`,
    html: `
      <p>${message}</p>
      <p><a href="${link}">Continue</a></p>
      <p>This link expires in 15 minutes.</p>
    `,
  });
}
