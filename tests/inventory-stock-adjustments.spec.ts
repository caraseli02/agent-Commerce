import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalog } from '~~/server/domain/catalog';
import { inventory, InventoryAdjustmentValidationError, MAX_INVENTORY_QUANTITY } from '~~/server/domain/inventory';
import { getCheckoutDatabase, withCheckoutTransaction } from '~~/server/infrastructure/checkout-database';
import { runOperatorGrant } from '~~/server/infrastructure/operator-grant.mjs';
import { addProductsToMockCart, getMockCartForUser } from '~~/server/utils/mockCart';

vi.mock('h3', () => ({
  getCookie: (event: { cookies?: Record<string, string> }, name: string) => event.cookies?.[name],
  setCookie: (event: { cookies?: Record<string, string> }, name: string, value: string) => {
    event.cookies ||= {};
    event.cookies[name] = value;
  },
}));

type Event = { body?: unknown; headers?: Record<string, string>; cookies?: Record<string, string>; ip?: string; status?: number };
type Handler = (event: Event) => Promise<Record<string, unknown>>;
type HttpError = Error & { statusCode: number; statusMessage?: string; data?: Record<string, unknown> };

const installNitroGlobals = () => {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler);
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { MOCK_MODE: true } }));
  vi.stubGlobal('readBody', async (event: Event) => event.body);
  vi.stubGlobal('getHeaders', (event: Event) => event.headers ?? {});
  vi.stubGlobal('getRequestIP', (event: Event) => event.ip);
  vi.stubGlobal('setResponseStatus', (event: Event, status: number) => {
    event.status = status;
  });
  vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
    Object.assign(new Error(input.statusMessage), input),
  );
};

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as HttpError;
  }
  throw new Error('Expected promise to reject');
};

const loadHandler = async (path: string) => (await import(path)).default as Handler;
const adjustmentsHandler = () => loadHandler('../server/api/operator/inventory/adjustments.post');
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const quiet = { log: () => {} };
const future = () => new Date(Date.now() + 15 * 60 * 1000);

const signUp = async () => {
  const email = `operator+${randomUUID().slice(0, 8)}@example.com`;
  const event: Event = {
    body: { firstName: 'Ana', lastName: 'Pop', email, password: 'correct horse battery' },
    ip: `198.51.100.${Math.floor(Math.random() * 250) + 1}-${randomUUID().slice(0, 6)}`,
    cookies: {},
  };
  const response = (await (
    await loadHandler('../server/api/auth/register.post')
  )(event)) as {
    token: string;
    user: { _id: string };
  };
  return { email, token: response.token, accountId: response.user._id };
};

const grant = (email: string, permission = 'inventory:write') =>
  runOperatorGrant(['grant', '--email', email, '--permission', permission, '--apply'], quiet);

const setCounter = async (productId: string, onHand: number, reserved = 0) => {
  const database = await getCheckoutDatabase();
  await database.execute(
    `INSERT INTO checkout_inventory (product_id, on_hand, reserved) VALUES ($1, $2, $3)
     ON CONFLICT (product_id) DO UPDATE SET on_hand = EXCLUDED.on_hand, reserved = EXCLUDED.reserved`,
    [productId, onHand, reserved],
  );
};

const seedAbandoned = async (productId: string, quantity: number) => {
  const database = await getCheckoutDatabase();
  const id = `res-${randomUUID()}`;
  await database.execute(
    `INSERT INTO checkout_reservations (id, reservation_key, fingerprint, items_json, expires_at, status)
     VALUES ($1, $2, 'abandoned', $3, '2020-01-01T00:00:00.000Z', 'active')`,
    [id, `abandoned:${id}`, JSON.stringify([{ productId, immediateQuantity: quantity, backorderQuantity: 0 }])],
  );
  await database.execute('UPDATE checkout_inventory SET reserved = reserved + $1 WHERE product_id = $2', [quantity, productId]);
  return id;
};

const reserve = (productId: string, immediateQuantity: number, backorderQuantity = 0) =>
  withCheckoutTransaction(() =>
    inventory.reserve({
      reservationKey: `live:${randomUUID()}`,
      items: [{ productId, immediateQuantity, backorderQuantity }],
      expiresAt: future(),
    }),
  );

