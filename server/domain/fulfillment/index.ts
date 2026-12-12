import { createHash, randomUUID } from 'node:crypto';
import { getCheckoutDatabase, isInsideCheckoutTransaction, withCheckoutTransaction } from '~~/server/infrastructure/checkout-database';
import { isSampleOrderRequestKey, orders } from '~~/server/domain/orders';
import {
  allowedFulfillmentTransitions,
  parseFulfillmentState,
  type FulfillmentAttentionState,
  type FulfillmentEventType,
  type FulfillmentIneligibleReason,
  type FulfillmentState,
  type FulfillmentTrackingInput,
  type OperatorFulfillmentMutationResult,
  type OperatorFulfillmentView,
  type OrderFulfillmentEvent,
  type OrderFulfillmentSnapshot,
} from './contracts';
import { emptyFulfillmentAttention, readSingleOrderAttention, toIsoTimestamp } from './read-model';

export * from './contracts';
export { readFulfillmentProjections, resolveProjectedOrderStatus, toOrderFulfillmentSummary } from './read-model';

type FulfillmentRow = {
  order_id: string;
  state: unknown;
  version: number;
  tracking_provider: string | null;
  tracking_number: string | null;
  shipment_reference: string | null;
  updated_by: string;
  updated_at: unknown;
};

type FulfillmentEventRow = {
  id: string;
  order_id: string;
  event_type: FulfillmentEventType;
  from_state: unknown;
  to_state: unknown;
  version: number;
  actor_id: string;
  idempotency_key: string | null;
  request_fingerprint: string;
  tracking_provider: string | null;
  tracking_number: string | null;
  shipment_reference: string | null;
  note: string | null;
  attention_signal_at: unknown;
  created_at: unknown;
};

class IdempotencyRaceError extends Error {
  constructor() {
    super('Concurrent idempotency key race triggered rollback.');
  }
}

export class FulfillmentInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FulfillmentInputError';
  }
}

export type GetOperatorFulfillmentResult = Readonly<{ kind: 'not-found' }> | Readonly<{ kind: 'ok'; view: OperatorFulfillmentView }>;

export type TransitionFulfillmentInput = Readonly<{
  orderId: string;
  to: FulfillmentState;
  expectedVersion: number;
  idempotencyKey: string;
  actorId: string;
  tracking?: FulfillmentTrackingInput;
}>;

export type ResolveAttentionInput = Readonly<{
  orderId: string;
  expectedVersion: number;
  idempotencyKey: string;
  actorId: string;
  note?: string | null;
}>;

export type FulfillmentMutationOutcome =
  | Readonly<{ kind: 'transitioned' | 'replayed' | 'resolved'; data: OperatorFulfillmentMutationResult }>
  | Readonly<{ kind: 'not-found' }>
  | Readonly<{ kind: 'ineligible'; reason: FulfillmentIneligibleReason; message: string }>
  | Readonly<{ kind: 'version-conflict'; currentVersion: number; currentState: FulfillmentState; message: string }>
  | Readonly<{ kind: 'idempotency-conflict'; message: string }>
  | Readonly<{ kind: 'invalid-transition'; fromState: FulfillmentState | null; toState: FulfillmentState; message: string }>
  | Readonly<{ kind: 'tracking-required'; message: string }>
  | Readonly<{ kind: 'no-attention-needed'; message: string }>;

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const MAX_ACTOR_ID_LENGTH = 120;
const MAX_PROVIDER_LENGTH = 80;
const MAX_TRACKING_NUMBER_LENGTH = 120;
const MAX_SHIPMENT_REF_LENGTH = 120;
const MAX_NOTE_LENGTH = 500;

