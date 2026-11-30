/**
 * Sends the weekly report to an internal Telegram chat (S12). `summary`
 * sends only the short HTML message; `full` also attaches the full Markdown
 * report as a file, replying to that message.
 */

export const TELEGRAM_MODES = ['full', 'summary'] as const;
export type TelegramMode = (typeof TELEGRAM_MODES)[number];

export interface WeeklyNotification {
  summaryHtml: string;
  /** Only sent in `full` mode. */
  attachment: { fileName: string; markdown: string };
}

export interface Notifier {
  send(notification: WeeklyNotification): Promise<void>;
}

export interface TelegramOptions {
  botToken: string;
  chatId: string;
  mode: TelegramMode;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const API = 'https://api.telegram.org';

export class TelegramNotifier implements Notifier {
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: TelegramOptions) {
    this.fetch = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  /** Throws unless every part for the mode was sent. */
  async send(notification: WeeklyNotification): Promise<void> {
    const sent = (await this.call('sendMessage', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: this.options.chatId,
        text: notification.summaryHtml,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      }),
    })) as { message_id?: number };

    if (this.options.mode !== 'full') return;

    const form = new FormData();
    form.set('chat_id', this.options.chatId);
    if (typeof sent.message_id === 'number') {
      form.set(
        'reply_parameters',
        JSON.stringify({ message_id: sent.message_id }),
      );
    }
    form.set(
      'document',
      new Blob([notification.attachment.markdown], {
        type: 'text/markdown',
      }),
      notification.attachment.fileName,
    );
    await this.call('sendDocument', { body: form });
  }

  private async call(
    method: string,
    init: { headers?: Record<string, string>; body: string | FormData },
  ): Promise<unknown> {
    const response = await this.fetch(
      `${API}/bot${this.options.botToken}/${method}`,
      {
        method: 'POST',
        ...init,
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    const payload = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: unknown;
      description?: string;
    };
    if (!response.ok || !payload.ok) {
      // Never include the URL: it holds the bot token.
      throw new Error(
        `Telegram ${method} failed: ${response.status} ${payload.description ?? ''}`.trim(),
      );
    }
    return payload.result ?? {};
  }
}
