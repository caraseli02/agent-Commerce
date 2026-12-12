import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCheckoutDatabase } from '~~/server/infrastructure/checkout-database';
import { runOperatorGrant } from '~~/server/infrastructure/operator-grant.mjs';
import { OrderStatus, PaymentStatusEnum } from '~~/types/order-summary/item';

vi.mock('h3', () => ({
  getCookie: (event: { cookies?: Record<string, string> }, name: string) => event.cookies?.[name],
  setCookie: (event: { cookies?: Record<string, string> }, name: string, value: string) => {
    event.cookies ||= {};
    event.cookies[name] = value;
  },
}));

type Event = {
  body?: unknown;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  params?: Record<string, string>;
  query?: Record<string, string>;
  ip?: string;
  status?: number;
};
type Handler = (event: Event) => Promise<Record<string, unknown>>;
type HttpError = Error & { statusCode: number; statusMessage?: string; data?: Record<string, unknown> };

const installNitroGlobals = () => {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler);
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { MOCK_MODE: 'true' } }));
  vi.stubGlobal('readBody', async (event: Event) => event.body);
  vi.stubGlobal('getHeaders', (event: Event) => event.headers ?? {});
  vi.stubGlobal('getQuery', (event: Event) => event.query ?? {});
  vi.stubGlobal('getRouterParam', (event: Event, key: string) => event.params?.[key]);
  vi.stubGlobal('getRequestIP', (event: Event) => event.ip);
  vi.stubGlobal('setResponseStatus', (event: Event, status: number) => {
    event.status = status;
  });
  vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: Record<string, unknown> }) =>
    Object.assign(new Error(input.statusMessage), input),
  );
};

const load = async (path: string) => (await import(path)).default as Handler;
const getFulfillmentHandler = () => load('../server/api/operator/orders/[id]/fulfillment.get');
const postFulfillmentHandler = () => load('../server/api/operator/orders/[id]/fulfillment.post');
const listOrdersHandler = () => load('../server/api/orders.get');
const getOrderHandler = () => load('../server/api/orders/[id].get');
const widgetHandler = () => load('../server/api/dashboard/orders/admin/[type].get');

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const quiet = { log: () => {} };

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as HttpError;
  }
  throw new Error('Expected promise to reject');
};

const signUpAccount = async (firstName = 'Ops', lastName = 'User') => {
  const email = `fulfil+${randomUUID().slice(0, 8)}@example.com`;
  const response = (await (
    await load('../server/api/auth/register.post')
  )({
    body: { firstName, lastName, email, password: 'correct horse battery' },
    ip: `198.51.100.${Math.floor(Math.random() * 240) + 1}-${randomUUID().slice(0, 6)}`,
    cookies: {},
  })) as { token: string; user: { _id: string } };
  return { email, token: response.token, accountId: response.user._id };
};

const grantPermission = (email: string, permission = 'orders:fulfil') =>
  runOperatorGrant(['grant', '--email', email, '--permission', permission, '--apply'], quiet);

const createPaidOrder = async (customerId = 'mock-customer-1') => {
  const [{ getMockCartForUser, addProductsToMockCart }, { getMockUserById }, { placeOrder }] = await Promise.all([
    import('../server/utils/mockCart'),
    import('../server/utils/mockUsers'),
    import('../server/application/checkout/place-order'),
  ]);
  const baseUser = getMockUserById('mock-customer-1')!;
  const user = { ...baseUser, _id: customerId, firebaseId: customerId };
  const cart = await getMockCartForUser(customerId);
  await addProductsToMockCart(cart, [{ id: 'prod-1', stock: 1, isFolder: false }]);
  const result = await placeOrder({
    checkoutRequestId: `req-${randomUUID()}`,
    cartId: String(cart._id),
    cartOwnerId: customerId,
    user,
    order: {
      shippingCost: 19.9,
      type: 0,
      shippingDetails: {
        address: { name1: 'Demo Street 10' },
        billingAddress: { name1: 'Demo Street 10' },
      },
      paymentDetails: { type: 0 },
      notes: [],
    },
  });
  return result.orderId;
};

const readOrderSnapshotColumns = async (orderId: string) => {
  const database = await getCheckoutDatabase();
  const [row] = await database.query<{ payload_json: string; paid_by_payment_id: string | null }>(
    'SELECT payload_json, paid_by_payment_id FROM checkout_orders WHERE id = $1',
    [orderId],
  );
  return row!;
};

