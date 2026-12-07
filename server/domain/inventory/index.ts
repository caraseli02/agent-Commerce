import { createHash, randomUUID } from 'node:crypto';
import { mockProducts } from '~~/server/utils/mockProducts';
import { isInventoryQuantity, MAX_INVENTORY_QUANTITY, resolveInventoryProduct } from './identity.mjs';
import { getCheckoutDatabase, withCheckoutTransaction } from '~~/server/infrastructure/checkout-database';
import type { InventoryMovement, InventoryMovementKind, ProductAvailability, ProductStockLevel } from '~~/types/inventory';

export type ReservationItem = Readonly<{
  productId: string;
  immediateQuantity: number;
  backorderQuantity: number;
}>;

export type InventoryReservation = Readonly<{
  id: string;
  reservationKey: string;
  items: readonly ReservationItem[];
  expiresAt: Date;
  status: 'active' | 'committed' | 'released' | 'expired';
}>;

export type ReserveInventoryResult =
  | { kind: 'created'; reservation: InventoryReservation }
  | { kind: 'existing'; reservation: InventoryReservation }
  | { kind: 'conflict' }
  | { kind: 'unavailable'; productId: string; requested: number; available: number };

export type CommitReservationResult =
  { kind: 'committed' } | { kind: 'already-committed' } | { kind: 'expired' } | { kind: 'released' } | { kind: 'not-found' };

export type ReleaseReservationResult =
  { kind: 'released' } | { kind: 'already-released' } | { kind: 'committed' } | { kind: 'expired' } | { kind: 'not-found' };

export type ReestablishReservationResult =
  | { kind: 'ready'; reservation: InventoryReservation }
  | { kind: 'unavailable'; productId: string; requested: number; available: number }
  | { kind: 'recovery-required' };

type ReservationRow = {
  id: string;
  reservation_key: string;
  fingerprint: string;
  items_json: string;
  expires_at: string;
  status: InventoryReservation['status'];
};

type InventoryRow = {
  product_id: string;
  on_hand: number;
  reserved: number;
};

// Normalize only new intent. Historical reservation identities are validated, never rewritten.
const normalizeItems = (items: readonly ReservationItem[], historical = false): ReservationItem[] => {
  if (!Array.isArray(items) || !items.length) throw new Error('Inventory requires nonempty reservation items.');
  const normalized = new Map<string, ReservationItem>();
  for (const item of items) {
    const product = resolveInventoryProduct(item?.productId);
    if (!product || (historical && product._id !== item.productId))
      throw new Error(`Inventory reconciliation required for reservation identity ${item?.productId}.`);
    if (
      !isInventoryQuantity(item.immediateQuantity) ||
      !isInventoryQuantity(item.backorderQuantity) ||
      !isInventoryQuantity(item.immediateQuantity + item.backorderQuantity) ||
      item.immediateQuantity + item.backorderQuantity === 0
    )
      throw new Error(`Invalid Inventory quantities for ${item.productId}. Expected nonnegative integers with a positive total.`);
    const previous = normalized.get(product._id);
    if (historical && previous) throw new Error(`Duplicate historical Inventory identity ${product._id}; reconciliation required.`);
    const immediateQuantity = (previous?.immediateQuantity ?? 0) + item.immediateQuantity;
    const backorderQuantity = (previous?.backorderQuantity ?? 0) + item.backorderQuantity;
    if (!isInventoryQuantity(immediateQuantity + backorderQuantity)) throw new Error('Inventory quantity overflow.');
    normalized.set(product._id, { productId: product._id, immediateQuantity, backorderQuantity });
  }
  return [...normalized.values()].sort((a, b) => a.productId.localeCompare(b.productId));
};
const storedItems = (json: string) => normalizeItems(JSON.parse(json) as ReservationItem[], true);