const requireNonEmptyBounded = (value: unknown, field: string, maxLength: number): string => {
  if (typeof value !== 'string') throw new FulfillmentInputError(`${field} must be a string.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new FulfillmentInputError(`${field} must be between 1 and ${maxLength} characters.`);
  }
  return trimmed;
};

const normalizeOptionalField = (value: string | null | undefined, field: string, maxLength: number): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new FulfillmentInputError(`${field} must be a string or null.`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) throw new FulfillmentInputError(`${field} must be at most ${maxLength} characters.`);
  return trimmed || null;
};

const normalizeTrackingInput = (tracking?: FulfillmentTrackingInput) => ({
  trackingProvider: normalizeOptionalField(tracking?.trackingProvider, 'trackingProvider', MAX_PROVIDER_LENGTH),
  trackingNumber: normalizeOptionalField(tracking?.trackingNumber, 'trackingNumber', MAX_TRACKING_NUMBER_LENGTH),
  shipmentReference: normalizeOptionalField(tracking?.shipmentReference, 'shipmentReference', MAX_SHIPMENT_REF_LENGTH),
});

const fingerprintRequest = (payload: Record<string, unknown>): string => createHash('sha256').update(JSON.stringify(payload)).digest('hex');

const toSnapshot = (row: FulfillmentRow): OrderFulfillmentSnapshot => {
  const state = parseFulfillmentState(row.state);
  if (!state) throw new Error(`Corrupt order_fulfillment state on ${row.order_id}.`);
  return {
    orderId: row.order_id,
    state,
    version: Number(row.version),
    trackingProvider: row.tracking_provider,
    trackingNumber: row.tracking_number,
    shipmentReference: row.shipment_reference,
    updatedBy: row.updated_by,
    updatedAt: toIsoTimestamp(row.updated_at) ?? new Date(0).toISOString(),
  };
};

const toEvent = (row: FulfillmentEventRow): OrderFulfillmentEvent => {
  const toState = parseFulfillmentState(row.to_state);
  const fromState = row.from_state === null ? null : parseFulfillmentState(row.from_state);
  if (!toState || (row.from_state !== null && !fromState)) {
    throw new Error(`Corrupt order_fulfillment_events state on ${row.id}.`);
  }
  return {
    id: row.id,
    orderId: row.order_id,
    eventType: row.event_type,
    fromState,
    toState,
    version: Number(row.version),
    actorId: row.actor_id,
    idempotencyKey: row.idempotency_key,
    trackingProvider: row.tracking_provider,
    trackingNumber: row.tracking_number,
    shipmentReference: row.shipment_reference,
    note: row.note,
    createdAt: toIsoTimestamp(row.created_at) ?? new Date(0).toISOString(),
  };
};

const ineligibleReasonMessage = (reason: FulfillmentIneligibleReason): string => {
  switch (reason) {
    case 'sample-order':
      return 'Demo sample orders cannot be fulfilled.';
    case 'unpaid':
    case 'payment-not-paid':
      return 'Order payment must be durably confirmed before fulfillment.';
    case 'on-hold':
      return 'Orders placed on hold cannot be fulfilled.';
    case 'canceled':
      return 'Canceled orders cannot be fulfilled.';
    case 'invalid-order':
      return 'Order state is invalid for fulfillment.';
  }
};

const readOrderEvents = async (orderId: string): Promise<OrderFulfillmentEvent[]> => {
  const database = await getCheckoutDatabase();
  const rows = await database.query<FulfillmentEventRow>(
    'SELECT * FROM order_fulfillment_events WHERE order_id = $1 ORDER BY version ASC',
    [orderId],
  );
  return rows.map(toEvent);
};

const insertInitialProcessingRow = async (orderId: string, actorId: string, timestampIso: string): Promise<FulfillmentRow> => {
  const database = await getCheckoutDatabase();
  await database.execute(
    `INSERT INTO order_fulfillment (
       order_id, state, version, tracking_provider, tracking_number, shipment_reference, updated_by, updated_at
     ) VALUES ($1, 'Processing', 1, NULL, NULL, NULL, $2, $3::timestamptz)
     ON CONFLICT (order_id) DO NOTHING`,
    [orderId, actorId, timestampIso],
  );
  await database.execute(
    `INSERT INTO order_fulfillment_events (
       id, order_id, event_type, from_state, to_state, version, actor_id, idempotency_key, request_fingerprint, created_at
     ) VALUES ($1, $2, 'initialized', NULL, 'Processing', 1, $3, NULL, 'init', $4::timestamptz)
     ON CONFLICT (order_id) WHERE event_type = 'initialized' DO NOTHING`,
    [`ful-evt-${randomUUID()}`, orderId, actorId, timestampIso],
  );
  const [row] = await database.query<FulfillmentRow>('SELECT * FROM order_fulfillment WHERE order_id = $1 FOR UPDATE', [orderId]);
  if (!row) throw new Error(`Failed to initialize fulfillment row for order ${orderId}.`);
  return row;
};

const buildOperatorView = async (input: {
  orderId: string;
  eligible: boolean;
  ineligibleReason: FulfillmentIneligibleReason | null;
  row: FulfillmentRow | null;
}): Promise<OperatorFulfillmentView> => {
  if (!input.row) {
    return {
      orderId: input.orderId,
      eligible: input.eligible,
      ineligibleReason: input.ineligibleReason,
      fulfillment: null,
      allowedNextStates: [],
      attention: emptyFulfillmentAttention,
      events: [],
    };
  }
  const fulfillment = toSnapshot(input.row);
  const [attention, events] = await Promise.all([readSingleOrderAttention(input.orderId), readOrderEvents(input.orderId)]);
  const allowedNextStates = input.eligible ? allowedFulfillmentTransitions[fulfillment.state] : [];
  return {
    orderId: input.orderId,
    eligible: input.eligible,
    ineligibleReason: input.ineligibleReason,
    fulfillment,
    allowedNextStates,
    attention,
    events,
  };
};

const resolveReplayFromEvent = async (
  stored: FulfillmentEventRow,
  orderId: string,
  requestFingerprint: string,
): Promise<FulfillmentMutationOutcome> => {
  if (stored.order_id !== orderId || stored.request_fingerprint !== requestFingerprint) {
    return {
      kind: 'idempotency-conflict',
      message: 'Idempotency key was already used for a different fulfillment operation.',
    };
  }

  const event = toEvent(stored);
  const eligibility = await orders.getFulfillmentEligibility(orderId);
  const eligible = eligibility.kind === 'eligible';
  const ineligibleReason = eligibility.kind === 'ineligible' ? eligibility.reason : null;
  const [attention, events] = await Promise.all([readSingleOrderAttention(orderId), readOrderEvents(orderId)]);

  // Replay returns the snapshot committed by this operation rather than a later concurrent state.
  const fulfillment: OrderFulfillmentSnapshot = {
    orderId: event.orderId,
    state: event.toState,
    version: event.version,
    trackingProvider: event.trackingProvider,
    trackingNumber: event.trackingNumber,
    shipmentReference: event.shipmentReference,
    updatedBy: event.actorId,
    updatedAt: event.createdAt,
  };

  return {
    kind: 'replayed',
    data: {
      orderId,
      eligible,
      ineligibleReason,
      fulfillment,
      allowedNextStates: eligible ? allowedFulfillmentTransitions[fulfillment.state] : [],
      attention,
      events,
      replayed: true,
      appliedEvent: event,
    },
  };
};

const runWithIdempotencyRaceGuard = async (
  orderId: string,
  idempotencyKey: string,
  requestFingerprint: string,
  operation: () => Promise<FulfillmentMutationOutcome>,
): Promise<FulfillmentMutationOutcome> => {
  if (isInsideCheckoutTransaction()) {
    const database = await getCheckoutDatabase();
    await database.execute('SAVEPOINT fulfillment_mutation');
    try {
      const outcome = await operation();
      await database.execute('RELEASE SAVEPOINT fulfillment_mutation');
      return outcome;
    } catch (error) {
      if (error instanceof IdempotencyRaceError) {
        await database.execute('ROLLBACK TO SAVEPOINT fulfillment_mutation');
        const [stored] = await database.query<FulfillmentEventRow>('SELECT * FROM order_fulfillment_events WHERE idempotency_key = $1', [
          idempotencyKey,
        ]);
        if (stored) return resolveReplayFromEvent(stored, orderId, requestFingerprint);
      }
      throw error;
    }
  }

  try {
    return await withCheckoutTransaction(operation);
  } catch (error) {
    if (error instanceof IdempotencyRaceError) {
      return withCheckoutTransaction(async () => {
        const database = await getCheckoutDatabase();
        const [stored] = await database.query<FulfillmentEventRow>('SELECT * FROM order_fulfillment_events WHERE idempotency_key = $1', [
          idempotencyKey,
        ]);
        if (!stored) throw error;
        return resolveReplayFromEvent(stored, orderId, requestFingerprint);
      });
    }
    throw error;
  }
};

const getOperatorView = async (input: { orderId: string; actorId: string }): Promise<GetOperatorFulfillmentResult> => {
  const orderId = requireNonEmptyBounded(input.orderId, 'orderId', 120);
  const actorId = requireNonEmptyBounded(input.actorId, 'actorId', MAX_ACTOR_ID_LENGTH);

  return withCheckoutTransaction(async () => {
    const eligibility = await orders.getFulfillmentEligibility(orderId, { forUpdate: true });
    if (eligibility.kind === 'not-found') return { kind: 'not-found' };

    const database = await getCheckoutDatabase();
    const rows = await database.query<FulfillmentRow>('SELECT * FROM order_fulfillment WHERE order_id = $1 FOR UPDATE', [orderId]);
    let row: FulfillmentRow | null = rows[0] ?? null;

    if (!row && eligibility.kind === 'eligible') {
      row = await insertInitialProcessingRow(orderId, actorId, new Date().toISOString());
    }

    const view = await buildOperatorView({
      orderId,
      eligible: eligibility.kind === 'eligible',
      ineligibleReason: eligibility.kind === 'ineligible' ? eligibility.reason : null,
      row,
    });
    return { kind: 'ok', view };
  });
};

const transition = async (input: TransitionFulfillmentInput): Promise<FulfillmentMutationOutcome> => {
  const orderId = requireNonEmptyBounded(input.orderId, 'orderId', 120);
  const actorId = requireNonEmptyBounded(input.actorId, 'actorId', MAX_ACTOR_ID_LENGTH);
  const idempotencyKey = requireNonEmptyBounded(input.idempotencyKey, 'idempotencyKey', MAX_IDEMPOTENCY_KEY_LENGTH);
  const to = parseFulfillmentState(input.to);
  if (!to) throw new FulfillmentInputError('Invalid target fulfillment state.');
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
    throw new FulfillmentInputError('expectedVersion must be a positive integer.');
  }
  const normalizedTracking = normalizeTrackingInput(input.tracking);
  const requestFingerprint = fingerprintRequest({
    action: 'transition',
    orderId,
    to,
    expectedVersion: input.expectedVersion,
    trackingProvider: normalizedTracking.trackingProvider,
    trackingNumber: normalizedTracking.trackingNumber,
    shipmentReference: normalizedTracking.shipmentReference,
  });

  return runWithIdempotencyRaceGuard(orderId, idempotencyKey, requestFingerprint, async () => {
    const database = await getCheckoutDatabase();
    const [existingEvent] = await database.query<FulfillmentEventRow>('SELECT * FROM order_fulfillment_events WHERE idempotency_key = $1', [
      idempotencyKey,
    ]);
    if (existingEvent) {
      return resolveReplayFromEvent(existingEvent, orderId, requestFingerprint);
    }

    const eligibility = await orders.getFulfillmentEligibility(orderId, { forUpdate: true });
    if (eligibility.kind === 'not-found') return { kind: 'not-found' };
    if (eligibility.kind === 'ineligible') {
      return {
        kind: 'ineligible',
        reason: eligibility.reason,
        message: ineligibleReasonMessage(eligibility.reason),
      };
    }

    const existingRows = await database.query<FulfillmentRow>('SELECT * FROM order_fulfillment WHERE order_id = $1 FOR UPDATE', [orderId]);
    let currentRow = existingRows[0] ?? null;

    const currentState = currentRow ? toSnapshot(currentRow).state : 'Processing';
    const currentVersion = currentRow ? Number(currentRow.version) : 1;

    if (currentVersion !== input.expectedVersion) {
      return {
        kind: 'version-conflict',
        currentVersion,
        currentState,
        message: `Expected fulfillment version ${input.expectedVersion}, but current version is ${currentVersion} (${currentState}).`,
      };
    }

    if (!allowedFulfillmentTransitions[currentState].includes(to)) {
      return {
        kind: 'invalid-transition',
        fromState: currentState,
        toState: to,
        message: `Cannot transition fulfillment from ${currentState} to ${to}.`,
      };
    }

    const nextTrackingProvider =
      normalizedTracking.trackingProvider !== undefined ? normalizedTracking.trackingProvider : (currentRow?.tracking_provider ?? null);
    const nextTrackingNumber =
      normalizedTracking.trackingNumber !== undefined ? normalizedTracking.trackingNumber : (currentRow?.tracking_number ?? null);
    const nextShipmentReference =
      normalizedTracking.shipmentReference !== undefined ? normalizedTracking.shipmentReference : (currentRow?.shipment_reference ?? null);

    if (to === 'Dispatched' && !nextTrackingNumber) {
      return {
        kind: 'tracking-required',
        message: 'A tracking number is required to mark an order as Dispatched.',
      };
    }
    if (to === 'Delivered' && !nextTrackingNumber) {
      return {
        kind: 'tracking-required',
        message: 'Tracking number cannot be cleared when marking an order as Delivered.',
      };
    }

    const nowIso = new Date().toISOString();
    if (!currentRow) {
      currentRow = await insertInitialProcessingRow(orderId, actorId, nowIso);
    }

    const nextVersion = currentVersion + 1;
    const updatedRows = await database.query<FulfillmentRow>(
      `UPDATE order_fulfillment
          SET state = $1,
              version = $2,
              tracking_provider = $3,
              tracking_number = $4,
              shipment_reference = $5,
              updated_by = $6,
              updated_at = $7::timestamptz
        WHERE order_id = $8
          AND version = $9
      RETURNING *`,
      [to, nextVersion, nextTrackingProvider, nextTrackingNumber, nextShipmentReference, actorId, nowIso, orderId, currentVersion],
    );
    const updatedRow = updatedRows[0];
    if (!updatedRow) {
      throw new Error(`Fulfillment version changed unexpectedly while updating ${orderId}.`);
    }

    const insertedEvents = await database.query<FulfillmentEventRow>(
      `INSERT INTO order_fulfillment_events (
         id, order_id, event_type, from_state, to_state, version, actor_id, idempotency_key,
         request_fingerprint, tracking_provider, tracking_number, shipment_reference, created_at
       ) VALUES ($1, $2, 'transition', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::timestamptz)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *`,
      [
        `ful-evt-${randomUUID()}`,
        orderId,
        currentState,
        to,
        nextVersion,
        actorId,
        idempotencyKey,
        requestFingerprint,
        nextTrackingProvider,
        nextTrackingNumber,
        nextShipmentReference,
        nowIso,
      ],
    );
    const insertedEvent = insertedEvents[0];
    if (!insertedEvent) {
      throw new IdempotencyRaceError();
    }

    const view = await buildOperatorView({
      orderId,
      eligible: true,
      ineligibleReason: null,
      row: updatedRow,
    });

    return {
      kind: 'transitioned',
      data: {
        ...view,
        replayed: false,
        appliedEvent: toEvent(insertedEvent),
      },
    };
  });
};

const resolveAttention = async (input: ResolveAttentionInput): Promise<FulfillmentMutationOutcome> => {
  const orderId = requireNonEmptyBounded(input.orderId, 'orderId', 120);
  const actorId = requireNonEmptyBounded(input.actorId, 'actorId', MAX_ACTOR_ID_LENGTH);
  const idempotencyKey = requireNonEmptyBounded(input.idempotencyKey, 'idempotencyKey', MAX_IDEMPOTENCY_KEY_LENGTH);
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
    throw new FulfillmentInputError('expectedVersion must be a positive integer.');
  }
  const normalizedNote = normalizeOptionalField(input.note, 'note', MAX_NOTE_LENGTH) ?? null;
  const requestFingerprint = fingerprintRequest({
    action: 'resolve_attention',
    orderId,
    expectedVersion: input.expectedVersion,
    note: normalizedNote,
  });

  return runWithIdempotencyRaceGuard(orderId, idempotencyKey, requestFingerprint, async () => {
    const database = await getCheckoutDatabase();
    const [existingEvent] = await database.query<FulfillmentEventRow>('SELECT * FROM order_fulfillment_events WHERE idempotency_key = $1', [
      idempotencyKey,
    ]);
    if (existingEvent) {
      return resolveReplayFromEvent(existingEvent, orderId, requestFingerprint);
    }

    const [orderRow] = await database.query<{ id: string; checkout_request_id: string }>(
      'SELECT id, checkout_request_id FROM checkout_orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    if (!orderRow) return { kind: 'not-found' };
    if (isSampleOrderRequestKey(orderRow.checkout_request_id)) {
      return {
        kind: 'ineligible',
        reason: 'sample-order',
        message: ineligibleReasonMessage('sample-order'),
      };
    }

    const [currentRow] = await database.query<FulfillmentRow>('SELECT * FROM order_fulfillment WHERE order_id = $1 FOR UPDATE', [orderId]);
    if (!currentRow) {
      return {
        kind: 'invalid-transition',
        fromState: null,
        toState: 'Processing',
        message: 'Attention resolution requires an existing Dispatched or Delivered fulfillment record.',
      };
    }

    const currentSnapshot = toSnapshot(currentRow);
    if (currentSnapshot.state !== 'Dispatched' && currentSnapshot.state !== 'Delivered') {
      return {
        kind: 'invalid-transition',
        fromState: currentSnapshot.state,
        toState: currentSnapshot.state,
        message: 'Attention can only be resolved on a Dispatched or Delivered order.',
      };
    }

    if (currentSnapshot.version !== input.expectedVersion) {
      return {
        kind: 'version-conflict',
        currentVersion: currentSnapshot.version,
        currentState: currentSnapshot.state,
        message: `Expected fulfillment version ${input.expectedVersion}, but current version is ${currentSnapshot.version} (${currentSnapshot.state}).`,
      };
    }

    const attention: FulfillmentAttentionState = await readSingleOrderAttention(orderId);
    if (!attention.needsAttention || !attention.latestSignalAt) {
      return {
        kind: 'no-attention-needed',
        message: 'This order does not currently require attention.',
      };
    }

    const nowIso = new Date().toISOString();
    const nextVersion = currentSnapshot.version + 1;
    const [updatedRow] = await database.query<FulfillmentRow>(
      `UPDATE order_fulfillment
          SET version = $1,
              updated_by = $2,
              updated_at = $3::timestamptz
        WHERE order_id = $4
          AND version = $5
      RETURNING *`,
      [nextVersion, actorId, nowIso, orderId, currentSnapshot.version],
    );
    if (!updatedRow) {
      throw new Error(`Fulfillment version changed unexpectedly while resolving attention for ${orderId}.`);
    }

    const [insertedEvent] = await database.query<FulfillmentEventRow>(
      `INSERT INTO order_fulfillment_events (
         id, order_id, event_type, from_state, to_state, version, actor_id, idempotency_key,
         request_fingerprint, tracking_provider, tracking_number, shipment_reference,
         note, attention_signal_at, created_at
       ) VALUES ($1, $2, 'attention_resolved', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::timestamptz, $14::timestamptz)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *`,
      [
        `ful-evt-${randomUUID()}`,
        orderId,
        currentSnapshot.state,
        currentSnapshot.state,
        nextVersion,
        actorId,
        idempotencyKey,
        requestFingerprint,
        currentSnapshot.trackingProvider,
        currentSnapshot.trackingNumber,
        currentSnapshot.shipmentReference,
        normalizedNote,
        attention.latestSignalAt,
        nowIso,
      ],
    );
    if (!insertedEvent) {
      throw new IdempotencyRaceError();
    }

    const eligibility = await orders.getFulfillmentEligibility(orderId, { forUpdate: true });
    const view = await buildOperatorView({
      orderId,
      eligible: eligibility.kind === 'eligible',
      ineligibleReason: eligibility.kind === 'ineligible' ? eligibility.reason : null,
      row: updatedRow,
    });

    return {
      kind: 'resolved',
      data: {
        ...view,
        replayed: false,
        appliedEvent: toEvent(insertedEvent),
      },
    };
  });
};

export const fulfillment = {
  getOperatorView,
  transition,
  resolveAttention,
};
