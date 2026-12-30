import { z } from 'zod';
import { isP256PublicKeyPem } from './public-key';

// The two keys of connection.config_json that belong to this webhook (V3 §4.4). Other keys may sit beside them.

const PEM_MAX_CHARS = 2000;

const publicKeyPem = z
  .string()
  // Aborting on length keeps the key parser off unbounded input.
  .max(PEM_MAX_CHARS, { abort: true })
  .refine(isP256PublicKeyPem, { message: 'not_a_p256_public_key' });
const allowedCategories = z.array(z.string().min(1).max(255)).max(100);

/** What a delivery needs: without both keys nothing can be verified or filtered. */
export const SendgridWebhookConfigSchema = z.looseObject({
  sendgrid_public_key_pem: publicKeyPem,
  allowed_categories: allowedCategories,
});

/** What may be saved: the connection exists before the provider has shown its key. */
export const SendgridWebhookSettingsSchema = z.looseObject({
  sendgrid_public_key_pem: publicKeyPem.optional(),
  allowed_categories: allowedCategories.optional(),
});