const fingerprintItems = (items: readonly ReservationItem[]) =>
  JSON.stringify(
    [...items]
      .sort((a, b) => a.productId.localeCompare(b.productId))
      .map((item) => [item.productId, item.immediateQuantity, item.backorderQuantity]),
  );

const toPublicReservation = (row: ReservationRow): InventoryReservation => ({
  id: row.id,
  reservationKey: row.reservation_key,
  items: storedItems(row.items_json),
  expiresAt: new Date(row.expires_at),
  status: row.status,
});

const readReservation = async (column: 'id' | 'reservation_key', value: string) => {
  const database = await getCheckoutDatabase();
  const rows = await database.query<ReservationRow>(
    `SELECT id, reservation_key, fingerprint, items_json, expires_at, status
       FROM checkout_reservations WHERE ${column} = $1 FOR UPDATE`,
    [value],
  );
  return rows[0] || null;
};

const changeReservedQuantity = async (items: readonly ReservationItem[], direction: 1 | -1) => {
  const database = await getCheckoutDatabase();
  for (const item of items) {
    if (!isInventoryQuantity(item.immediateQuantity) || (direction !== 1 && direction !== -1))
      throw new Error('Invalid Inventory counter delta.');
    const changed = await database.execute(
      `UPDATE checkout_inventory
          SET reserved = reserved + $1
        WHERE product_id = $2 AND reserved::bigint + $1 BETWEEN 0 AND 2147483647`,
      [direction * item.immediateQuantity, item.productId],
    );
    if (changed !== 1) throw new Error(`Inventory reconciliation required for reserved counter ${item.productId}.`);
  }
};

const expireIfNeeded = async (row: ReservationRow) => {
  if (row.status !== 'active' || new Date(row.expires_at).getTime() > Date.now()) return row;

  const items = storedItems(row.items_json);
  await changeReservedQuantity(items, -1);
  const database = await getCheckoutDatabase();
  await database.execute("UPDATE checkout_reservations SET status = 'expired' WHERE id = $1", [row.id]);
  row.status = 'expired';
  return row;
};

const readInventoryRow = async (productId: string) => {
  const database = await getCheckoutDatabase();
  const rows = await database.query<InventoryRow>(
    'SELECT product_id, on_hand, reserved FROM checkout_inventory WHERE product_id = $1 FOR UPDATE',
    [productId],
  );
  const row = rows[0];
  if (row && (!isInventoryQuantity(row.on_hand) || !isInventoryQuantity(row.reserved)))
    throw new Error(`Inventory reconciliation required for invalid balances on ${productId}.`);
  return row;
};

const immediateQuantityOf = (rows: readonly { items_json: string }[], productId: string) =>
  rows
    .flatMap((row) => storedItems(row.items_json))
    .filter((item) => item.productId === productId)
    .reduce((total, item) => total + item.immediateQuantity, 0);

// `reserved` gives an expired reservation's units back only when that reservation is read again
// (expireIfNeeded), and an abandoned checkout is never read again. Availability therefore adds back
// the units of `active` reservations that have already expired. Call it after readInventoryRow
// has locked the row; it reads the reservations without locking them.
const availableQuantity = async (row: InventoryRow | undefined) => {
  if (!row) return 0;
  const database = await getCheckoutDatabase();
  const expired = await database.query<{ items_json: string }>(
    `SELECT items_json FROM checkout_reservations
      WHERE status = 'active'
        AND expires_at::timestamptz <= $1::timestamptz
        AND items_json::jsonb @> $2::jsonb`,
    [new Date().toISOString(), JSON.stringify([{ productId: row.product_id }])],
  );
  const held = Number(row.reserved || 0) - immediateQuantityOf(expired, row.product_id);
  return Math.max(0, Number(row.on_hand || 0) - held);
};

export type { InventoryMovement, InventoryMovementKind, ProductAvailability, ProductStockLevel };

export { MAX_INVENTORY_QUANTITY };

