/* Create the owner (first run) or any user from the server's command line.
   Usage: node scripts/create-user.js <email> "<Full name>" [owner|admin|member]
   Prints a temporary password. The user must change it at first sign-in. */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { openDb } = require('./db.js');

const [email, name, access = 'owner'] = process.argv.slice(2);
if (!email || !name || !['owner', 'admin', 'member'].includes(access)) {
  console.log('Usage: node scripts/create-user.js <email> "<Full name>" [owner|admin|member]');
  process.exit(1);
}
const db = openDb();
const pw = crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, 'x');
const existing = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(email);
if (existing) {
  db.prepare('UPDATE users SET pass_hash = ?, must_change = 1, active = 1, access = ? WHERE id = ?').run(bcrypt.hashSync(pw, 12), access, existing.id);
  console.log(`Password reset for ${email} (${access}).`);
} else {
  db.prepare('INSERT INTO users (email, name, access, pass_hash, must_change) VALUES (?, ?, ?, ?, 1)').run(email, name, access, bcrypt.hashSync(pw, 12));
  console.log(`Created ${access}: ${name} <${email}>`);
}
console.log(`Temporary password: ${pw}`);
