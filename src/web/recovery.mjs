import { createHash, randomBytes } from 'node:crypto';
import { encodePassword, validPassword } from './accounts.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const invalidToken = () => { throw new Error('INVALID_RECOVERY_TOKEN'); };
export const validEmail = value => typeof value === 'string' && value.length <= 254 &&
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(value) && !/\s/.test(value);

export class WebRecovery {
  constructor(accounts, send) {
    this.accounts = accounts;
    this.db = accounts.db;
    this.send = send;
  }

  issue(accountId, purpose, email) {
    const token = randomBytes(32).toString('base64url');
    this.db.run('INSERT OR REPLACE INTO web_email_tokens VALUES (?,?,?,?,?)',
      accountId, purpose, digest(token), email, Date.now() + 30 * 60000);
    return { purpose, email, token };
  }

  lookup(token, purpose) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) invalidToken();
    const row = this.db.get('SELECT * FROM web_email_tokens WHERE token_hash=? AND purpose=? AND expires_at>?',
      digest(token), purpose, Date.now());
    return row || invalidToken();
  }

  async welcome(accountId, email) {
    try {
      const message = this.issue(accountId, 'verify', email);
      await this.send({ ...message, welcome: true });
      return true;
    } catch {
      console.error('GuessGame welcome email delivery failed');
      return false;
    }
  }

  async enroll(accountId, email, password) {
    if (!validEmail(email)) throw new Error('INVALID_EMAIL');
    this.accounts.rate('recovery-enroll:' + accountId, 5);
    const previous = await this.accounts.verifyCurrentPassword(accountId, password);
    const message = this.db.transaction(() => {
      if (this.db.get('SELECT password_hash FROM web_accounts WHERE id=?', accountId)?.password_hash !== previous) {
        throw new Error('INVALID_CREDENTIALS');
      }
      return this.issue(accountId, 'verify', email);
    });
    try { await this.send(message); }
    catch { throw new Error('EMAIL_DELIVERY_FAILED'); }
  }

  verify(token) {
    this.db.transaction(() => {
      const row = this.lookup(token, 'verify');
      this.db.run('UPDATE web_accounts SET recovery_email=? WHERE id=?', row.email, row.account_id);
      this.db.run('DELETE FROM web_email_tokens WHERE account_id=?', row.account_id);
    });
  }

  async request(username, ip, { respondBeforeDelivery = false } = {}) {
    this.accounts.rate('recovery-request:' + ip, 8);
    if (typeof username !== 'string' || !/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) return;
    const message = this.db.transaction(() => {
      const account = this.db.get('SELECT id,recovery_email FROM web_accounts WHERE username_key=?', username.toLowerCase());
      if (!account?.recovery_email) return;
      const pending = this.db.get("SELECT expires_at FROM web_email_tokens WHERE account_id=? AND purpose='reset'", account.id);
      if (pending?.expires_at > Date.now()) return;
      return this.issue(account.id, 'reset', account.recovery_email);
    });
    if (!message) return;
    const deliver = async () => {
      try { await this.send(message); }
      catch {
        this.db.run('DELETE FROM web_email_tokens WHERE token_hash=?', digest(message.token));
        console.error('GuessGame recovery email delivery failed');
      }
    };
    if (respondBeforeDelivery) {
      setImmediate(() => deliver().catch(() => console.error('GuessGame recovery cleanup failed')));
    } else {
      await deliver();
    }
  }

  async reset(token, password, ip) {
    this.accounts.rate('recovery-reset:' + ip, 12);
    if (!validPassword(password)) throw new Error('INVALID_PASSWORD');
    this.lookup(token, 'reset');
    const hash = await this.accounts.hashingTask(() => encodePassword(password));
    this.db.transaction(() => {
      const row = this.lookup(token, 'reset');
      this.db.run('UPDATE web_accounts SET password_hash=? WHERE id=?', hash, row.account_id);
      this.db.run('DELETE FROM web_sessions WHERE account_id=?', row.account_id);
      this.db.run('DELETE FROM web_email_tokens WHERE account_id=?', row.account_id);
    });
  }
}