export const MAX_AVAILABILITY_BATCH = 50;
export const INVENTORY_MOVEMENT_REASON_MIN = 3;
export const INVENTORY_MOVEMENT_REASON_MAX = 200;
export const INVENTORY_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,127}$/;

export const isCanonicalInventoryProductId = (productId: unknown): productId is string =>
  typeof productId === 'string' && resolveInventoryProduct(productId)?._id === productId;

export type AdjustStockInput = Readonly<{
  productId: string;
  delta: number;
  reason: string;
  idempotencyKey: string;
  actorId: string;
}>;

export type AdjustStockResult =
  | { kind: 'applied'; movement: InventoryMovement; stock: ProductStockLevel }
  | { kind: 'replayed'; movement: InventoryMovement; stock: ProductStockLevel }
  | { kind: 'conflict' }
  | { kind: 'rejected'; code: 'below_zero' | 'below_held' | 'overflow'; onHand: number; effectiveHeld: number; requestedDelta: number };

export class InventoryAdjustmentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InventoryAdjustmentValidationError';
  }
}

type StockBalance = Readonly<{ onHand: number; effectiveHeld: number; available: number }>;

// The one stock statement. It never writes: expired `active` holds are subtracted from `reserved`
// the same way availableQuantity does, without materializing them, and a product with no counter
// row has no balance rather than one bootstrapped or read from fixture stock. Counters and holds
// come from one statement, so both belong to the same snapshot; buyer availability and operator
// stock levels are projections of that snapshot.
const readBalances = async (productIds: readonly string[]) => {
  const ids = [...new Set(productIds)];
  if (ids.length > MAX_AVAILABILITY_BATCH) throw new RangeError(`At most ${MAX_AVAILABILITY_BATCH} products per availability read.`);
  // Only canonical IDs are read; a code alias or unknown ID has no balance.
  const canonical = ids.filter((id) => resolveInventoryProduct(id)?._id === id);
  const balances = new Map<string, StockBalance>();
  if (canonical.length) {
    const database = await getCheckoutDatabase();
    const rows = await database.query<{ product_id: string; on_hand: number; reserved: number; expired_held: string | number }>(
      `SELECT inventory.product_id, inventory.on_hand, inventory.reserved,
              COALESCE((
                SELECT SUM((item->>'immediateQuantity')::bigint)
                  FROM checkout_reservations reservation,
                       jsonb_array_elements(reservation.items_json::jsonb) item
                 WHERE reservation.status = 'active'
                   AND reservation.expires_at::timestamptz <= $2::timestamptz
                   AND item->>'productId' = inventory.product_id
              ), 0) AS expired_held
         FROM checkout_inventory inventory
        WHERE inventory.product_id IN (SELECT jsonb_array_elements_text($1::jsonb))`,
      [JSON.stringify(canonical), new Date().toISOString()],
    );
    for (const row of rows) {
      const expiredHeld = Number(row.expired_held);
      if (!isInventoryQuantity(row.on_hand) || !isInventoryQuantity(row.reserved) || !isInventoryQuantity(expiredHeld)) continue;
      const effectiveHeld = Math.max(0, row.reserved - expiredHeld);
      balances.set(row.product_id, { onHand: row.on_hand, effectiveHeld, available: Math.max(0, row.on_hand - effectiveHeld) });
    }
  }
  return { ids, balances };
};

// Buyer-facing stock read: a product without a balance is unavailable.
const readAvailability = async (productIds: readonly string[]): Promise<ProductAvailability[]> => {
  const { ids, balances } = await readBalances(productIds);
  return ids.map((productId) => {
    const balance = balances.get(productId);
    return balance ? { productId, state: 'available', available: balance.available } : { productId, state: 'unavailable' };
  });
};

// Operator stock read: the same statement with on-hand and effective held quantities.
const readStockLevels = async (productIds: readonly string[]): Promise<ProductStockLevel[]> => {
  const { ids, balances } = await readBalances(productIds);
  return ids.map((productId) => {
    const balance = balances.get(productId);
    return balance ? { productId, state: 'tracked', ...balance } : { productId, state: 'untracked' };
  });
};

