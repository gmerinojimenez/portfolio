/**
 * Sends the weekly report to an internal Telegram chat (S12). `summary`
 * sends only the short HTML message; `full` also attaches the full Markdown
 * report as a file, replying to that message.
 */

export const TELEGRAM_MODES = ['full', 'summary'] as const;
export type TelegramMode = (typeof TELEGRAM_MODES)[number];

export interface ReportAttachment {
  fileName: string;
  markdown: string;
}

/**
 * The two parts are sent separately, so collect.ts can record the summary
 * as sent and retry only the attachment if that fails.
 */
export interface Notifier {
  /** True in `full` mode: the full report goes as an attachment too. */
  readonly sendsAttachment: boolean;
  sendSummary(html: string): Promise<{ messageId?: number }>;
  sendAttachment(attachment: ReportAttachment, replyTo?: number): Promise<void>;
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

  get sendsAttachment(): boolean {
    return this.options.mode === 'full';
  }

  async sendSummary(html: string): Promise<{ messageId?: number }> {
    const sent = (await this.call('sendMessage', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: this.options.chatId,
        text: html,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      }),
    })) as { message_id?: unknown };
    return typeof sent.message_id === 'number'
      ? { messageId: sent.message_id }
      : {};
  }

  async sendAttachment(
    attachment: ReportAttachment,
    replyTo?: number,
  ): Promise<void> {
    const form = new FormData();
    form.set('chat_id', this.options.chatId);
    if (replyTo !== undefined) {
      form.set(
        'reply_parameters',
        // The summary may be gone by a retry: send the file anyway.
        JSON.stringify({
          message_id: replyTo,
          allow_sending_without_reply: true,
        }),
      );
    }
    form.set(
      'document',
      new Blob([attachment.markdown], { type: 'text/markdown' }),
      attachment.fileName,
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
