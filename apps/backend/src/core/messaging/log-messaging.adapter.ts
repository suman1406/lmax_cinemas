import { Injectable, Logger } from '@nestjs/common';
import { MessagingPort, OutboundMessage } from './messaging.port';

/**
 * Development and test adapter: logs the message and retains recent ones in
 * memory so tests can assert on what would have been delivered.
 *
 * Retained messages are what let integration tests read an OTP code without
 * the API ever returning it in a response. Returning codes over the API in
 * "dev mode" is a common shortcut and a bad one — it is one misconfigured
 * environment variable away from handing out login codes in production.
 */
@Injectable()
export class LogMessagingAdapter implements MessagingPort {
  private readonly logger = new Logger('Messaging');
  private readonly retained: OutboundMessage[] = [];
  private static readonly MAX_RETAINED = 100;

  async send(message: OutboundMessage): Promise<void> {
    this.retained.push(message);
    if (this.retained.length > LogMessagingAdapter.MAX_RETAINED) this.retained.shift();
    this.logger.log(
      `[${message.channel}] to=${this.mask(message.to)} template=${message.template}`,
    );
  }

  /** Test helper: most recent message for a recipient. */
  lastMessageTo(to: string): OutboundMessage | undefined {
    return [...this.retained].reverse().find((m) => m.to === to);
  }

  clear(): void {
    this.retained.length = 0;
  }

  /** Operational logs must not carry full contact details (PRD §14 privacy). */
  private mask(value: string): string {
    if (value.length <= 4) return '***';
    return `${value.slice(0, 2)}***${value.slice(-2)}`;
  }
}