export type ReservedDrift = Readonly<{ productId: string; reserved: number; activeReserved: number }>;

// Drift check: `reserved` must equal the immediate units of all `active` reservations, including
// expired ones that expireIfNeeded has not released yet. Any product listed here has a counter
// that no longer matches its reservations. Counters and reservations are read in one statement so
// both come from the same snapshot; a checkout committing between two reads would look like drift.
const findReservedDrift = async (): Promise<ReservedDrift[]> => {
  const database = await getCheckoutDatabase();
  const rows = await database.query<{ product_id: string; reserved: number; active_reserved: number }>(
    `SELECT inventory.product_id, inventory.reserved,
            COALESCE((
              SELECT SUM((item->>'immediateQuantity')::int)
                FROM checkout_reservations reservation,
                     jsonb_array_elements(reservation.items_json::jsonb) item
               WHERE reservation.status = 'active'
                 AND item->>'productId' = inventory.product_id
            ), 0) AS active_reserved
       FROM checkout_inventory inventory
      ORDER BY inventory.product_id`,
  );
  return rows
    .map((row) => ({
      productId: row.product_id,
      reserved: Number(row.reserved),
      activeReserved: Number(row.active_reserved),
    }))
    .filter((row) => row.reserved !== row.activeReserved);
};

const reserve = async (input: {
  reservationKey: string;
  items: readonly ReservationItem[];
  expiresAt: Date;
}): Promise<ReserveInventoryResult> => {
  for (const item of input.items) {
    if (!resolveInventoryProduct(item?.productId))
      return { kind: 'unavailable', productId: item?.productId, requested: item?.immediateQuantity, available: 0 };
  }
  input = { ...input, items: normalizeItems(input.items) };
  const fingerprint = fingerprintItems(input.items);
  const existing = await readReservation('reservation_key', input.reservationKey);

  if (existing) {
    await expireIfNeeded(existing);
    if (existing.fingerprint !== fingerprint) return { kind: 'conflict' };
    return { kind: 'existing', reservation: toPublicReservation(existing) };
  }

  if (!Number.isFinite(input.expiresAt.getTime()) || input.expiresAt.getTime() <= Date.now())
    throw new Error('Inventory reservation expiry must be in the future.');
  for (const item of input.items) {
    const row = await readInventoryRow(item.productId);
    const available = await availableQuantity(row);
    if (!row || item.immediateQuantity > available) {
      return {
        kind: 'unavailable',
        productId: item.productId,
        requested: item.immediateQuantity,
        available,
      };
    }
  }

  const reservation: InventoryReservation = {
    id: `res-${randomUUID()}`,
    reservationKey: input.reservationKey,
    items: input.items.map((item) => ({ ...item })),
    expiresAt: new Date(input.expiresAt),
    status: 'active',
  };
  const database = await getCheckoutDatabase();
  await database.execute(
    `INSERT INTO checkout_reservations (id, reservation_key, fingerprint, items_json, expires_at, status)
     VALUES ($1, $2, $3, $4, $5, 'active')`,
    [reservation.id, reservation.reservationKey, fingerprint, JSON.stringify(reservation.items), reservation.expiresAt.toISOString()],
  );
  await changeReservedQuantity(reservation.items, 1);

  return { kind: 'created', reservation };
};

const reestablishReservation = async (reservationId: string, expiresAt: Date): Promise<ReestablishReservationResult> => {
  const previous = await readReservation('id', reservationId);
  if (!previous) return { kind: 'recovery-required' };
  await expireIfNeeded(previous);
  if (previous.status === 'active') return { kind: 'ready', reservation: toPublicReservation(previous) };
  if (previous.status !== 'expired') return { kind: 'recovery-required' };

  const next = await reserve({
    reservationKey: `${previous.reservation_key}:after:${previous.id}`,
    items: storedItems(previous.items_json),
    expiresAt,
  });
  if (next.kind === 'unavailable') return next;
  if (next.kind === 'conflict' || next.reservation.status !== 'active') return { kind: 'recovery-required' };
  return { kind: 'ready', reservation: next.reservation };
};

