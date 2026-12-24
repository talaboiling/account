const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { signToken, toPublicUser, requireAuth } = require('../auth');
const { isMailConfigured, sendVerificationCode } = require('../mailer');

const router = express.Router();

router.post('/login', (req, res) => {
  const { password } = req.body || {};
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email || !password) return res.status(400).json({ error: 'Укажите email и пароль' });

  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!row || !bcrypt.compareSync(password, row.password_hash)) {
    return res.status(401).json({ error: 'Неверный email или пароль' });
  }
  if (row.role === 'client' && !row.verified) {
    return res.status(403).json({ error: 'Email не подтверждён' });
  }
  const user = toPublicUser(row);
  res.json({ token: signToken(user), user });
});

const CODE_TTL_MS = 15 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

// Without SMTP the code is shown on screen, which is only acceptable outside production.
const showCodeOnScreen = () =>
  !isMailConfigured() && (process.env.NODE_ENV !== 'production' || process.env.DEMO_SHOW_CODE === 'true');

function issueCode(email) {
  const code = crypto.randomInt(100000, 1000000).toString();
  db.prepare(`
    INSERT INTO pending_verifications (email, code, created_at, attempts) VALUES (?, ?, ?, 0)
    ON CONFLICT(email) DO UPDATE SET code = excluded.code, created_at = excluded.created_at, attempts = 0
  `).run(email, code, new Date().toISOString());
  return code;
}

async function deliverCode(email, res) {
  const code = issueCode(email);
  if (showCodeOnScreen()) return res.json({ emailSent: false, verificationCode: code });
  try {
    await sendVerificationCode(email, code);
  } catch (err) {
    console.error('Failed to send verification email:', err.message);
    return res.status(502).json({ error: 'Не удалось отправить письмо. Попробуйте ещё раз позже.' });
  }
  res.json({ emailSent: true });
}

router.post('/register', async (req, res) => {
  const { name, orgName, phone, password } = req.body || {};
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!name || !email || !password) return res.status(400).json({ error: 'Заполните все обязательные поля' });
  if (!showCodeOnScreen() && !isMailConfigured()) {
    return res.status(503).json({ error: 'Регистрация временно недоступна: отправка писем не настроена' });
  }

  const existing = db.prepare('SELECT id, verified FROM users WHERE email = ?').get(email);
  if (existing?.verified) return res.status(409).json({ error: 'Email уже зарегистрирован' });

  const hash = bcrypt.hashSync(password, 10);
  if (existing) {
    db.prepare('UPDATE users SET password_hash = ?, name = ?, phone = ?, org_name = ? WHERE id = ?')
      .run(hash, name, phone || null, orgName || null, existing.id);
  } else {
    db.prepare(`
      INSERT INTO users (id, role, email, password_hash, name, position, phone, org_name, verified, created_at)
      VALUES (?, 'client', ?, ?, ?, NULL, ?, ?, 0, ?)
    `).run(uuidv4(), email, hash, name, phone || null, orgName || null, new Date().toISOString());
  }

  await deliverCode(email, res);
});

router.post('/resend-code', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const user = db.prepare('SELECT verified FROM users WHERE email = ?').get(email);
  if (!user || user.verified) return res.status(400).json({ error: 'Нет заявки на подтверждение для этого email' });

  const row = db.prepare('SELECT created_at FROM pending_verifications WHERE email = ?').get(email);
  const waitMs = row ? RESEND_COOLDOWN_MS - (Date.now() - Date.parse(row.created_at)) : 0;
  if (waitMs > 0) {
    const seconds = Math.ceil(waitMs / 1000);
    return res.status(429).json({ error: `Повторно отправить код можно через ${seconds} с`, retryAfter: seconds });
  }

  await deliverCode(email, res);
});

router.post('/verify-email', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const row = db.prepare('SELECT * FROM pending_verifications WHERE email = ?').get(email);
  if (!row) return res.status(400).json({ error: 'Неверный код' });

  if (Date.now() - Date.parse(row.created_at) > CODE_TTL_MS) {
    return res.status(400).json({ error: 'Срок действия кода истёк. Запросите новый код.' });
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    return res.status(429).json({ error: 'Слишком много неверных попыток. Запросите новый код.' });
  }
  if (row.code !== code) {
    db.prepare('UPDATE pending_verifications SET attempts = attempts + 1 WHERE email = ?').run(email);
    return res.status(400).json({ error: 'Неверный код' });
  }

  db.prepare('UPDATE users SET verified = 1 WHERE email = ?').run(email);
  db.prepare('DELETE FROM pending_verifications WHERE email = ?').run(email);
  res.json({ success: true });
});

router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

module.exports = router;
