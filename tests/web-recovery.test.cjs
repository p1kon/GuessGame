const { test } = require('node:test');
const assert = require('node:assert/strict');

test('verified email recovers the same participant with an expiring single-use token', async t => {
  const { GameService } = await import('../src/service/game-service.mjs');
  const { WebAccounts } = await import('../src/web/accounts.mjs');
  const { WebRecovery } = await import('../src/web/recovery.mjs');
  const service = new GameService(':memory:');
  t.after(() => service.close());
  const accounts = new WebAccounts(service, { registrationCode: 'test', consentText: 'test' });
  const sent = [];
  const recovery = new WebRecovery(accounts, async message => sent.push(message));
  const session = await accounts.register({ username: 'Pavel', password: 'original-password', registrationCode: 'test', consent: true }, 'test');
  const account = accounts.authenticate(session.token);

  await recovery.request('pavel', 'test');
  assert.equal(sent.length, 0);
  await recovery.enroll(account.id, 'pavel@example.test', 'original-password');
  await recovery.request('pavel', 'test');
  assert.equal(sent.length, 1);
  recovery.verify(sent[0].token);
  assert.throws(() => recovery.verify(sent[0].token), /INVALID_RECOVERY_TOKEN/);
  await recovery.request('PAVEL', 'test');
  const expired = sent[1].token;
  service.repository.run("UPDATE web_email_tokens SET expires_at=0 WHERE purpose='reset'");
  await assert.rejects(recovery.reset(expired, 'expired-password', 'test'), /INVALID_RECOVERY_TOKEN/);
  await recovery.request('pavel', 'test');
  const token = sent[2].token;
  assert.equal(service.repository.get('SELECT 1 FROM web_email_tokens WHERE token_hash=?', token), undefined);
  await recovery.reset(token, 'replacement-password', 'test');
  await assert.rejects(recovery.reset(token, 'another-password', 'test'), /INVALID_RECOVERY_TOKEN/);
  assert.throws(() => accounts.authenticate(session.token), /UNAUTHORIZED/);
  await assert.rejects(accounts.login({ username: 'pavel', password: 'original-password' }, 'test'), /INVALID_CREDENTIALS/);
  const updated = await accounts.login({ username: 'pavel', password: 'replacement-password' }, 'test');
  assert.equal(accounts.authenticate(updated.token).participantId, account.participantId);
});

test('recovery HTTP requests give the same response for registered and unknown logins', async t => {
  const { GameService } = await import('../src/service/game-service.mjs');
  const { WebAccounts } = await import('../src/web/accounts.mjs');
  const { WebRecovery } = await import('../src/web/recovery.mjs');
  const { createWebServer } = await import('../src/web/server.mjs');
  const service = new GameService(':memory:');
  const accounts = new WebAccounts(service, { registrationCode: 'test', consentText: 'test' });
  const sent = [];
  const recovery = new WebRecovery(accounts, async message => sent.push(message));
  const server = createWebServer({ service, accounts, recovery, origin: 'http://localhost', secureCookies: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    service.close();
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = (route, body, headers = {}) => fetch(url + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost', ...headers },
    body: JSON.stringify(body)
  });
  const registered = await post('/api/auth/register', { username: 'tester', password: 'test-long-password', registrationCode: 'test', consent: true });
  const cookie = registered.headers.get('set-cookie').split(';')[0];
  const me = await (await fetch(url + '/api/auth/me', { headers: { Cookie: cookie } })).json();
  const enrollment = { email: 'tester@example.test', password: 'test-long-password' };
  assert.equal((await post('/api/account/recovery-email', enrollment, { Cookie: cookie })).status, 403);
  assert.equal((await post('/api/account/recovery-email', enrollment, { Cookie: cookie, 'X-CSRF-Token': me.csrf })).status, 202);
  assert.equal((await post('/api/auth/recovery/verify', { token: sent[0].token })).status, 200);
  const results = await Promise.all(['tester', 'missing'].map(async username => {
    const response = await post('/api/auth/recovery/request', { username });
    return [response.status, await response.json()];
  }));
  assert.deepEqual(results, [[202, { ok: true }], [202, { ok: true }]]);
  assert.equal(sent.length, 2);
  assert.equal((await post('/api/auth/recovery/reset', { token: sent[1].token, password: 'new-test-password' })).status, 200);

  const registration = { username: 'newplayer', password: 'test-long-password', registrationCode: 'test', consent: true };
  assert.equal((await post('/api/auth/register', { ...registration, email: 'incorrect' })).status, 400);
  assert.equal(sent.length, 2);
  const signup = await post('/api/auth/register', { ...registration, email: 'newplayer@example.test' });
  assert.equal(signup.status, 201);
  assert.equal((await signup.json()).welcomeEmailSent, true);
  assert.equal(sent[2].welcome, true);
  assert.equal(sent[2].purpose, 'verify');
  assert.equal(service.repository.get("SELECT recovery_email FROM web_accounts WHERE username_key='newplayer'").recovery_email, null);
  assert.equal((await post('/api/auth/recovery/verify', { token: sent[2].token })).status, 200);
  assert.equal(service.repository.get("SELECT recovery_email FROM web_accounts WHERE username_key='newplayer'").recovery_email, 'newplayer@example.test');

  const noEmail = await post('/api/auth/register', { ...registration, username: 'withoutemail', email: '' });
  assert.equal(noEmail.status, 201);
  assert.equal(sent.length, 3);
  recovery.send = async () => { throw new Error('Synthetic failure'); };
  const failedEmail = await post('/api/auth/register', { ...registration, username: 'mailfailure', email: 'fail@example.test' });
  assert.equal(failedEmail.status, 201);
  assert.equal((await failedEmail.json()).welcomeEmailSent, false);
  assert.ok(failedEmail.headers.get('set-cookie'));
});

test('recovery messages use Resend and keep tokens out of the URL query', async t => {
  const { recoveryMail } = await import('../src/web/recovery-mail.mjs');
  const request = t.mock.method(globalThis, 'fetch', async () => ({ ok: true }));
  const send = recoveryMail('https://game.example.test', 'info@example.test', 're_synthetic');
  await send({ email: 'player@example.test', purpose: 'reset', token: 'synthetic-token' });
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url, 'https://api.resend.com/emails');
  assert.equal(options.headers.Authorization, 'Bearer re_synthetic');
  const message = JSON.parse(options.body);
  assert.equal(message.from, 'info@example.test');
  assert.deepEqual(message.to, ['player@example.test']);
  assert.match(message.text, /https:\/\/game\.example\.test\/#reset=synthetic-token/);
  await send({ email: 'player@example.test', purpose: 'verify', welcome: true, token: 'welcome-token' });
  const welcome = JSON.parse(request.mock.calls[1].arguments[1].body);
  assert.match(welcome.text, /Спасибо за регистрацию в проекте GuessGame!/);
  assert.match(welcome.text, /ответьте на это письмо/);
  assert.match(welcome.text, /#verify=welcome-token/);
  request.mock.mockImplementation(async () => ({ ok: false, status: 403 }));
  await assert.rejects(send({ email: 'player@example.test', purpose: 'verify', token: 'synthetic-token' }), /EMAIL_DELIVERY_FAILED/);
});