const isReservationActive = async (reservationId: string): Promise<boolean> => {
  const row = await readReservation('id', reservationId);
  if (!row) return false;
  if (row.status === 'active') storedItems(row.items_json);
  await expireIfNeeded(row);
  return row.status === 'active';
};

const commit = async (reservationId: string): Promise<CommitReservationResult> => {
  const row = await readReservation('id', reservationId);
  if (!row) return { kind: 'not-found' };
  await expireIfNeeded(row);
  if (row.status === 'committed') return { kind: 'already-committed' };
  if (row.status === 'expired') return { kind: 'expired' };
  if (row.status === 'released') return { kind: 'released' };

  const items = storedItems(row.items_json);
  const database = await getCheckoutDatabase();
  for (const item of items) {
    const changed = await database.execute(
      `UPDATE checkout_inventory
          SET reserved = reserved - $1, on_hand = on_hand - $2
        WHERE product_id = $3 AND reserved >= $1 AND on_hand >= $2`,
      [item.immediateQuantity, item.immediateQuantity, item.productId],
    );
    if (changed !== 1) throw new Error(`Inventory reconciliation required for commit counters ${item.productId}.`);
  }
  await database.execute("UPDATE checkout_reservations SET status = 'committed' WHERE id = $1", [reservationId]);
  return { kind: 'committed' };
};

const release = async (reservationId: string): Promise<ReleaseReservationResult> => {
  const row = await readReservation('id', reservationId);
  if (!row) return { kind: 'not-found' };
  await expireIfNeeded(row);
  if (row.status === 'released') return { kind: 'already-released' };
  if (row.status === 'committed') return { kind: 'committed' };
  if (row.status === 'expired') return { kind: 'expired' };

  const items = storedItems(row.items_json);
  await changeReservedQuantity(items, -1);
  const database = await getCheckoutDatabase();
  await database.execute("UPDATE checkout_reservations SET status = 'released' WHERE id = $1", [reservationId]);
  return { kind: 'released' };
};

export type RecoverPaidInventoryResult =
  { kind: 'allocated' | 'backordered'; reservation: InventoryReservation } | { kind: 'unavailable' } | { kind: 'retry' };

