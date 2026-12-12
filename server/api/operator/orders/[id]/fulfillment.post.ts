import { z } from 'zod';
import { fulfillment, FulfillmentInputError, fulfillmentStates, type FulfillmentMutationOutcome } from '~~/server/domain/fulfillment';
import { requireOperator } from '~~/server/utils/requireOperator';
import { parseZodBody } from '~~/server/utils/zodBody';

const trackingSchema = z
  .object({
    trackingProvider: z.string().trim().max(80).nullable().optional(),
    trackingNumber: z.string().trim().max(120).nullable().optional(),
    shipmentReference: z.string().trim().max(120).nullable().optional(),
  })
  .strict();

const transitionCommandSchema = z
  .object({
    action: z.literal('transition').optional(),
    to: z.enum(fulfillmentStates),
    expectedVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    idempotencyKey: z.string().trim().min(1, 'Idempotency key is required').max(128),
    tracking: trackingSchema.optional(),
  })
  .strict();

const resolveAttentionCommandSchema = z
  .object({
    action: z.literal('resolve_attention'),
    expectedVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    idempotencyKey: z.string().trim().min(1, 'Idempotency key is required').max(128),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const toHttpOutcome = (outcome: FulfillmentMutationOutcome) => {
  switch (outcome.kind) {
    case 'transitioned':
    case 'replayed':
    case 'resolved':
      return {
        status: 'success',
        data: outcome.data,
      };
    case 'not-found':
      throw createError({ statusCode: 404, statusMessage: 'Order not found' });
    case 'ineligible':
      throw createError({
        statusCode: 409,
        statusMessage: outcome.message,
        data: { code: 'order_not_fulfillable', reason: outcome.reason },
      });
    case 'version-conflict':
      throw createError({
        statusCode: 409,
        statusMessage: outcome.message,
        data: { code: 'version_conflict', currentVersion: outcome.currentVersion, currentState: outcome.currentState },
      });
    case 'idempotency-conflict':
      throw createError({
        statusCode: 409,
        statusMessage: outcome.message,
        data: { code: 'idempotency_conflict' },
      });
    case 'invalid-transition':
      throw createError({
        statusCode: 409,
        statusMessage: outcome.message,
        data: { code: 'invalid_transition', fromState: outcome.fromState, toState: outcome.toState },
      });
    case 'no-attention-needed':
      throw createError({
        statusCode: 409,
        statusMessage: outcome.message,
        data: { code: 'no_attention_needed' },
      });
    case 'tracking-required':
      throw createError({
        statusCode: 422,
        statusMessage: outcome.message,
        data: { code: 'tracking_number_required' },
      });
  }
};

export default defineEventHandler(async (event) => {
  const operator = await requireOperator(event, 'orders:fulfil');
  const orderId = String(getRouterParam(event, 'id') || '').trim();
  if (!orderId || orderId.length > 120) {
    throw createError({ statusCode: 400, statusMessage: 'Valid order ID is required.' });
  }

  const rawBody = await readBody(event);
  const isResolveAttention = Boolean(
    rawBody && typeof rawBody === 'object' && (rawBody as { action?: unknown }).action === 'resolve_attention',
  );

  let outcome: FulfillmentMutationOutcome;
  try {
    if (isResolveAttention) {
      const command = parseZodBody(resolveAttentionCommandSchema, rawBody);
      outcome = await fulfillment.resolveAttention({
        orderId,
        expectedVersion: command.expectedVersion,
        idempotencyKey: command.idempotencyKey,
        actorId: operator.accountId,
        note: command.note,
      });
    } else {
      const command = parseZodBody(transitionCommandSchema, rawBody);
      outcome = await fulfillment.transition({
        orderId,
        to: command.to,
        expectedVersion: command.expectedVersion,
        idempotencyKey: command.idempotencyKey,
        actorId: operator.accountId,
        tracking: command.tracking,
      });
    }
  } catch (error) {
    if (error instanceof FulfillmentInputError) {
      throw createError({ statusCode: 400, statusMessage: error.message });
    }
    throw error;
  }

  return toHttpOutcome(outcome);
});
