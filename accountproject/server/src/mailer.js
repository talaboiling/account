const nodemailer = require('nodemailer');

const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM } = process.env;

const configured = Boolean(SMTP_HOST && MAIL_FROM);

const transport = configured
  ? nodemailer.createTransport({
      host: SMTP_HOST,
      port: Number(SMTP_PORT) || 587,
      secure: Number(SMTP_PORT) === 465,
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
    })
  : null;

function isMailConfigured() {
  return configured;
}

async function sendVerificationCode(to, code) {
  await transport.sendMail({
    from: MAIL_FROM,
    to,
    subject: `Код подтверждения: ${code}`,
    text:
      `Здравствуйте!\n\n` +
      `Ваш код подтверждения для регистрации на портале ЦСЭЭ: ${code}\n\n` +
      `Код действует 15 минут. Если вы не регистрировались, просто проигнорируйте это письмо.`,
    html:
      `<p>Здравствуйте!</p>` +
      `<p>Ваш код подтверждения для регистрации на портале ЦСЭЭ:</p>` +
      `<p style="font-size:28px;font-weight:bold;letter-spacing:4px">${code}</p>` +
      `<p>Код действует 15 минут. Если вы не регистрировались, просто проигнорируйте это письмо.</p>`,
  });
}

module.exports = { isMailConfigured, sendVerificationCode };
