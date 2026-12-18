/**
 * Lazily constructed Stripe client.
 *
 * The secret key never leaves the API process. When Stripe is not configured
 * the rest of the application still runs; payment endpoints answer with an
 * actionable `503` instead.
 */

import Stripe from 'stripe';

import { env } from '../../config/index.js';
import { ApiError } from '../../utils/index.js';

let client: Stripe | undefined;

export function isStripeConfigured(): boolean {
  return env.stripeEnabled;
}

export function isStripeWebhookConfigured(): boolean {
  return env.stripeWebhookEnabled;
}

export function getStripeClient(): Stripe {
  const secretKey = env.STRIPE_SECRET_KEY;

  if (!secretKey) {
    throw new ApiError(
      'Online payments are not configured yet. Add STRIPE_SECRET_KEY to the API environment.',
      { statusCode: 503 },
    );
  }

  if (!client) {
    const config: Stripe.StripeConfig = {
      appInfo: { name: 'CareSync API', version: '0.1.0' },
      maxNetworkRetries: 1,
    };

    if (env.STRIPE_API_BASE_URL) {
      const base = new URL(env.STRIPE_API_BASE_URL);
      config.protocol = base.protocol === 'http:' ? 'http' : 'https';
      config.host = base.hostname;
      if (base.port) config.port = Number(base.port);
    }

    client = new Stripe(secretKey, config);
  }

  return client;
}
