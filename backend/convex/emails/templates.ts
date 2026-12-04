/**
 * Email templates. Each template is a function of typed data -> subject/html/text.
 *
 * RULES
 * - Interpolate data into HTML ONLY through `esc()`. Names, titles, anything a
 *   user could have typed, are attacker-controlled.
 * - Always provide a plain-text version (deliverability and accessibility).
 * - Keep it simple: inline styles, a single column, no remote images or tracking pixels.
 */
import { env } from "../_generated/server";

export type Stream = "transactional" | "product";

export function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function appName() {
  return env.APP_NAME ?? "Starter";
}

function layout(title: string, bodyHtml: string, footerHtml: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;padding:24px;background:#f6f6f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111;">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:32px;">
    ${bodyHtml}
  </div>
  <p style="max-width:520px;margin:16px auto 0;font-size:12px;color:#777;text-align:center;">${footerHtml}</p>
</body></html>`;
}

type Rendered = { subject: string; html: string; text: string };

export const templates = {
  /** Transactional: sent once when an account is created. */
  welcome: {
    stream: "transactional" as const,
    render: (data: { name?: string }): Rendered => {
      const app = appName();
      const greeting = data.name ? `Hi ${data.name},` : "Hi,";
      return {
        subject: `Welcome to ${app}`,
        html: layout(
          `Welcome to ${app}`,
          `<h1 style="font-size:20px;margin:0 0 16px;">Welcome to ${esc(app)}</h1>
           <p style="line-height:1.5;margin:0 0 12px;">${esc(greeting)}</p>
           <p style="line-height:1.5;margin:0;">Your account is ready. Reply to this email if you need anything.</p>`,
          `You received this because you created a ${esc(app)} account.`,
        ),
        text: `${greeting}\n\nWelcome to ${app}. Your account is ready.\n\nYou received this because you created a ${app} account.`,
      };
    },
  },

  /** Product stream: newsletters, changelogs, announcements. Always unsubscribable. */
  productUpdate: {
    stream: "product" as const,
    render: (data: { title: string; paragraphs: string[] }): Rendered => {
      const app = appName();
      return {
        subject: `${app}: ${data.title}`,
        html: layout(
          data.title,
          `<h1 style="font-size:20px;margin:0 0 16px;">${esc(data.title)}</h1>
           ${data.paragraphs.map((p) => `<p style="line-height:1.5;margin:0 0 12px;">${esc(p)}</p>`).join("")}`,
          `You get product updates from ${esc(app)}. <a href="{{unsubscribe_url}}" style="color:#777;">Unsubscribe</a>`,
        ),
        text: `${data.title}\n\n${data.paragraphs.join("\n\n")}\n\nUnsubscribe: {{unsubscribe_url}}`,
      };
    },
  },
} as const;

export type TemplateName = keyof typeof templates;
export type TemplateData<T extends TemplateName> = Parameters<(typeof templates)[T]["render"]>[0];
