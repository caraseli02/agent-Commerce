import type { H3Event } from 'h3';
import { z } from 'zod';
import {
  inventory,
  INVENTORY_IDEMPOTENCY_KEY_PATTERN,
  INVENTORY_MOVEMENT_REASON_MAX,
  INVENTORY_MOVEMENT_REASON_MIN,
  InventoryAdjustmentValidationError,
  isCanonicalInventoryProductId,
  MAX_INVENTORY_QUANTITY,
} from '~~/server/domain/inventory';
import { requireOperator } from '~~/server/utils/requireOperator';
import { parseZodBody } from '~~/server/utils/zodBody';

const adjustmentBodySchema = z.object({
  productId: z
    .string({ error: 'Product ID is required.' })
    .min(1, 'Select a product.')
    .max(64, 'Product ID is too long.')
    .refine((id) => isCanonicalInventoryProductId(id), {
      message: 'Select a valid canonical catalog product ID.',
    }),
  delta: z
    .number({ error: 'Quantity change must be a whole number.' })
    .int('Quantity change must be a whole number.')
    .refine((value) => Number.isSafeInteger(value) && value !== 0 && Math.abs(value) <= MAX_INVENTORY_QUANTITY, {
      message: `Quantity change must be a nonzero integer within ±${MAX_INVENTORY_QUANTITY}.`,
    }),
  reason: z
    .string({ error: 'Reason is required.' })
    .trim()
    .min(INVENTORY_MOVEMENT_REASON_MIN, `Reason must be at least ${INVENTORY_MOVEMENT_REASON_MIN} characters.`)
    .max(INVENTORY_MOVEMENT_REASON_MAX, `Reason must be at most ${INVENTORY_MOVEMENT_REASON_MAX} characters.`)
    .refine((value) => /[\p{L}\p{N}]/u.test(value), {
      message: 'Reason must include a meaningful description.',
    }),
  idempotencyKey: z
    .string({ error: 'Idempotency key is required.' })
    .regex(INVENTORY_IDEMPOTENCY_KEY_PATTERN, { message: 'Invalid idempotency key format.' }),
});

const assertSameOriginOperatorMutation = (event: H3Event) => {
  const headers = getHeaders(event);
  if (headers['sec-fetch-site']?.toLowerCase() === 'cross-site') {
    throw createError({ statusCode: 403, statusMessage: 'Cross-site requests are not allowed.' });
  }

  const originHeader = headers.origin;
  const hostHeader = headers['x-forwarded-host'] || headers.host;
  if (!originHeader || !hostHeader) return;

  const expectedHost = String(hostHeader).split(',')[0]?.trim().toLowerCase();
  if (!expectedHost) return;

  try {
    const originHost = new URL(originHeader).host.toLowerCase();
    if (originHost !== expectedHost) {
      throw createError({ statusCode: 403, statusMessage: 'Cross-site origin is not allowed.' });
    }
  } catch (error) {
    if (typeof (error as { statusCode?: unknown })?.statusCode === 'number') throw error;
    throw createError({ statusCode: 403, statusMessage: 'Cross-site origin is not allowed.' });
  }
};

// Audited operator receipt/correction endpoint (#845). Authorizes the durable operator principal
// via explicit Bearer JWT + operator_grants and rejects cross-site browser metadata before effects.
export default defineEventHandler(async (event) => {
  const operator = await requireOperator(event, 'inventory:write');
  assertSameOriginOperatorMutation(event);

  const body = parseZodBody(adjustmentBodySchema, await readBody(event));

  try {
    const result = await inventory.adjustStock({
      productId: body.productId,
      delta: body.delta,
      reason: body.reason,
      idempotencyKey: body.idempotencyKey,
      actorId: operator.accountId,
    });

    if (result.kind === 'conflict') {
      throw createError({
        statusCode: 409,
        statusMessage: 'This idempotency key was already used for a different stock adjustment.',
        data: { code: 'idempotency_conflict' },
      });
    }

    if (result.kind === 'rejected') {
      const statusMessage =
        result.code === 'below_held'
          ? `Cannot reduce stock by ${Math.abs(result.requestedDelta)}: ${result.effectiveHeld} unit(s) are held by active checkouts (on hand: ${result.onHand}).`
          : result.code === 'below_zero'
            ? `Cannot reduce stock by ${Math.abs(result.requestedDelta)}: only ${result.onHand} unit(s) are on hand.`
            : 'Stock quantity cannot exceed the maximum supported balance.';

      throw createError({
        statusCode: 409,
        statusMessage,
        data: {
          code: result.code,
          onHand: result.onHand,
          effectiveHeld: result.effectiveHeld,
          requestedDelta: result.requestedDelta,
        },
      });
    }

    setResponseStatus(event, result.kind === 'applied' ? 201 : 200);
    return {
      status: 'success',
      data: {
        outcome: result.kind,
        movement: result.movement,
        stock: result.stock,
      },
    };
  } catch (error) {
    if (typeof (error as { statusCode?: unknown })?.statusCode === 'number') throw error;
    if (error instanceof InventoryAdjustmentValidationError) {
      throw createError({ statusCode: 400, statusMessage: error.message });
    }
    throw createError({
      statusCode: 503,
      statusMessage: 'Stock adjustment could not be recorded right now. Retry safely with the same request key.',
    });
  }
});