const insertSyntheticOrder = async (input: {
  id: string;
  customerId?: string;
  requestId?: string;
  payloadStatus?: OrderStatus;
  payloadPaymentStatus?: PaymentStatusEnum;
  paymentRowStatus?: 'PENDING' | 'PROCESSING' | 'PAID' | 'FAILED' | 'CANCELED' | null;
  linkPayment?: boolean;
  stripePaymentIntentId?: string | null;
  grandTotalMinor?: number;
}) => {
  const database = await getCheckoutDatabase();
  const now = '2026-11-01T10:00:00.000Z';
  const customerId = input.customerId ?? 'cus_00000000000000000000000000000001';
  const paymentId = `pay-${input.id}`;
  const grandTotalMinor = input.grandTotalMinor ?? 1234;
  const payload = {
    order: {
      _id: input.id,
      shortId: `ORD-${input.id.slice(-4).toUpperCase()}`,
      user: {
        _id: customerId,
        contactDetails: { firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com', phone: '+40000' },
      },
      userId: customerId,
      userName: 'Jane Doe',
      userEmail: 'jane@example.com',
      products: [{ id: 'prod-1', stock: 1, backorder_stock: 0, isFolder: false }],
      shippingDetails: {
        firstName: 'Jane',
        lastName: 'Doe',
        phone: '+40000',
        city: 'Bucharest',
        country: 'RO',
        address: {
          _id: 'a1',
          name1: 'Street 1',
          name2: '',
          postcode: '010101',
          country: 'RO',
          city: 'Bucharest',
          region: 'B',
          default: true,
        },
        billingAddress: {
          _id: 'b1',
          name1: 'Street 1',
          name2: '',
          postcode: '010101',
          country: 'RO',
          city: 'Bucharest',
          region: 'B',
          default: true,
        },
        deliveryTypeId: 'del-1',
      },
      paymentDetails: {
        type: 0,
        status: input.payloadPaymentStatus ?? PaymentStatusEnum.Paid,
      },
      total: grandTotalMinor / 100,
      subtotal: grandTotalMinor / 100,
      margin: 0,
      currency: 'Lei',
      status: input.payloadStatus ?? OrderStatus.Pending,
      type: 0,
      money: {
        currency: 'RON',
        subtotal: grandTotalMinor / 100,
        discountAmount: 0,
        shippingCost: 0,
        smallOrderCharge: 0,
        vatRate: 0.19,
        vatAmount: 0,
        total: grandTotalMinor / 100,
      },
      notes: [],
      createdAt: now,
      updatedAt: now,
    },
    children: [],
  };

  await database.execute(
    `INSERT INTO checkout_orders (
       id, customer_id, checkout_request_id, source_cart_id, source_cart_revision,
       fingerprint, payload_json, paid_by_payment_id, created_at, updated_at, grand_total_minor, currency
     ) VALUES ($1, $2, $3, $4, 1, $5, $6, NULL, $7, $7, $8, 'RON')`,
    [
      input.id,
      customerId,
      input.requestId ?? `req-${input.id}`,
      `cart-${input.id}`,
      `fp-${input.id}`,
      JSON.stringify(payload),
      now,
      grandTotalMinor,
    ],
  );

  if (input.paymentRowStatus) {
    await database.execute(
      `INSERT INTO checkout_payments (
         id, order_id, payload_json, created_at, status, amount_minor, currency, updated_at, stripe_payment_intent_id
       ) VALUES ($1, $2, '{}', $3, $4, $5, 'RON', $3, $6)`,
      [paymentId, input.id, now, input.paymentRowStatus, grandTotalMinor, input.stripePaymentIntentId ?? null],
    );
    if (input.linkPayment !== false) {
      await database.execute('UPDATE checkout_orders SET paid_by_payment_id = $1 WHERE id = $2', [paymentId, input.id]);
    }
  }

  return { orderId: input.id, paymentId };
};

describe('durable manual fulfillment lifecycle (#884)', () => {
  beforeAll(installNitroGlobals);

  beforeEach(async () => {
    const database = await getCheckoutDatabase();
    await database.execute(
      'TRUNCATE order_fulfillment_events, order_fulfillment, checkout_stripe_refund_events, checkout_refunds, checkout_stripe_webhook_events, checkout_claim_aliases, checkout_claims, checkout_payments, checkout_orders, checkout_reservations, checkout_inventory, checkout_carts, operator_grants, customer_accounts CASCADE',
    );
    await database.execute("INSERT INTO checkout_inventory (product_id, on_hand, reserved) VALUES ('prod-1', 50, 0)");
  });

  it('enforces operator authorization (rejects anonymous, forged demo tokens, modified JWTs, wrong grants, and revocations)', async () => {
    const orderId = await createPaidOrder();
    const customer = await signUpAccount('Cust', 'One');
    const inventoryOp = await signUpAccount('Inv', 'Op');
    await grantPermission(inventoryOp.email, 'inventory:read');
    const fulfilOp = await signUpAccount('Ful', 'Op');
    await grantPermission(fulfilOp.email, 'orders:fulfil');

    const [header, payload, signature] = customer.token.split('.');
    const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8'));
    const forgedOperatorPayload = Buffer.from(JSON.stringify({ ...claims, role: 'operator' })).toString('base64url');
    const forgedToken = `${header}.${forgedOperatorPayload}.${signature}`;

    const getHandler = await getFulfillmentHandler();
    const postHandler = await postFulfillmentHandler();

    for (const headers of [
      {},
      bearer(`demo-token::mock-admin-1::${Date.now()}`),
      bearer(`demo-token::mock-customer-1::${Date.now()}`),
      bearer(forgedToken),
      bearer(`${customer.token.slice(0, -2)}zz`),
    ]) {
      expect((await rejection(getHandler({ params: { id: orderId }, headers }))).statusCode).toBe(401);
      expect(
        (
          await rejection(
            postHandler({
              params: { id: orderId },
              headers,
              body: { to: 'Packaging', expectedVersion: 1, idempotencyKey: `unauth-${randomUUID()}` },
            }),
          )
        ).statusCode,
      ).toBe(401);
    }

    for (const token of [customer.token, inventoryOp.token]) {
      const forgedHeaders = { ...bearer(token), 'x-role': 'admin', 'x-operator-permission': 'orders:fulfil' };
      expect((await rejection(getHandler({ params: { id: orderId }, headers: forgedHeaders }))).statusCode).toBe(403);
      expect(
        (
          await rejection(
            postHandler({
              params: { id: orderId },
              headers: forgedHeaders,
              body: { to: 'Packaging', expectedVersion: 1, idempotencyKey: `forbid-${randomUUID()}` },
            }),
          )
        ).statusCode,
      ).toBe(403);
    }

    const database = await getCheckoutDatabase();
    expect(await database.query('SELECT * FROM order_fulfillment')).toHaveLength(0);

    await expect(getHandler({ params: { id: orderId }, headers: bearer(fulfilOp.token) })).resolves.toMatchObject({
      status: 'success',
      data: {
        eligible: true,
        fulfillment: { state: 'Processing', version: 1 },
      },
    });

    await runOperatorGrant(['revoke', '--email', fulfilOp.email, '--permission', 'orders:fulfil', '--apply'], quiet);
    expect((await rejection(getHandler({ params: { id: orderId }, headers: bearer(fulfilOp.token) }))).statusCode).toBe(403);
  });

  it('lazily initializes Processing on first operator read or transition and keeps payload_json byte-identical across all states', async () => {
    const op = await signUpAccount('Fulfil', 'Operator');
    await grantPermission(op.email, 'orders:fulfil');
    const orderId = await createPaidOrder();
    const initialRow = await readOrderSnapshotColumns(orderId);
    const database = await getCheckoutDatabase();

    // Before first operator read, no fulfillment row exists and order read falls back to payload status.
    expect(await database.query('SELECT * FROM order_fulfillment WHERE order_id = $1', [orderId])).toHaveLength(0);
    const beforeRead = (await (
      await getOrderHandler()
    )({
      params: { id: orderId },
      headers: bearer(`demo-token::mock-customer-1::${Date.now()}`),
    })) as { data: { order: { status: string; fulfillmentSummary?: unknown } } };
    expect(beforeRead.data.order.status).toBe('Pending');
    expect(beforeRead.data.order.fulfillmentSummary).toBeUndefined();
    expect(await database.query('SELECT * FROM order_fulfillment WHERE order_id = $1', [orderId])).toHaveLength(0);

    // Concurrent first operator reads create exactly one Processing row (v1) and one initialized event.
    const getHandler = await getFulfillmentHandler();
    const [firstGet, secondGet] = await Promise.all([
      getHandler({ params: { id: orderId }, headers: bearer(op.token) }),
      getHandler({ params: { id: orderId }, headers: bearer(op.token) }),
    ]);
    expect(firstGet).toMatchObject({ data: { fulfillment: { state: 'Processing', version: 1 } } });
    expect(secondGet).toMatchObject({ data: { fulfillment: { state: 'Processing', version: 1 } } });
    expect(await database.query('SELECT * FROM order_fulfillment_events WHERE order_id = $1', [orderId])).toHaveLength(1);
    expect((await readOrderSnapshotColumns(orderId)).payload_json).toBe(initialRow.payload_json);

    // Transition Processing -> Packaging -> Dispatched -> Delivered
    const postHandler = await postFulfillmentHandler();
    const pkg = await postHandler({
      params: { id: orderId },
      headers: bearer(op.token),
      body: { to: 'Packaging', expectedVersion: 1, idempotencyKey: 'step-pkg-1' },
    });
    expect(pkg).toMatchObject({
      status: 'success',
      data: {
        replayed: false,
        fulfillment: { state: 'Packaging', version: 2, updatedBy: op.accountId },
        allowedNextStates: ['Dispatched'],
      },
    });
    expect((await readOrderSnapshotColumns(orderId)).payload_json).toBe(initialRow.payload_json);

    const disp = await postHandler({
      params: { id: orderId },
      headers: bearer(op.token),
      body: {
        to: 'Dispatched',
        expectedVersion: 2,
        idempotencyKey: 'step-disp-1',
        tracking: {
          trackingProvider: 'Correos Express',
          trackingNumber: 'ES-TRK-100',
          shipmentReference: 'MAN-REF-100',
        },
      },
    });
    expect(disp).toMatchObject({
      status: 'success',
      data: {
        replayed: false,
        fulfillment: {
          state: 'Dispatched',
          version: 3,
          trackingProvider: 'Correos Express',
          trackingNumber: 'ES-TRK-100',
          shipmentReference: 'MAN-REF-100',
        },
        allowedNextStates: ['Delivered'],
      },
    });
    expect((await readOrderSnapshotColumns(orderId)).payload_json).toBe(initialRow.payload_json);

    const deliv = await postHandler({
      params: { id: orderId },
      headers: bearer(op.token),
      body: { to: 'Delivered', expectedVersion: 3, idempotencyKey: 'step-deliv-1' },
    });
    expect(deliv).toMatchObject({
      status: 'success',
      data: {
        replayed: false,
        fulfillment: {
          state: 'Delivered',
          version: 4,
          trackingProvider: 'Correos Express',
          trackingNumber: 'ES-TRK-100',
          shipmentReference: 'MAN-REF-100',
        },
        allowedNextStates: [],
      },
    });
    expect((await readOrderSnapshotColumns(orderId)).payload_json).toBe(initialRow.payload_json);

    // First transition directly without a prior GET also lazily initializes Processing v1 -> Packaging v2.
    const secondOrderId = await createPaidOrder();
    const directPkg = await postHandler({
      params: { id: secondOrderId },
      headers: bearer(op.token),
      body: { to: 'Packaging', expectedVersion: 1, idempotencyKey: 'direct-pkg-1' },
    });
    expect(directPkg).toMatchObject({
      data: {
        fulfillment: { state: 'Packaging', version: 2 },
        events: [
          expect.objectContaining({ eventType: 'initialized', toState: 'Processing', version: 1 }),
          expect.objectContaining({ eventType: 'transition', fromState: 'Processing', toState: 'Packaging', version: 2 }),
        ],
      },
    });
  });

  it('replays duplicate keys cleanly, rejects changed inputs on reused keys, and survives process restarts', async () => {
    const op = await signUpAccount('Replay', 'Op');
    await grantPermission(op.email, 'orders:fulfil');
    const orderA = await createPaidOrder();
    const orderB = await createPaidOrder();

    const post = await postFulfillmentHandler();
    const firstPayload = {
      to: 'Packaging',
      expectedVersion: 1,
      idempotencyKey: 'dup-key-1',
    };
    const initial = await post({ params: { id: orderA }, headers: bearer(op.token), body: firstPayload });
    expect(initial).toMatchObject({ data: { replayed: false, fulfillment: { state: 'Packaging', version: 2 } } });

    // Advance orderA to Dispatched before replaying dup-key-1.
    await post({
      params: { id: orderA },
      headers: bearer(op.token),
      body: {
        to: 'Dispatched',
        expectedVersion: 2,
        idempotencyKey: 'dup-key-2',
        tracking: { trackingNumber: 'TRK-REPLAY' },
      },
    });

    // Simulate process restart (fresh module graph + new pool, zero in-process state).
    vi.resetModules();
    const restartedPost = await postFulfillmentHandler();
    const restartedGet = await getFulfillmentHandler();

    const replayed = await restartedPost({ params: { id: orderA }, headers: bearer(op.token), body: firstPayload });
    expect(replayed).toMatchObject({
      status: 'success',
      data: {
        replayed: true,
        fulfillment: { state: 'Packaging', version: 2 },
        appliedEvent: { idempotencyKey: 'dup-key-1', toState: 'Packaging', version: 2 },
      },
    });

    // Same key with changed input or different orderId conflicts (409).
    const changedInput = await rejection(
      restartedPost({
        params: { id: orderA },
        headers: bearer(op.token),
        body: { to: 'Dispatched', expectedVersion: 1, idempotencyKey: 'dup-key-1', tracking: { trackingNumber: 'TRK-X' } },
      }),
    );
    expect(changedInput.statusCode).toBe(409);
    expect(changedInput.data?.code).toBe('idempotency_conflict');

    const crossOrder = await rejection(
      restartedPost({
        params: { id: orderB },
        headers: bearer(op.token),
        body: firstPayload,
      }),
    );
    expect(crossOrder.statusCode).toBe(409);
    expect(crossOrder.data?.code).toBe('idempotency_conflict');

    // Live GET still shows current state (Dispatched v3) after restart.
    await expect(restartedGet({ params: { id: orderA }, headers: bearer(op.token) })).resolves.toMatchObject({
      data: {
        fulfillment: { state: 'Dispatched', version: 3, trackingNumber: 'TRK-REPLAY' },
      },
    });

    // Concurrent race on two different orders sharing one idempotency key commits exactly once.
    const orderC = await createPaidOrder();
    const raceResults = await Promise.allSettled([
      restartedPost({
        params: { id: orderB },
        headers: bearer(op.token),
        body: { to: 'Packaging', expectedVersion: 1, idempotencyKey: 'shared-race-key' },
      }),
      restartedPost({
        params: { id: orderC },
        headers: bearer(op.token),
        body: { to: 'Packaging', expectedVersion: 1, idempotencyKey: 'shared-race-key' },
      }),
    ]);
    expect(raceResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(raceResults.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const rejectedRace = raceResults.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejectedRace?.reason).toMatchObject({ statusCode: 409, data: { code: 'idempotency_conflict' } });
  });

  it('rejects stale versions and serializes two operators racing for the same transition', async () => {
    const opA = await signUpAccount('Op', 'Alpha');
    const opB = await signUpAccount('Op', 'Beta');
    await grantPermission(opA.email, 'orders:fulfil');
    await grantPermission(opB.email, 'orders:fulfil');
    const orderId = await createPaidOrder();

    const get = await getFulfillmentHandler();
    const post = await postFulfillmentHandler();
    await get({ params: { id: orderId }, headers: bearer(opA.token) });

    const race = await Promise.allSettled([
      post({
        params: { id: orderId },
        headers: bearer(opA.token),
        body: { to: 'Packaging', expectedVersion: 1, idempotencyKey: 'race-op-a' },
      }),
      post({
        params: { id: orderId },
        headers: bearer(opB.token),
        body: { to: 'Dispatched', expectedVersion: 1, idempotencyKey: 'race-op-b', tracking: { trackingNumber: 'TRK-RACE' } },
      }),
    ]);

    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(race.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const conflict = race.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason as HttpError;
    expect(conflict.statusCode).toBe(409);
    expect(conflict.data?.code).toBe('version_conflict');

    // Stale version retry also fails with 409 version_conflict.
    const stale = await rejection(
      post({
        params: { id: orderId },
        headers: bearer(opA.token),
        body: { to: 'Delivered', expectedVersion: 1, idempotencyKey: 'stale-retry-1' },
      }),
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.data?.code).toBe('version_conflict');
  });

  it('rejects out-of-order transitions, missing tracking numbers, and failed DB writes without partial state', async () => {
    const op = await signUpAccount('Val', 'Op');
    await grantPermission(op.email, 'orders:fulfil');
    const orderId = await createPaidOrder();
    const post = await postFulfillmentHandler();
    const database = await getCheckoutDatabase();

    // Out-of-order Processing -> Delivered before initialization creates zero rows.
    const jumpToDelivered = await rejection(
      post({
        params: { id: orderId },
        headers: bearer(op.token),
        body: { to: 'Delivered', expectedVersion: 1, idempotencyKey: 'bad-jump-1' },
      }),
    );
    expect(jumpToDelivered.statusCode).toBe(409);
    expect(jumpToDelivered.data?.code).toBe('invalid_transition');
    expect(await database.query('SELECT * FROM order_fulfillment WHERE order_id = $1', [orderId])).toHaveLength(0);

    // Unused MVP state 'Completed' rejected at Zod boundary (400).
    const unusedCompleted = await rejection(
      post({
        params: { id: orderId },
        headers: bearer(op.token),
        body: { to: 'Completed', expectedVersion: 1, idempotencyKey: 'bad-completed' },
      }),
    );
    expect(unusedCompleted.statusCode).toBe(400);

    // Dispatched without tracking number rejected (422) and leaves zero rows.
    const noTracking = await rejection(
      post({
        params: { id: orderId },
        headers: bearer(op.token),
        body: { to: 'Dispatched', expectedVersion: 1, idempotencyKey: 'bad-no-trk', tracking: { trackingNumber: '   ' } },
      }),
    );
    expect(noTracking.statusCode).toBe(422);
    expect(noTracking.data?.code).toBe('tracking_number_required');
    expect(await database.query('SELECT * FROM order_fulfillment WHERE order_id = $1', [orderId])).toHaveLength(0);

    // Advance to Packaging (v2).
    await post({
      params: { id: orderId },
      headers: bearer(op.token),
      body: { to: 'Packaging', expectedVersion: 1, idempotencyKey: 'good-pkg' },
    });

    // Backward Packaging -> Processing rejected (409).
    const backward = await rejection(
      post({
        params: { id: orderId },
        headers: bearer(op.token),
        body: { to: 'Processing', expectedVersion: 2, idempotencyKey: 'bad-back' },
      }),
    );
    expect(backward.statusCode).toBe(409);
    expect(backward.data?.code).toBe('invalid_transition');

    // Packaging -> Delivered rejected (409).
    const skipDispatch = await rejection(
      post({
        params: { id: orderId },
        headers: bearer(op.token),
        body: { to: 'Delivered', expectedVersion: 2, idempotencyKey: 'bad-skip-dispatch' },
      }),
    );
    expect(skipDispatch.statusCode).toBe(409);
    expect(skipDispatch.data?.code).toBe('invalid_transition');

    // Simulated database trigger failure on order_fulfillment_events rolls back UPDATE on order_fulfillment.
    await database.execute(
      `CREATE FUNCTION fail_fulfillment_event_insert() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.event_type = 'transition' THEN RAISE EXCEPTION 'simulated audit write failure'; END IF;
         RETURN NEW;
       END $$`,
    );
    await database.execute(
      'CREATE TRIGGER fail_fulfillment_event_trigger BEFORE INSERT ON order_fulfillment_events FOR EACH ROW EXECUTE FUNCTION fail_fulfillment_event_insert()',
    );
    try {
      await expect(
        post({
          params: { id: orderId },
          headers: bearer(op.token),
          body: {
            to: 'Dispatched',
            expectedVersion: 2,
            idempotencyKey: 'trigger-fail-1',
            tracking: { trackingNumber: 'TRK-ROLLBACK' },
          },
        }),
      ).rejects.toThrow(/simulated audit write failure/);
    } finally {
      await database.execute('DROP TRIGGER fail_fulfillment_event_trigger ON order_fulfillment_events');
      await database.execute('DROP FUNCTION fail_fulfillment_event_insert()');
    }

    // Order remains cleanly at Packaging v2 after failed write.
    await expect((await getFulfillmentHandler())({ params: { id: orderId }, headers: bearer(op.token) })).resolves.toMatchObject({
      data: {
        fulfillment: { state: 'Packaging', version: 2, trackingNumber: null },
      },
    });

    // Advance Packaging -> Dispatched -> Delivered, then confirm Delivered is terminal and tracking cannot be cleared.
    await post({
      params: { id: orderId },
      headers: bearer(op.token),
      body: { to: 'Dispatched', expectedVersion: 2, idempotencyKey: 'good-disp', tracking: { trackingNumber: 'TRK-884' } },
    });
    const clearTrackingOnDelivered = await rejection(
      post({
        params: { id: orderId },
        headers: bearer(op.token),
        body: { to: 'Delivered', expectedVersion: 3, idempotencyKey: 'bad-clear-trk', tracking: { trackingNumber: null } },
      }),
    );
    expect(clearTrackingOnDelivered.statusCode).toBe(422);

    await post({
      params: { id: orderId },
      headers: bearer(op.token),
      body: { to: 'Delivered', expectedVersion: 3, idempotencyKey: 'good-deliv' },
    });
    const postTerminal = await rejection(
      post({
        params: { id: orderId },
        headers: bearer(op.token),
        body: { to: 'Dispatched', expectedVersion: 4, idempotencyKey: 'bad-post-terminal', tracking: { trackingNumber: 'TRK-NEW' } },
      }),
    );
    expect(postTerminal.statusCode).toBe(409);
    expect(postTerminal.data?.code).toBe('invalid_transition');
  });

  it('rejects unpaid, non-PAID payment, OnHold, Canceled, and demo-seed orders without creating fulfillment rows', async () => {
    const op = await signUpAccount('Elig', 'Op');
    await grantPermission(op.email, 'orders:fulfil');
    const get = await getFulfillmentHandler();
    const post = await postFulfillmentHandler();
    const database = await getCheckoutDatabase();

    // Seed demo orders via orders.list() in mock mode.
    const { orders } = await import('../server/domain/orders');
    await orders.list();
    const [demoOrder] = await database.query<{ id: string }>(
      "SELECT id FROM checkout_orders WHERE checkout_request_id LIKE 'demo-seed:%' LIMIT 1",
    );
    expect(demoOrder?.id).toBeTruthy();

    await insertSyntheticOrder({
      id: 'ord-unpaid-1',
      payloadStatus: OrderStatus.Processing,
      payloadPaymentStatus: PaymentStatusEnum.Pending,
      paymentRowStatus: 'PENDING',
      linkPayment: false,
    });
    await insertSyntheticOrder({
      id: 'ord-payment-pending-1',
      payloadStatus: OrderStatus.Pending,
      payloadPaymentStatus: PaymentStatusEnum.Paid,
      paymentRowStatus: 'PENDING',
      linkPayment: true,
    });
    await insertSyntheticOrder({
      id: 'ord-onhold-1',
      payloadStatus: OrderStatus.OnHold,
      payloadPaymentStatus: PaymentStatusEnum.Paid,
      paymentRowStatus: 'PAID',
      linkPayment: true,
    });
    await insertSyntheticOrder({
      id: 'ord-canceled-1',
      payloadStatus: OrderStatus.Canceled,
      payloadPaymentStatus: PaymentStatusEnum.Paid,
      paymentRowStatus: 'PAID',
      linkPayment: true,
    });

    for (const [id, expectedReason] of [
      [demoOrder!.id, 'sample-order'],
      ['ord-unpaid-1', 'unpaid'],
      ['ord-payment-pending-1', 'payment-not-paid'],
      ['ord-onhold-1', 'on-hold'],
      ['ord-canceled-1', 'canceled'],
    ] as const) {
      const view = await get({ params: { id }, headers: bearer(op.token) });
      expect(view).toMatchObject({
        status: 'success',
        data: {
          orderId: id,
          eligible: false,
          ineligibleReason: expectedReason,
          fulfillment: null,
          allowedNextStates: [],
        },
      });
      const err = await rejection(
        post({
          params: { id },
          headers: bearer(op.token),
          body: { to: 'Packaging', expectedVersion: 1, idempotencyKey: `inelig-${id}` },
        }),
      );
      expect(err.statusCode).toBe(409);
      expect(err.data?.code).toBe('order_not_fulfillable');
      expect(err.data?.reason).toBe(expectedReason);
    }

    expect(await database.query('SELECT * FROM order_fulfillment')).toHaveLength(0);
    expect((await rejection(get({ params: { id: 'ord-does-not-exist' }, headers: bearer(op.token) }))).statusCode).toBe(404);
  });

  it('computes read-time needs-attention from refund and unrecognized-refund records on Dispatched orders and clears on operator resolution', async () => {
    const op = await signUpAccount('Attn', 'Op');
    await grantPermission(op.email, 'orders:fulfil');
    const database = await getCheckoutDatabase();

    const { orderId, paymentId } = await insertSyntheticOrder({
      id: 'ord-post-dispatch-refund',
      customerId: 'mock-customer-1',
      payloadStatus: OrderStatus.Pending,
      payloadPaymentStatus: PaymentStatusEnum.Paid,
      paymentRowStatus: 'PAID',
      linkPayment: true,
      stripePaymentIntentId: 'pi_post_dispatch_884',
    });
    const { orderId: unrelatedOrderId } = await insertSyntheticOrder({
      id: 'ord-unrelated-884',
      customerId: 'mock-customer-1',
      payloadStatus: OrderStatus.Pending,
      payloadPaymentStatus: PaymentStatusEnum.Paid,
      paymentRowStatus: 'PAID',
      linkPayment: true,
      stripePaymentIntentId: 'pi_unrelated_884',
    });

    const get = await getFulfillmentHandler();
    const post = await postFulfillmentHandler();

    await post({
      params: { id: orderId },
      headers: bearer(op.token),
      body: { to: 'Dispatched', expectedVersion: 1, idempotencyKey: 'attn-disp-1', tracking: { trackingNumber: 'TRK-ATTN-1' } },
    });
    await post({
      params: { id: unrelatedOrderId },
      headers: bearer(op.token),
      body: { to: 'Dispatched', expectedVersion: 1, idempotencyKey: 'unrel-disp-1', tracking: { trackingNumber: 'TRK-UNREL-1' } },
    });

    const beforeRefund = await readOrderSnapshotColumns(orderId);
    const inventoryBefore = await database.query('SELECT * FROM checkout_inventory ORDER BY product_id');

    // 1) Insert durable unrecognized refund webhook record matching pi_post_dispatch_884.
    const t1 = '2026-11-05T10:00:00.000Z';
    await database.execute(
      `INSERT INTO checkout_stripe_refund_events (event_id, event_type, stripe_refund_id, refund_id, stripe_payment_intent_id, observed_at)
       VALUES ('evt_unrec_884', 'refund.created', 're_unrec_884', NULL, 'pi_post_dispatch_884', $1::timestamptz)`,
      [t1],
    );

    const flagged = await get({ params: { id: orderId }, headers: bearer(op.token) });
    expect(flagged).toMatchObject({
      data: {
        fulfillment: { state: 'Dispatched', version: 2 },
        attention: {
          needsAttention: true,
          reasons: ['unrecognized_refund_event'],
          resolvedAt: null,
          resolvedBy: null,
        },
      },
    });
    // Unrelated order stays unflagged.
    await expect(get({ params: { id: unrelatedOrderId }, headers: bearer(op.token) })).resolves.toMatchObject({
      data: { attention: { needsAttention: false, reasons: [] } },
    });

    // 2) Operator resolves attention -> version bumps to 3, state stays Dispatched, payload_json & inventory untouched.
    const resolved = await post({
      params: { id: orderId },
      headers: bearer(op.token),
      body: {
        action: 'resolve_attention',
        expectedVersion: 2,
        idempotencyKey: 'resolve-attn-1',
        note: 'Reviewed manual dashboard refund; courier already picked up parcel.',
      },
    });
    expect(resolved).toMatchObject({
      status: 'success',
      data: {
        replayed: false,
        fulfillment: { state: 'Dispatched', version: 3 },
        attention: {
          needsAttention: false,
          resolvedBy: op.accountId,
        },
        appliedEvent: {
          eventType: 'attention_resolved',
          fromState: 'Dispatched',
          toState: 'Dispatched',
          version: 3,
          actorId: op.accountId,
          note: 'Reviewed manual dashboard refund; courier already picked up parcel.',
        },
      },
    });
    expect((await readOrderSnapshotColumns(orderId)).payload_json).toBe(beforeRefund.payload_json);
    expect(await database.query('SELECT * FROM checkout_inventory ORDER BY product_id')).toEqual(inventoryBefore);

    // Replaying same resolution key returns original outcome; resolving again with new key returns 409 no_attention_needed.
    await expect(
      post({
        params: { id: orderId },
        headers: bearer(op.token),
        body: {
          action: 'resolve_attention',
          expectedVersion: 2,
          idempotencyKey: 'resolve-attn-1',
          note: 'Reviewed manual dashboard refund; courier already picked up parcel.',
        },
      }),
    ).resolves.toMatchObject({ data: { replayed: true, fulfillment: { version: 3 } } });

    const redundantResolve = await rejection(
      post({
        params: { id: orderId },
        headers: bearer(op.token),
        body: { action: 'resolve_attention', expectedVersion: 3, idempotencyKey: 'resolve-attn-2' },
      }),
    );
    expect(redundantResolve.statusCode).toBe(409);
    expect(redundantResolve.data?.code).toBe('no_attention_needed');

    // 3) A later durable refund record arriving AFTER resolution re-flags needsAttention.
    const t3 = new Date(Date.now() + 60_000).toISOString();
    await database.execute(
      `INSERT INTO checkout_refunds (
         id, payment_id, stripe_payment_intent_id, amount_minor, currency, reason, status,
         stripe_refund_id, create_started_at, created_at, updated_at
       ) VALUES ('ref-late-884', $1, 'pi_post_dispatch_884', 1234, 'RON', 'requested_by_customer', 'SUCCEEDED', 're_late_884', $2::timestamptz, $2::timestamptz, $2::timestamptz)`,
      [paymentId, t3],
    );
    await expect(get({ params: { id: orderId }, headers: bearer(op.token) })).resolves.toMatchObject({
      data: {
        fulfillment: { state: 'Dispatched', version: 3 },
        attention: {
          needsAttention: true,
          reasons: expect.arrayContaining(['refund_recorded', 'unrecognized_refund_event']),
        },
      },
    });
  });

  it('projects fulfillment state and tracking across order list, detail, admin tabs, KPIs, and customer reads without leaking operator internals', async () => {
    const op = await signUpAccount('Proj', 'Op');
    await grantPermission(op.email, 'orders:fulfil');
    const customer = await signUpAccount('Real', 'Buyer');
    const otherCustomer = await signUpAccount('Other', 'Buyer');

    const realOrderId = await createPaidOrder(customer.accountId);
    const unpaidOrder = await insertSyntheticOrder({
      id: 'ord-unpaid-fallback',
      customerId: customer.accountId,
      payloadStatus: OrderStatus.Pending,
      payloadPaymentStatus: PaymentStatusEnum.Pending,
      paymentRowStatus: 'PENDING',
      linkPayment: false,
    });

    const post = await postFulfillmentHandler();
    await post({
      params: { id: realOrderId },
      headers: bearer(op.token),
      body: {
        to: 'Dispatched',
        expectedVersion: 1,
        idempotencyKey: 'proj-disp-1',
        tracking: { trackingProvider: 'SEUR', trackingNumber: 'ES-PROJ-99', shipmentReference: 'SHP-99' },
      },
    });

    // Flag attention on realOrderId so admin sees needsAttention while customer does not.
    const database = await getCheckoutDatabase();
    const [paidRow] = await database.query<{ paid_by_payment_id: string }>('SELECT paid_by_payment_id FROM checkout_orders WHERE id = $1', [
      realOrderId,
    ]);
    await database.execute(
      `INSERT INTO checkout_refunds (
         id, payment_id, stripe_payment_intent_id, amount_minor, currency, reason, status,
         stripe_refund_id, create_started_at, created_at, updated_at
       ) VALUES ('ref-proj-1', $1, 'pi_proj_1', 100, 'RON', 'requested_by_customer', 'PENDING', NULL, NOW(), NOW(), NOW())`,
      [paidRow!.paid_by_payment_id],
    );

    const adminHeaders = bearer(`demo-token::mock-admin-1::${Date.now()}`);
    const ordersList = await listOrdersHandler();
    const orderDetail = await getOrderHandler();

    // Admin list & Dispatched tab filter project fulfillment state.
    const dispatchedTab = (await ordersList({
      headers: adminHeaders,
      query: { page: '1', perPage: '20', status: 'Dispatched' },
    })) as { data: { total_items: number; items: Array<{ _id: string; status: string; fulfillmentSummary?: Record<string, unknown> }> } };
    const matchedAdminRow = dispatchedTab.data.items.find((item) => item._id === realOrderId);
    expect(matchedAdminRow).toBeDefined();
    expect(matchedAdminRow?.status).toBe('Dispatched');
    expect(matchedAdminRow?.fulfillmentSummary).toMatchObject({
      state: 'Dispatched',
      trackingProvider: 'SEUR',
      trackingNumber: 'ES-PROJ-99',
      shipmentReference: 'SHP-99',
      needsAttention: true,
    });
    expect(dispatchedTab.data.items.some((item) => item._id === unpaidOrder.orderId)).toBe(false);

    // Admin detail shows needsAttention.
    const adminDetail = (await orderDetail({ params: { id: realOrderId }, headers: adminHeaders })) as {
      data: { order: { status: string; fulfillmentSummary?: Record<string, unknown> } };
    };
    expect(adminDetail.data.order.status).toBe('Dispatched');
    expect(adminDetail.data.order.fulfillmentSummary?.needsAttention).toBe(true);

    // Customer sees their own projected status and tracking, without operator actorId or internal needsAttention.
    const buyerDetail = (await orderDetail({ params: { id: realOrderId }, headers: bearer(customer.token) })) as {
      data: { order: { status: string; fulfillmentSummary?: Record<string, unknown> } };
    };
    expect(buyerDetail.data.order.status).toBe('Dispatched');
    expect(buyerDetail.data.order.fulfillmentSummary).toEqual({
      state: 'Dispatched',
      version: 2,
      trackingProvider: 'SEUR',
      trackingNumber: 'ES-PROJ-99',
      shipmentReference: 'SHP-99',
      updatedAt: expect.any(String),
    });
    expect('needsAttention' in (buyerDetail.data.order.fulfillmentSummary ?? {})).toBe(false);

    // Unpaid order falls back to payload status ('Pending').
    const buyerUnpaid = (await orderDetail({ params: { id: unpaidOrder.orderId }, headers: bearer(customer.token) })) as {
      data: { order: { status: string; fulfillmentSummary?: unknown } };
    };
    expect(buyerUnpaid.data.order.status).toBe('Pending');
    expect(buyerUnpaid.data.order.fulfillmentSummary).toBeUndefined();

    // Another customer cannot read realOrderId (403).
    expect((await rejection(orderDetail({ params: { id: realOrderId }, headers: bearer(otherCustomer.token) }))).statusCode).toBe(403);

    // Admin KPI route reflects persisted orders cleanly.
    const kpi = (await (
      await widgetHandler()
    )({ params: { type: 'total-orders' }, headers: adminHeaders })) as {
      data: { total: number };
    };
    expect(kpi.data.total).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('enforces order_fulfillment and order_fulfillment_events constraints directly in PostgreSQL', async () => {
    const { orderId } = await insertSyntheticOrder({
      id: 'ord-db-constraints',
      payloadStatus: OrderStatus.Pending,
      payloadPaymentStatus: PaymentStatusEnum.Paid,
      paymentRowStatus: 'PAID',
      linkPayment: true,
    });
    const database = await getCheckoutDatabase();

    await expect(
      database.execute(
        `INSERT INTO order_fulfillment (order_id, state, version, tracking_number, updated_by)
         VALUES ($1, 'Dispatched', 1, NULL, 'op-1')`,
        [orderId],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'order_fulfillment_dispatched_requires_tracking' });

    await expect(
      database.execute(
        `INSERT INTO order_fulfillment (order_id, state, version, tracking_number, updated_by)
         VALUES ($1, 'Completed', 1, 'TRK', 'op-1')`,
        [orderId],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'order_fulfillment_state_check' });

    await database.execute(
      `INSERT INTO order_fulfillment (order_id, state, version, tracking_number, updated_by)
       VALUES ($1, 'Processing', 1, NULL, 'op-1')`,
      [orderId],
    );
    await database.execute(
      `INSERT INTO order_fulfillment_events (
         id, order_id, event_type, from_state, to_state, version, actor_id, idempotency_key, request_fingerprint
       ) VALUES ('evt-init-1', $1, 'initialized', NULL, 'Processing', 1, 'op-1', NULL, 'init')`,
      [orderId],
    );

    await expect(
      database.execute(
        `INSERT INTO order_fulfillment_events (
           id, order_id, event_type, from_state, to_state, version, actor_id, idempotency_key, request_fingerprint
         ) VALUES ('evt-init-2', $1, 'initialized', NULL, 'Processing', 1, 'op-1', NULL, 'init')`,
        [orderId],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await expect(
      database.execute(
        `INSERT INTO order_fulfillment_events (
           id, order_id, event_type, from_state, to_state, version, actor_id, idempotency_key, request_fingerprint
         ) VALUES ('evt-bad-shape', $1, 'transition', 'Processing', 'Processing', 2, 'op-1', 'bad-shape-key', 'fp')`,
        [orderId],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'order_fulfillment_events_state_shape' });
  });
});