const readMovements = async () => {
  const database = await getCheckoutDatabase();
  return database.query<Record<string, unknown>>('SELECT * FROM inventory_movements ORDER BY created_at, id');
};

const readCounters = async () => {
  const database = await getCheckoutDatabase();
  return database.query<Record<string, unknown>>('SELECT * FROM checkout_inventory ORDER BY product_id');
};

describe('Inventory stock adjustments (#845)', () => {
  beforeAll(installNitroGlobals);

  beforeEach(async () => {
    const database = await getCheckoutDatabase();
    await database.execute(
      'TRUNCATE checkout_stripe_webhook_events, checkout_claim_aliases, checkout_claims, checkout_payments, checkout_orders, checkout_reservations, checkout_inventory, checkout_carts CASCADE',
    );
  });

  describe('schema constraints and append-only audit enforcement', () => {
    it('enforces append-only triggers and database integrity constraints on inventory_movements', async () => {
      await setCounter('prod-1', 10);
      const applied = await inventory.adjustStock({
        productId: 'prod-1',
        delta: 5,
        reason: 'Supplier PO-100',
        idempotencyKey: 'schema-check-1',
        actorId: 'cus_0123456789abcdef0123456789abcdef',
      });
      expect(applied.kind).toBe('applied');
      if (applied.kind !== 'applied') throw new Error('Expected applied movement');

      const database = await getCheckoutDatabase();
      await expect(database.execute('UPDATE inventory_movements SET delta = 99 WHERE id = $1', [applied.movement.id])).rejects.toThrow(
        /append-only/,
      );
      await expect(database.execute('DELETE FROM inventory_movements WHERE id = $1', [applied.movement.id])).rejects.toThrow(/append-only/);

      await expect(
        database.execute(
          `INSERT INTO inventory_movements
             (id, product_id, kind, delta, reason, actor_id, idempotency_key, request_fingerprint, on_hand_before, on_hand_after)
           VALUES ('bad-sign', 'prod-1', 'receipt', -1, 'Invalid sign', 'cus_1', 'k-sign', 'fp', 15, 14)`,
        ),
      ).rejects.toMatchObject({ code: '23514', constraint: 'inventory_movements_kind_matches_delta' });

      await expect(
        database.execute(
          `INSERT INTO inventory_movements
             (id, product_id, kind, delta, reason, actor_id, idempotency_key, request_fingerprint, on_hand_before, on_hand_after)
           VALUES ('bad-math', 'prod-1', 'receipt', 5, 'Bad transition', 'cus_1', 'k-math', 'fp', 15, 19)`,
        ),
      ).rejects.toMatchObject({ code: '23514', constraint: 'inventory_movements_balance_transition' });
    });
  });

  describe('operator authentication, authorization, and CSRF boundaries', () => {
    it('rejects anonymous, cookie-only, demo-token, and tampered JWT requests without mutating stock or audit rows', async () => {
      await setCounter('prod-1', 10);
      const { email, token } = await signUp();
      await grant(email, 'inventory:write');
      const [header, payload, signature] = token.split('.');
      const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8'));
      const elevated = Buffer.from(JSON.stringify({ ...claims, role: 'operator' })).toString('base64url');
      const handler = await adjustmentsHandler();
      const body = { productId: 'prod-1', delta: 5, reason: 'Unauthorized attempt', idempotencyKey: 'unauth-1' };

      for (const event of [
        { headers: {}, body },
        // Ambient cookie without explicit Authorization header must fail (CSRF policy).
        { headers: {}, cookies: { token }, body },
        { headers: bearer(`demo-token::mock-admin-1::${Date.now()}`), body },
        { headers: bearer(`${header}.${elevated}.${signature}`), body },
        { headers: bearer(`${token.slice(0, -2)}xx`), body },
      ]) {
        expect((await rejection(handler(event))).statusCode).toBe(401);
      }

      expect(await readCounters()).toEqual([{ product_id: 'prod-1', on_hand: 10, reserved: 0 }]);
      expect(await readMovements()).toEqual([]);
    });

    it('forbids customers without inventory:write and cross-site fetch metadata before any writes', async () => {
      await setCounter('prod-1', 10);
      const customer = await signUp();
      const reader = await signUp();
      await grant(reader.email, 'inventory:read');
      const writer = await signUp();
      await grant(writer.email, 'inventory:write');
      const handler = await adjustmentsHandler();
      const body = { productId: 'prod-1', delta: 5, reason: 'Forbidden attempt', idempotencyKey: 'forbid-1' };

      // Unprivileged customer with forged header/body claims
      expect(
        (
          await rejection(
            handler({
              headers: { ...bearer(customer.token), 'x-operator-permission': 'inventory:write', 'x-role': 'admin' },
              body: { ...body, role: 'admin', permissions: ['inventory:write'] },
            }),
          )
        ).statusCode,
      ).toBe(403);

      // Operator with inventory:read only
      expect((await rejection(handler({ headers: bearer(reader.token), body }))).statusCode).toBe(403);

      // Operator with inventory:write but cross-site browser metadata / mismatched Origin
      expect(
        (
          await rejection(
            handler({
              headers: { ...bearer(writer.token), 'sec-fetch-site': 'cross-site' },
              body,
            }),
          )
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await rejection(
            handler({
              headers: { ...bearer(writer.token), origin: 'https://evil.example', host: 'localhost:3000' },
              body,
            }),
          )
        ).statusCode,
      ).toBe(403);

      expect(await readCounters()).toEqual([{ product_id: 'prod-1', on_hand: 10, reserved: 0 }]);
      expect(await readMovements()).toEqual([]);
    });

    it('enforces immediate revocation across an independent server instance', async () => {
      await setCounter('prod-1', 10);
      const { email, token } = await signUp();
      await grant(email, 'inventory:write');
      const handler = await adjustmentsHandler();

      const firstEvent: Event = {
        headers: bearer(token),
        body: { productId: 'prod-1', delta: 4, reason: 'Initial receipt', idempotencyKey: 'revoke-1' },
      };
      await expect(handler(firstEvent)).resolves.toMatchObject({ status: 'success', data: { outcome: 'applied' } });
      expect(firstEvent.status).toBe(201);

      await runOperatorGrant(['revoke', '--email', email, '--permission', 'inventory:write', '--apply'], quiet);
      vi.resetModules();

      const freshHandler = await adjustmentsHandler();
      const denied = await rejection(
        freshHandler({
          headers: bearer(token),
          body: { productId: 'prod-1', delta: 2, reason: 'After revoke', idempotencyKey: 'revoke-2' },
        }),
      );
      expect(denied.statusCode).toBe(403);
      expect(await readCounters()).toEqual([{ product_id: 'prod-1', on_hand: 14, reserved: 0 }]);
      expect(await readMovements()).toHaveLength(1);
    });
  });

  describe('input bounds and validation', () => {
    it('rejects malformed payloads, non-canonical identities, invalid quantities, and unmeaningful reasons', async () => {
      await setCounter('prod-1', 10);
      const { email, token } = await signUp();
      await grant(email, 'inventory:write');
      const handler = await adjustmentsHandler();

      const invalidPayloads: unknown[] = [
        undefined,
        'not-an-object',
        { productId: 'MCU-001', delta: 5, reason: 'Alias rejected', idempotencyKey: 'k-1' },
        { productId: 'no-such-product', delta: 5, reason: 'Unknown product', idempotencyKey: 'k-2' },
        { productId: ' prod-1 ', delta: 5, reason: 'Padded product id', idempotencyKey: 'k-3' },
        { productId: 'prod-1', delta: 0, reason: 'Zero delta', idempotencyKey: 'k-4' },
        { productId: 'prod-1', delta: 1.5, reason: 'Fractional delta', idempotencyKey: 'k-5' },
        { productId: 'prod-1', delta: Number.NaN, reason: 'NaN delta', idempotencyKey: 'k-6' },
        { productId: 'prod-1', delta: MAX_INVENTORY_QUANTITY + 1, reason: 'Overflow delta', idempotencyKey: 'k-7' },
        { productId: 'prod-1', delta: -(MAX_INVENTORY_QUANTITY + 1), reason: 'Negative overflow', idempotencyKey: 'k-8' },
        { productId: 'prod-1', delta: 5, reason: 'ab', idempotencyKey: 'k-9' },
        { productId: 'prod-1', delta: 5, reason: '   ', idempotencyKey: 'k-10' },
        { productId: 'prod-1', delta: 5, reason: '---', idempotencyKey: 'k-11' },
        { productId: 'prod-1', delta: 5, reason: 'x'.repeat(201), idempotencyKey: 'k-12' },
        { productId: 'prod-1', delta: 5, reason: 'Valid reason', idempotencyKey: '' },
        { productId: 'prod-1', delta: 5, reason: 'Valid reason', idempotencyKey: 'invalid space key' },
        { productId: 'prod-1', delta: 5, reason: 'Valid reason', idempotencyKey: 'k'.repeat(129) },
      ];

      for (const body of invalidPayloads) {
        const error = await rejection(handler({ headers: bearer(token), body }));
        expect(error.statusCode).toBe(400);
      }

      await expect(
        inventory.adjustStock({
          productId: 'MCU-001',
          delta: 5,
          reason: 'Direct alias check',
          idempotencyKey: 'direct-1',
          actorId: 'cus_0123456789abcdef0123456789abcdef',
        }),
      ).rejects.toThrow(InventoryAdjustmentValidationError);

      expect(await readCounters()).toEqual([{ product_id: 'prod-1', on_hand: 10, reserved: 0 }]);
      expect(await readMovements()).toEqual([]);
    });
  });

  describe('receipts, corrections, untracked products, and held-stock invariants', () => {
    it('persists receipt and correction audit facts, handles untracked products, and honors unexpired holds only', async () => {
      await setCounter('prod-1', 10);
      await seedAbandoned('prod-1', 4);
      expect((await reserve('prod-1', 3)).kind).toBe('created');

      const { email, token, accountId } = await signUp();
      await grant(email, 'inventory:write');
      const handler = await adjustmentsHandler();

      // Untracked prod-2 rejects negative correction without creating a balance or movement row.
      const untrackedCorrection = await rejection(
        handler({
          headers: bearer(token),
          body: { productId: 'prod-2', delta: -1, reason: 'Cannot deduct untracked', idempotencyKey: 'untracked-neg' },
        }),
      );
      expect(untrackedCorrection.statusCode).toBe(409);
      expect(untrackedCorrection.data).toMatchObject({ code: 'below_zero', onHand: 0 });
      expect(await inventory.readStockLevels(['prod-2'])).toEqual([{ productId: 'prod-2', state: 'untracked' }]);

      // Untracked prod-2 accepts a positive receipt and starts tracking it.
      const untrackedReceipt = await handler({
        headers: bearer(token),
        body: { productId: 'prod-2', delta: 25, reason: 'Initial receipt PO-201', idempotencyKey: 'untracked-pos' },
      });
      expect(untrackedReceipt).toMatchObject({
        status: 'success',
        data: {
          outcome: 'applied',
          movement: {
            productId: 'prod-2',
            kind: 'receipt',
            delta: 25,
            reason: 'Initial receipt PO-201',
            actorId: accountId,
            onHandBefore: 0,
            onHandAfter: 25,
          },
          stock: { productId: 'prod-2', state: 'tracked', onHand: 25, effectiveHeld: 0, available: 25 },
        },
      });

      // prod-1 has on_hand=10, materialized reserved=7 (4 expired + 3 live), effectiveHeld=3.
      // Correction -8 makes on_hand=2 < effectiveHeld=3 -> rejected with no partial write.
      const belowHeld = await rejection(
        handler({
          headers: bearer(token),
          body: { productId: 'prod-1', delta: -8, reason: 'Damaged pallet', idempotencyKey: 'below-held-1' },
        }),
      );
      expect(belowHeld.statusCode).toBe(409);
      expect(belowHeld.data).toMatchObject({ code: 'below_held', onHand: 10, effectiveHeld: 3, requestedDelta: -8 });

      // Correction -7 makes on_hand=3 (below materialized reserved=7, equal to effectiveHeld=3) -> allowed!
      const exactHeld = await handler({
        headers: bearer(token),
        body: { productId: 'prod-1', delta: -7, reason: 'Shrinkage audit #7', idempotencyKey: 'exact-held-1' },
      });
      expect(exactHeld).toMatchObject({
        status: 'success',
        data: {
          outcome: 'applied',
          movement: { kind: 'correction', delta: -7, onHandBefore: 10, onHandAfter: 3 },
          stock: { productId: 'prod-1', state: 'tracked', onHand: 3, effectiveHeld: 3, available: 0 },
        },
      });
      expect(await inventory.readAvailability(['prod-1'])).toEqual([{ productId: 'prod-1', state: 'available', available: 0 }]);
      expect(await inventory.findReservedDrift()).toEqual([]);

      // Overflow receipt rejected without partial write.
      await setCounter('prod-3', MAX_INVENTORY_QUANTITY - 2);
      const overflow = await rejection(
        handler({
          headers: bearer(token),
          body: { productId: 'prod-3', delta: 5, reason: 'Too many units', idempotencyKey: 'overflow-1' },
        }),
      );
      expect(overflow.statusCode).toBe(409);
      expect(overflow.data).toMatchObject({ code: 'overflow' });

      const movements = await readMovements();
      expect(movements).toHaveLength(2);
    });
  });

  describe('idempotency, lost-response replay, and conflict semantics', () => {
    it('replays the original outcome across restarts and later sales, and rejects same-key payload changes', async () => {
      await setCounter('prod-1', 10);
      const { email, token, accountId } = await signUp();
      await grant(email, 'inventory:write');
      const handler = await adjustmentsHandler();

      const firstEvent: Event = {
        headers: bearer(token),
        body: { productId: 'prod-1', delta: 20, reason: '  Delivery PO-500  ', idempotencyKey: 'idem-replay-1' },
      };
      const first = (await handler(firstEvent)) as { data: { outcome: string; movement: Record<string, unknown> } };
      expect(firstEvent.status).toBe(201);
      expect(first.data.outcome).toBe('applied');
      expect(first.data.movement).toMatchObject({
        productId: 'prod-1',
        kind: 'receipt',
        delta: 20,
        reason: 'Delivery PO-500',
        actorId: accountId,
        idempotencyKey: 'idem-replay-1',
        onHandBefore: 10,
        onHandAfter: 30,
      });

      // A buyer subsequently reserves and commits 5 units (on_hand becomes 25).
      const reservation = await reserve('prod-1', 5);
      if (reservation.kind !== 'created') throw new Error('Expected reservation');
      expect((await inventory.commit(reservation.reservation.id)).kind).toBe('committed');

      // Simulate a fresh server instance / lost-response retry with identical key and payload.
      vi.resetModules();
      const freshHandler = await adjustmentsHandler();
      const replayEvent: Event = {
        headers: bearer(token),
        body: { productId: 'prod-1', delta: 20, reason: 'Delivery PO-500', idempotencyKey: 'idem-replay-1' },
      };
      const replayed = (await freshHandler(replayEvent)) as {
        data: { outcome: string; movement: Record<string, unknown>; stock: Record<string, unknown> };
      };
      expect(replayEvent.status).toBe(200);
      expect(replayed.data.outcome).toBe('replayed');
      // Exact original audit outcome is preserved; stock counter is not incremented a second time.
      expect(replayed.data.movement).toEqual(first.data.movement);
      expect(replayed.data.stock).toEqual({ productId: 'prod-1', state: 'tracked', onHand: 25, effectiveHeld: 0, available: 25 });

      // Same key with changed delta, product, reason, or actor conflicts (409).
      for (const conflictingBody of [
        { productId: 'prod-1', delta: 21, reason: 'Delivery PO-500', idempotencyKey: 'idem-replay-1' },
        { productId: 'prod-2', delta: 20, reason: 'Delivery PO-500', idempotencyKey: 'idem-replay-1' },
        { productId: 'prod-1', delta: 20, reason: 'Different reason', idempotencyKey: 'idem-replay-1' },
      ]) {
        const conflict = await rejection(freshHandler({ headers: bearer(token), body: conflictingBody }));
        expect(conflict.statusCode).toBe(409);
        expect(conflict.data).toMatchObject({ code: 'idempotency_conflict' });
      }

      const otherOperator = await signUp();
      await grant(otherOperator.email, 'inventory:write');
      const crossActorConflict = await rejection(
        freshHandler({
          headers: bearer(otherOperator.token),
          body: { productId: 'prod-1', delta: 20, reason: 'Delivery PO-500', idempotencyKey: 'idem-replay-1' },
        }),
      );
      expect(crossActorConflict.statusCode).toBe(409);
      expect(crossActorConflict.data).toMatchObject({ code: 'idempotency_conflict' });

      expect(await readCounters()).toEqual([{ product_id: 'prod-1', on_hand: 25, reserved: 0 }]);
      expect(await readMovements()).toHaveLength(1);
    });

    it('applies concurrent same-key requests exactly once for both tracked and untracked products', async () => {
      await setCounter('prod-1', 10);
      const actorId = 'cus_0123456789abcdef0123456789abcdef';

      const trackedRace = await Promise.all(
        Array.from({ length: 5 }, () =>
          inventory.adjustStock({
            productId: 'prod-1',
            delta: 15,
            reason: 'Concurrent tracked receipt',
            idempotencyKey: 'race-same-tracked',
            actorId,
          }),
        ),
      );
      expect(trackedRace.map((result) => result.kind).sort()).toEqual(['applied', 'replayed', 'replayed', 'replayed', 'replayed']);

      const untrackedRace = await Promise.all(
        Array.from({ length: 5 }, () =>
          inventory.adjustStock({
            productId: 'prod-2',
            delta: 12,
            reason: 'Concurrent untracked receipt',
            idempotencyKey: 'race-same-untracked',
            actorId,
          }),
        ),
      );
      expect(untrackedRace.map((result) => result.kind).sort()).toEqual(['applied', 'replayed', 'replayed', 'replayed', 'replayed']);

      expect(await inventory.readStockLevels(['prod-1', 'prod-2'])).toEqual([
        { productId: 'prod-1', state: 'tracked', onHand: 25, effectiveHeld: 0, available: 25 },
        { productId: 'prod-2', state: 'tracked', onHand: 12, effectiveHeld: 0, available: 12 },
      ]);
      expect(await readMovements()).toHaveLength(2);
    });
  });

  describe('PostgreSQL concurrency and serialization with checkout lifecycle', () => {
    it('sums concurrent distinct receipts cleanly without lost updates', async () => {
      await setCounter('prod-1', 5);
      const actorId = 'cus_0123456789abcdef0123456789abcdef';

      const trackedResults = await Promise.all(
        [10, 20, 30, 40].map((delta, index) =>
          inventory.adjustStock({
            productId: 'prod-1',
            delta,
            reason: `Batch receipt #${index + 1}`,
            idempotencyKey: `distinct-tracked-${index}`,
            actorId,
          }),
        ),
      );
      expect(trackedResults.every((result) => result.kind === 'applied')).toBe(true);

      const untrackedResults = await Promise.all(
        [5, 7, 11, 13].map((delta, index) =>
          inventory.adjustStock({
            productId: 'prod-2',
            delta,
            reason: `First-time untracked #${index + 1}`,
            idempotencyKey: `distinct-untracked-${index}`,
            actorId,
          }),
        ),
      );
      expect(untrackedResults.every((result) => result.kind === 'applied')).toBe(true);

      expect(await inventory.readStockLevels(['prod-1', 'prod-2'])).toEqual([
        { productId: 'prod-1', state: 'tracked', onHand: 105, effectiveHeld: 0, available: 105 },
        { productId: 'prod-2', state: 'tracked', onHand: 36, effectiveHeld: 0, available: 36 },
      ]);
      expect(await readMovements()).toHaveLength(8);
    });

    it('serializes adjustments against concurrent reserve, commit, and expiry without drift', async () => {
      await setCounter('prod-1', 10);
      const expiredId = await seedAbandoned('prod-1', 4);
      const liveReservation = await reserve('prod-1', 2);
      if (liveReservation.kind !== 'created') throw new Error('Expected live reservation');
      const actorId = 'cus_0123456789abcdef0123456789abcdef';

      // Race: +12 receipt, commit of 2 units, release/expiry of 4 expired units, and another 5-unit reserve.
      const [receiptResult, commitResult, releaseExpiredResult, secondReserveResult] = await Promise.all([
        inventory.adjustStock({
          productId: 'prod-1',
          delta: 12,
          reason: 'Concurrent restock',
          idempotencyKey: 'race-lifecycle-receipt',
          actorId,
        }),
        inventory.commit(liveReservation.reservation.id),
        inventory.release(expiredId),
        reserve('prod-1', 5),
      ]);

      expect(receiptResult.kind).toBe('applied');
      expect(commitResult.kind).toBe('committed');
      expect(releaseExpiredResult.kind).toBe('expired');
      expect(secondReserveResult.kind).toBe('created');

      // Initial on_hand=10, +12 receipt, -2 committed = 20; secondReserve holds 5 -> available=15.
      expect(await inventory.readStockLevels(['prod-1'])).toEqual([
        { productId: 'prod-1', state: 'tracked', onHand: 20, effectiveHeld: 5, available: 15 },
      ]);
      expect(await inventory.findReservedDrift()).toEqual([]);
    });

    it('never permits a concurrent correction and reservation together to drive on_hand below effectiveHeld', async () => {
      await setCounter('prod-1', 10);
      const actorId = 'cus_0123456789abcdef0123456789abcdef';

      const [adjustResult, reserveResult] = await Promise.all([
        inventory.adjustStock({
          productId: 'prod-1',
          delta: -8,
          reason: 'Concurrent write-down',
          idempotencyKey: 'race-corr-vs-res',
          actorId,
        }),
        reserve('prod-1', 5),
      ]);

      const [level] = await inventory.readStockLevels(['prod-1']);
      expect(level?.state).toBe('tracked');
      if (level?.state !== 'tracked') throw new Error('Expected tracked level');
      expect(level.onHand).toBeGreaterThanOrEqual(level.effectiveHeld);
      expect(level.available).toBe(level.onHand - level.effectiveHeld);
      // At most one of (-8 -> onHand=2) and (reserve 5 -> held=5) can succeed.
      expect(adjustResult.kind === 'applied' && reserveResult.kind === 'created').toBe(false);
      expect(await inventory.findReservedDrift()).toEqual([]);
    });
  });

  describe('buyer availability refresh and isolation from pricing, orders, and backorders', () => {
    it('exposes restocks above the static fixture cap to buyer availability and cart without altering prices or backorders', async () => {
      // prod-1 static mockProducts stock is 150.
      await setCounter('prod-1', 150);
      const backorderHold = await reserve('prod-1', 0, 4);
      if (backorderHold.kind !== 'created') throw new Error('Expected backorder reservation');

      const database = await getCheckoutDatabase();
      await database.execute(
        `INSERT INTO checkout_orders
           (id, customer_id, checkout_request_id, source_cart_id, source_cart_revision,
            fingerprint, payload_json, created_at, updated_at, grand_total_minor, currency)
         VALUES ('ord-frozen-1', 'cus-1', 'req-1', 'cart-1', 1, 'fp-1', '{"grandTotal":8490}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 8490, 'RON')`,
      );
      const ordersBefore = await database.query('SELECT * FROM checkout_orders WHERE id = $1', ['ord-frozen-1']);
      const quoteBefore = await catalog.quoteItems({ items: [{ productId: 'prod-1', quantity: 1 }] });

      const result = await inventory.adjustStock({
        productId: 'prod-1',
        delta: 250,
        reason: 'Large restock above fixture cap',
        idempotencyKey: 'restock-above-cap',
        actorId: 'cus_0123456789abcdef0123456789abcdef',
      });
      expect(result.kind).toBe('applied');

      expect(await inventory.readAvailability(['prod-1'])).toEqual([{ productId: 'prod-1', state: 'available', available: 400 }]);

      // Buyer cart allows quantity 200 (> static fixture stock 150).
      const updatedCart = await withCheckoutTransaction(async () => {
        const cart = await getMockCartForUser('buyer-restock-check');
        return addProductsToMockCart(cart, [{ id: 'prod-1', stock: 200 }]);
      });
      expect(updatedCart.products[0]).toMatchObject({ id: 'prod-1', stock: 200 });

      // Existing backorder reservation, static Catalog prices, and frozen Orders remain untouched.
      const backorderRow = await database.query<{ items_json: string; status: string }>(
        'SELECT items_json, status FROM checkout_reservations WHERE id = $1',
        [backorderHold.reservation.id],
      );
      expect(backorderRow[0]?.status).toBe('active');
      expect(JSON.parse(backorderRow[0]!.items_json)).toEqual([{ productId: 'prod-1', immediateQuantity: 0, backorderQuantity: 4 }]);
      expect(await database.query('SELECT * FROM checkout_orders WHERE id = $1', ['ord-frozen-1'])).toEqual(ordersBefore);
      expect(await catalog.quoteItems({ items: [{ productId: 'prod-1', quantity: 1 }] })).toEqual({
        ...quoteBefore,
        quote: quoteBefore.kind === 'quoted' ? { ...quoteBefore.quote, quotedAt: expect.any(Date) } : quoteBefore,
      });
    });
  });
});