// Inventory owns the demo backorder policy. An absent/unknown frozen buyer
// choice never grants permission to turn immediate quantities into backorders.
const recoverPaidReservation = async (input: {
  reservationId: string;
  reservationKey: string;
  items: readonly ReservationItem[];
  backorderShippingTypeId?: string;
}): Promise<RecoverPaidInventoryResult> => {
  try {
    if (input.items.every((item) => resolveInventoryProduct(item?.productId))) input = { ...input, items: normalizeItems(input.items) };
  } catch {
    return { kind: 'retry' };
  }
  const previous = await readReservation('id', input.reservationId);
  if (!previous) return { kind: 'retry' };
  if (previous.reservation_key !== input.reservationKey && !previous.reservation_key.startsWith(`${input.reservationKey}:after:`))
    return { kind: 'retry' };
  let previousItems: ReservationItem[];
  try {
    previousItems = JSON.parse(previous.items_json) as ReservationItem[];
    if (!Array.isArray(previousItems) || fingerprintItems(previousItems) !== fingerprintItems(input.items)) return { kind: 'retry' };
    // Preserve the existing unsupported-product compensation decision without creating stock.
    // Corrupt quantities/aliases still require reconciliation and cannot authorize allocation.
    if (
      previousItems.some(
        (item) =>
          !isInventoryQuantity(item?.immediateQuantity) ||
          !isInventoryQuantity(item?.backorderQuantity) ||
          !isInventoryQuantity(item.immediateQuantity + item.backorderQuantity) ||
          item.immediateQuantity + item.backorderQuantity === 0,
      )
    )
      return { kind: 'retry' };
    if (previousItems.some((item) => !resolveInventoryProduct(item.productId)))
      return previous.status === 'expired' || previous.status === 'released' ? { kind: 'unavailable' } : { kind: 'retry' };
    storedItems(previous.items_json);
    input = { ...input, items: normalizeItems(input.items) };
  } catch {
    return { kind: 'retry' };
  }
  await expireIfNeeded(previous);
  if (previous.status !== 'expired' && previous.status !== 'released') return { kind: 'retry' };

  const plan: ReservationItem[] = [];
  for (const item of [...input.items].sort((a, b) => a.productId.localeCompare(b.productId))) {
    const row = await readInventoryRow(item.productId);
    if (!row) return { kind: 'unavailable' };
    const quantity = item.immediateQuantity + item.backorderQuantity;
    const immediateQuantity = Math.min(quantity, await availableQuantity(row));
    plan.push({ productId: item.productId, immediateQuantity, backorderQuantity: quantity - immediateQuantity });
  }
  const backordered = plan.some((item) => item.backorderQuantity > 0);
  if (
    backordered &&
    (input.backorderShippingTypeId !== 'back-001' ||
      plan.some(
        (item) =>
          item.backorderQuantity > 0 &&
          !mockProducts.some((product) => product.active && (product._id === item.productId || product.code === item.productId)),
      ))
  )
    return { kind: 'unavailable' };

  const reserved = await reserve({
    reservationKey: `${previous.reservation_key}:late-paid:${previous.id}`,
    items: plan,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000),
  });
  if (reserved.kind !== 'created' && reserved.kind !== 'existing') throw new Error('The locked paid Inventory plan could not be reserved.');
  const committed = await commit(reserved.reservation.id);
  if (committed.kind !== 'committed' && committed.kind !== 'already-committed')
    throw new Error('The paid Inventory plan could not be committed.');
  return { kind: backordered ? 'backordered' : 'allocated', reservation: { ...reserved.reservation, status: 'committed' } };
};

type MovementRow = {
  id: string;
  product_id: string;
  kind: InventoryMovementKind;
  delta: number;
  reason: string;
  actor_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  on_hand_before: number;
  on_hand_after: number;
  created_at: Date | string;
};

const toPublicMovement = (row: MovementRow): InventoryMovement => ({
  id: row.id,
  productId: row.product_id,
  kind: row.kind,
  delta: Number(row.delta),
  reason: row.reason,
  actorId: row.actor_id,
  idempotencyKey: row.idempotency_key,
  onHandBefore: Number(row.on_hand_before),
  onHandAfter: Number(row.on_hand_after),
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString(),
});

