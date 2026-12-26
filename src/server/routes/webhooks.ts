import crypto from 'node:crypto';
import { Router } from 'express';
import express from 'express';
import { getProviderKeys } from '../config/env.ts';
import { store } from '../db/store.ts';
import {
  isFreshWebhookTimestamp,
  sanitizeHeaderValue,
  verifyRagnerWebhookSignature,
} from '../security/ssrfAndAuth.ts';
import { sealDeliveryCodes } from '../services/codeVault.ts';

export const webhooksRouter = Router();

webhooksRouter.post('/ragner', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
  const keys = getProviderKeys();
  const webhookSecret = keys.ragnerWebhookSecret;
  if (!webhookSecret) {
    res.status(503).json({ error: 'WEBHOOK_UNAVAILABLE', message: 'Webhook secret not configured.' });
    return;
  }

  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (rawBody.length === 0) {
    res.status(400).json({ error: 'EMPTY_BODY', message: 'Webhook body is empty.' });
    return;
  }

  const signature = req.get('X-GAMEX-Signature') || '';
  if (!verifyRagnerWebhookSignature(rawBody, signature, webhookSecret)) {
    res.status(401).json({ error: 'INVALID_SIGNATURE', message: 'Webhook signature invalid.' });
    return;
  }

  const rawTimestamp = req.get('X-GAMEX-Timestamp');
  if (!isFreshWebhookTimestamp(rawTimestamp, 300)) {
    res.status(401).json({ error: 'STALE_WEBHOOK', message: 'Webhook timestamp outside allowed window.' });
    return;
  }

  const eventId = sanitizeHeaderValue(req.get('X-GAMEX-Event-Id') || '', 128);
  if (!eventId || eventId.length < 4 || !/^[A-Za-z0-9_.:-]+$/.test(eventId)) {
    res.status(400).json({ error: 'INVALID_EVENT_ID', message: 'Missing or invalid X-GAMEX-Event-Id.' });
    return;
  }

  let payload: any;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('NOT_OBJECT');
    }
  } catch {
    res.status(400).json({ error: 'MALFORMED_JSON', message: 'Malformed JSON payload.' });
    return;
  }

  const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  const providerOrderId = payload?.order_id ? sanitizeHeaderValue(payload.order_id, 128) : '';
  const rawStatus = sanitizeHeaderValue(payload?.status || payload?.order_status || '', 48).toUpperCase();
  const deliveryEnc =
    Array.isArray(payload?.delivery) && payload.delivery.length > 0
      ? sealDeliveryCodes(payload.delivery)
      : Array.isArray(payload?.codes) && payload.codes.length > 0
        ? sealDeliveryCodes(payload.codes)
        : null;

  await store.processRagnerWebhookEvent({
    eventId,
    providerOrderId,
    rawStatus,
    deliveryEnc,
    payloadHash,
    eventTimestamp: rawTimestamp ? sanitizeHeaderValue(rawTimestamp, 64) : null,
    now: new Date().toISOString(),
  });

  res.sendStatus(204);
});
