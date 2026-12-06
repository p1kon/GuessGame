import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync } from 'node:crypto';

const [file, username] = process.argv.slice(-2);
if (!file || !/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) throw new Error('Expected database path and web login');
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const password = Buffer.concat(chunks).toString('utf8');
if (password.length < 12 || password.length > 128) throw new Error('Password must contain 12–128 characters');
const salt = randomBytes(16).toString('hex');
const hash = salt + ':' + scryptSync(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }).toString('hex');
const db = new DatabaseSync(file);
try {
  db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
  const account = db.prepare('SELECT id FROM web_accounts WHERE username_key=?').get(username.toLowerCase());
  if (!account) throw new Error('Web account not found');
  db.prepare('UPDATE web_accounts SET password_hash=? WHERE id=?').run(hash, account.id);
  db.prepare('DELETE FROM web_sessions WHERE account_id=?').run(account.id);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='web_email_tokens'").get()) {
    db.prepare('DELETE FROM web_email_tokens WHERE account_id=?').run(account.id);
  }
  db.exec('COMMIT');
  console.log('Password updated. Existing web sessions revoked.');
} finally {
  db.close();
}
