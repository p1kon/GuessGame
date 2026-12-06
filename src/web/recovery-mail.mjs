import { validEmail } from './recovery.mjs';

export function recoveryMail(origin, from, apiKey) {
  if (!validEmail(from)) throw new Error('INVALID_WEB_RECOVERY_FROM');
  if (!/^re_[A-Za-z0-9_-]+$/.test(apiKey || '')) throw new Error('INVALID_RESEND_API_KEY');

  return async ({ email, purpose, token, welcome = false }) => {
    const link = new URL('/', origin);
    link.hash = new URLSearchParams({ [purpose]: token }).toString();
    const subject = welcome ? 'Добро пожаловать в GuessGame!'
      : purpose === 'verify' ? 'GuessGame — подтвердите почту' : 'GuessGame — сброс пароля';
    const intro = welcome
      ? 'Спасибо за регистрацию в проекте GuessGame! Если у вас возникнут вопросы или пожелания, ответьте на это письмо.\n\nПодтвердите адрес, чтобы использовать его для восстановления пароля:'
      : subject;
    const text = [
      intro,
      link.href,
      'Ссылка действует 30 минут. Если вы не запрашивали это письмо, проигнорируйте его.'
    ].join('\n\n');

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [email], subject, text }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('EMAIL_DELIVERY_FAILED');
  };
}
