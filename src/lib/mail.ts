export type MailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
};

export interface Mailer {
  readonly name: string;
  send(message: MailMessage): Promise<void>;
}

export function getMailer(env: NodeJS.ProcessEnv = process.env): Mailer {
  if (env.RESEND_API_KEY && env.ALERT_EMAIL_FROM) return new ResendMailer(env.RESEND_API_KEY, env.ALERT_EMAIL_FROM);
  return {
    name: "queue",
    async send() {
      return;
    },
  };
}

export function mailConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.RESEND_API_KEY && env.ALERT_EMAIL_FROM);
}

class ResendMailer implements Mailer {
  readonly name = "resend";
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(message: MailMessage): Promise<void> {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: message.attachments?.map((file) => ({
          filename: file.filename,
          content: file.content.toString("base64"),
          content_type: file.contentType,
        })),
      }),
    });
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`Email provider returned ${response.status}: ${detail.slice(0, 240)}`);
    }
  }
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
