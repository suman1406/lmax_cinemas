export const MESSAGING_PORT = 'MESSAGING_PORT';

export type MessageChannel = 'SMS' | 'EMAIL';

export interface OutboundMessage {
  channel: MessageChannel;
  to: string;
  template: string;
  data: Record<string, string>;
}

/**
 * Outbound messaging boundary (OTP codes, staff invites).
 *
 * Real providers are deliberately not wired yet: PRD §18.3.6 lists messaging
 * channels, consent, provider and sender/template arrangements as a decision
 * required before build, and §9 requires templates and sender registrations to
 * be approved. Choosing a provider now would mean inventing that answer.
 *
 * The port exists so the auth flows can be built and tested against it; the
 * adapter is swapped when the decision lands (Phase 11).
 */
export interface MessagingPort {
  send(message: OutboundMessage): Promise<void>;
}
