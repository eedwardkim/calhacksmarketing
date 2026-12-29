import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { SENDGRID_SIGNATURE_HEADER, SENDGRID_TIMESTAMP_HEADER } from '@waggle/connectors-sendgrid';

// The provider's side of POST /api/webhooks/sendgrid/[connectionId] (V3 §4.4).

/** One element of a delivery, with the personal fields that the real provider sends and Waggle must drop. */
export interface SimulatedMailEvent {
  event: string;
  /** Unix seconds. */
  timestamp: number;
  email: string;
  sg_event_id: string;
  sg_message_id: string;
  category?: string | string[];
  ip?: string;
  useragent?: string;
  url?: string;
  reason?: string;
}

export interface SignedMailDelivery {
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

export interface SendgridSimulator {
  /** For connection.config_json.sendgrid_public_key_pem. */
  publicKeyPem: string;
  /**
   * One message to `recipients` people. Everyone gets `delivered`, `open` and `click`, except the last one,
   * whose copy bounces.
   */
  mailing(options: { recipients: number; categories: string[] }): SimulatedMailEvent[];
  /** Signs any body, so a test can also send one that should be refused. */
  deliver(body: unknown): SignedMailDelivery;
}

export function createSendgridSimulator({ now = () => new Date() }: { now?: () => Date } = {}): SendgridSimulator {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const unixSeconds = () => Math.floor(now().getTime() / 1000);

  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),

    mailing({ recipients, categories }) {
      const messageId = randomBytes(12).toString('base64url');
      return Array.from({ length: recipients }, (_, index) => {
        const common = {
          timestamp: unixSeconds(),
          email: `person-${index + 1}@example.invalid`,
          // The provider appends a suffix per recipient to the id that all copies share.
          sg_message_id: `${messageId}.filter${String(index + 1).padStart(4, '0')}.${index}.0`,
          category: categories,
        };
        const event = (name: string, details: Partial<SimulatedMailEvent> = {}): SimulatedMailEvent => ({
          ...common, ...details, event: name, sg_event_id: randomBytes(16).toString('base64url'),
        });
        if (index === recipients - 1) return [event('bounce', { reason: `550 mailbox ${common.email} is unavailable` })];
        const reader = { ip: '192.0.2.10', useragent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' };
        return [
          event('delivered'),
          event('open', reader),
          event('click', { ...reader, url: `https://origin.example.invalid/?recipient=${encodeURIComponent(common.email)}` }),
        ];
      }).flat();
    },

    deliver(content) {
      const body = Uint8Array.from(Buffer.from(JSON.stringify(content)));
      const timestamp = String(unixSeconds());
      const signature = sign('sha256', Buffer.concat([Buffer.from(timestamp), body]), { key: privateKey, dsaEncoding: 'der' });
      return {
        headers: {
          'Content-Type': 'application/json',
          [SENDGRID_SIGNATURE_HEADER]: signature.toString('base64'),
          [SENDGRID_TIMESTAMP_HEADER]: timestamp,
        },
        body,
      };
    },
  };
}