const validateAdjustmentInput = (input: AdjustStockInput) => {
  if (!isCanonicalInventoryProductId(input?.productId)) {
    throw new InventoryAdjustmentValidationError('Adjustment requires a canonical known product ID.');
  }
  if (typeof input.delta !== 'number' || !Number.isSafeInteger(input.delta) || input.delta === 0) {
    throw new InventoryAdjustmentValidationError('Adjustment delta must be a nonzero safe integer.');
  }
  if (Math.abs(input.delta) > MAX_INVENTORY_QUANTITY) {
    throw new InventoryAdjustmentValidationError(`Adjustment delta must stay within ±${MAX_INVENTORY_QUANTITY}.`);
  }
  if (typeof input.reason !== 'string') {
    throw new InventoryAdjustmentValidationError('Adjustment reason is required.');
  }
  const reason = input.reason.trim();
  if (reason.length < INVENTORY_MOVEMENT_REASON_MIN || reason.length > INVENTORY_MOVEMENT_REASON_MAX || !/[\p{L}\p{N}]/u.test(reason)) {
    throw new InventoryAdjustmentValidationError(
      `Adjustment reason must be ${INVENTORY_MOVEMENT_REASON_MIN} to ${INVENTORY_MOVEMENT_REASON_MAX} characters with meaningful text.`,
    );
  }
  if (typeof input.idempotencyKey !== 'string' || !INVENTORY_IDEMPOTENCY_KEY_PATTERN.test(input.idempotencyKey)) {
    throw new InventoryAdjustmentValidationError('Adjustment requires a valid idempotency key.');
  }
  if (typeof input.actorId !== 'string') {
    throw new InventoryAdjustmentValidationError('Adjustment requires an authenticated actor identity.');
  }
  const actorId = input.actorId.trim();
  if (actorId.length < 1 || actorId.length > 120) {
    throw new InventoryAdjustmentValidationError('Adjustment requires a valid actor identity.');
  }

  return {
    productId: input.productId,
    delta: input.delta,
    kind: (input.delta > 0 ? 'receipt' : 'correction') as InventoryMovementKind,
    reason,
    idempotencyKey: input.idempotencyKey,
    actorId,
  };
};

const buildAdjustmentFingerprint = (input: ReturnType<typeof validateAdjustmentInput>) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        actorId: input.actorId,
        productId: input.productId,
        delta: input.delta,
        reason: input.reason,
      }),
    )
    .digest('hex');

const readMovementByIdempotencyKey = async (idempotencyKey: string) => {
  const database = await getCheckoutDatabase();
  const rows = await database.query<MovementRow>(
    `SELECT id, product_id, kind, delta, reason, actor_id, idempotency_key,
            request_fingerprint, on_hand_before, on_hand_after, created_at
       FROM inventory_movements
      WHERE idempotency_key = $1`,
    [idempotencyKey],
  );
  return rows[0] || null;
};

