import { Router } from 'express';
import express from 'express';
import { env } from '../config/env.ts';
import { store } from '../db/store.ts';
import { encrypt, verifyHmacSignature } from '../utils/crypto.ts';

export const webhooksRouter = Router();

webhooksRouter.post('/ragner', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!env.ragnerWebhookSecret) {
    res.status(503).send('Webhook secret not configured');
    return;
  }

  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  const signature = req.get('X-GAMEX-Signature') || '';
  if (!verifyHmacSignature(rawBody, signature, env.ragnerWebhookSecret)) {
    res.status(401).send('Invalid signature');
    return;
  }

  const eventId = (req.get('X-GAMEX-Event-Id') || '').trim();
  if (!eventId) {
    res.status(400).send('Missing X-GAMEX-Event-Id');
    return;
  }
  if (await store.hasWebhookEvent(eventId)) {
    res.sendStatus(204);
    return;
  }

  let payload: any;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    res.status(400).send('Malformed JSON');
    return;
  }

  const providerOrderId = payload?.order_id ? String(payload.order_id) : '';
  const rawStatus = String(payload?.status || payload?.order_status || '').toUpperCase();
  const deliveryEnc =
    Array.isArray(payload?.delivery) && payload.delivery.length > 0
      ? encrypt(JSON.stringify(payload.delivery))
      : null;

  await store.processRagnerWebhookEvent({
    eventId,
    providerOrderId,
    rawStatus,
    deliveryEnc,
    now: new Date().toISOString(),
  });

  res.sendStatus(204);
});
