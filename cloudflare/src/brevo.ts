// Email through Brevo's transactional API. Its free plan sends 300 emails a day
// to any address, which Cloudflare's own free email sending does not.
// Without BREVO_API_KEY and MAIL_FROM set, email is simply off.

export interface MailEnv {
  BREVO_API_KEY?: string;
  MAIL_FROM?: string;
  MAIL_FROM_NAME?: string;
}

const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,190}\.[a-zA-Z]{2,24}$/;

export const validEmail = (value: string) => EMAIL_RE.test(value);

export const mailOn = (env: MailEnv) => Boolean(env.BREVO_API_KEY && env.MAIL_FROM);

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

export async function sendMail(
  env: MailEnv,
  to: string,
  subject: string,
  text: string,
  html: string,
): Promise<void> {
  if (!mailOn(env)) throw new Error("email is not set up");
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY!, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { email: env.MAIL_FROM, name: env.MAIL_FROM_NAME || undefined },
      to: [{ email: to }],
      subject: subject.slice(0, 120),
      textContent: text,
      htmlContent: html,
    }),
  });
  if (!res.ok) throw new Error(`Brevo answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}
