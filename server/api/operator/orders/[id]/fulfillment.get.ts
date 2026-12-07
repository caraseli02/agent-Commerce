import { fulfillment, FulfillmentInputError } from '~~/server/domain/fulfillment';
import { requireOperator } from '~~/server/utils/requireOperator';

export default defineEventHandler(async (event) => {
  const operator = await requireOperator(event, 'orders:fulfil');
  const orderId = String(getRouterParam(event, 'id') || '').trim();
  if (!orderId || orderId.length > 120) {
    throw createError({ statusCode: 400, statusMessage: 'Valid order ID is required.' });
  }

  let result;
  try {
    result = await fulfillment.getOperatorView({ orderId, actorId: operator.accountId });
  } catch (error) {
    if (error instanceof FulfillmentInputError) {
      throw createError({ statusCode: 400, statusMessage: error.message });
    }
    throw error;
  }

  if (result.kind === 'not-found') {
    throw createError({ statusCode: 404, statusMessage: 'Order not found' });
  }

  return {
    status: 'success',
    data: result.view,
  };
});
