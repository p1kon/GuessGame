import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GameService } from '../src/service/game-service.mjs';
import { WebRecovery } from '../src/web/recovery.mjs';
import { recoveryMail } from '../src/web/recovery-mail.mjs';
import { WebAccounts } from '../src/web/accounts.mjs';
import { createWebServer } from '../src/web/server.mjs';
const origin = process.env.PUBLIC_WEB_ORIGIN;
if (!origin?.startsWith('https://') || new URL(origin).origin !== origin) throw new Error('HTTPS_WEB_ORIGIN_REQUIRED');
const recoveryFrom = process.env.WEB_RECOVERY_FROM;
const sendRecoveryMail = recoveryFrom ? recoveryMail(origin, recoveryFrom,
  process.env.CREDENTIALS_DIRECTORY &&
    readFileSync(join(process.env.CREDENTIALS_DIRECTORY, 'resend-api-key'), 'utf8').trim()) : null;
const game = new GameService(process.env.TELEGRAM_DB_PATH || 'private/telegram.sqlite');
const accounts = new WebAccounts(game, { registrationCode: process.env.WEB_REGISTRATION_CODE, consentText: process.env.WEB_CONSENT_TEXT });
const recovery = sendRecoveryMail ? new WebRecovery(accounts, sendRecoveryMail) : null;
const server = createWebServer({ recovery, service: game, accounts, origin, trustProxy: true, botUsername: process.env.WEB_BOT_USERNAME || '' });
server.requestTimeout = 15000; server.headersTimeout = 10000;
server.listen(Number(process.env.WEB_PORT || 3000), '127.0.0.1', () => console.log('GuessGame web listening on loopback'));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => { game.close(); process.exit(0); }));