const runAdjustStock = async (validated: ReturnType<typeof validateAdjustmentInput>, fingerprint: string): Promise<AdjustStockResult> => {
  const existing = await readMovementByIdempotencyKey(validated.idempotencyKey);
  if (existing) {
    if (existing.request_fingerprint !== fingerprint) {
      return { kind: 'conflict' };
    }
    const [stock] = await readStockLevels([existing.product_id]);
    return {
      kind: 'replayed',
      movement: toPublicMovement(existing),
      stock: stock ?? { productId: existing.product_id, state: 'untracked' },
    };
  }

  const database = await getCheckoutDatabase();
  let row = await readInventoryRow(validated.productId);
  if (!row) {
    if (validated.delta < 0) {
      return {
        kind: 'rejected',
        code: 'below_zero',
        onHand: 0,
        effectiveHeld: 0,
        requestedDelta: validated.delta,
      };
    }

    // Track a previously untracked canonical product inside this transaction; DO UPDATE forces
    // a 40001 serialization retry if a concurrent first-time receipt inserted it first.
    await database.execute(
      `INSERT INTO checkout_inventory (product_id, on_hand, reserved)
       VALUES ($1, 0, 0)
       ON CONFLICT (product_id) DO UPDATE SET on_hand = checkout_inventory.on_hand`,
      [validated.productId],
    );
    row = await readInventoryRow(validated.productId);
    if (!row) {
      throw new Error(`Inventory reconciliation required for missing counter ${validated.productId}.`);
    }
  }

  // Reuse #844's snapshot calculation after acquiring the FOR UPDATE row lock so unexpired
  // holds are honored without double-subtracting expired active reservations.
  const [level] = await readStockLevels([validated.productId]);
  if (!level || level.state !== 'tracked') {
    throw new Error(`Inventory reconciliation required for invalid balance state on ${validated.productId}.`);
  }

  const onHandBefore = level.onHand;
  const effectiveHeld = level.effectiveHeld;
  const onHandAfter = onHandBefore + validated.delta;

  if (onHandAfter > MAX_INVENTORY_QUANTITY) {
    return { kind: 'rejected', code: 'overflow', onHand: onHandBefore, effectiveHeld, requestedDelta: validated.delta };
  }
  if (onHandAfter < 0) {
    return { kind: 'rejected', code: 'below_zero', onHand: onHandBefore, effectiveHeld, requestedDelta: validated.delta };
  }
  if (validated.delta < 0 && onHandAfter < effectiveHeld) {
    return { kind: 'rejected', code: 'below_held', onHand: onHandBefore, effectiveHeld, requestedDelta: validated.delta };
  }

  const updated = await database.execute(
    `UPDATE checkout_inventory
        SET on_hand = $1
      WHERE product_id = $2
        AND on_hand = $3
        AND on_hand::bigint + $4 = $1`,
    [onHandAfter, validated.productId, onHandBefore, validated.delta],
  );
  if (updated !== 1) {
    throw new Error(`Inventory reconciliation required for counter update on ${validated.productId}.`);
  }

  const inserted = await database.query<MovementRow>(
    `INSERT INTO inventory_movements (
       id, product_id, kind, delta, reason, actor_id, idempotency_key,
       request_fingerprint, on_hand_before, on_hand_after
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, product_id, kind, delta, reason, actor_id, idempotency_key,
               request_fingerprint, on_hand_before, on_hand_after, created_at`,
    [
      `mov-${randomUUID()}`,
      validated.productId,
      validated.kind,
      validated.delta,
      validated.reason,
      validated.actorId,
      validated.idempotencyKey,
      fingerprint,
      onHandBefore,
      onHandAfter,
    ],
  );
  const movementRow = inserted[0];
  if (!movementRow) {
    throw new Error(`Inventory movement could not be persisted for ${validated.productId}.`);
  }

  return {
    kind: 'applied',
    movement: toPublicMovement(movementRow),
    stock: {
      productId: validated.productId,
      state: 'tracked',
      onHand: onHandAfter,
      effectiveHeld,
      available: Math.max(0, onHandAfter - effectiveHeld),
    },
  };
};

const isIdempotencyKeyConflict = (error: unknown) => {
  const pgError = error as { code?: unknown; constraint?: unknown };
  return pgError?.code === '23505' && pgError?.constraint === 'inventory_movements_idempotency_key_key';
};

const adjustStock = async (input: AdjustStockInput): Promise<AdjustStockResult> => {
  const validated = validateAdjustmentInput(input);
  const fingerprint = buildAdjustmentFingerprint(validated);

  // If concurrent identical-key writers slip past the initial lookup on an untracked product,
  // rollback and retry once more with a fresh snapshot so the winning movement replays cleanly.
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      return await withCheckoutTransaction(() => runAdjustStock(validated, fingerprint));
    } catch (error) {
      if (attempt < 5 && isIdempotencyKeyConflict(error)) {
        continue;
      }
      throw error;
    }
  }

  throw new Error('Inventory adjustment idempotency retry limit exceeded.');
};

export const inventory = {
  reserve: (input: Parameters<typeof reserve>[0]) => withCheckoutTransaction(() => reserve(input)),
  reestablishReservation: (reservationId: string, expiresAt: Date) =>
    withCheckoutTransaction(() => reestablishReservation(reservationId, expiresAt)),
  isReservationActive: (reservationId: string) => withCheckoutTransaction(() => isReservationActive(reservationId)),
  commit: (reservationId: string) => withCheckoutTransaction(() => commit(reservationId)),
  release: (reservationId: string) => withCheckoutTransaction(() => release(reservationId)),
  recoverPaidReservation: (input: Parameters<typeof recoverPaidReservation>[0]) =>
    withCheckoutTransaction(() => recoverPaidReservation(input)),
  adjustStock,
  readAvailability,
  readStockLevels,
  findReservedDrift,
};
