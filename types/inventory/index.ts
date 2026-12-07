export type ProductAvailability =
  Readonly<{ productId: string; state: 'available'; available: number }> | Readonly<{ productId: string; state: 'unavailable' }>;

export type ProductAvailabilityResponse = {
  status: 'success';
  data: ProductAvailability[];
};

export type ProductStockLevel =
  | Readonly<{ productId: string; state: 'tracked'; onHand: number; effectiveHeld: number; available: number }>
  | Readonly<{ productId: string; state: 'untracked' }>;

/** One row of the operator stock view: a catalog product and its Inventory balance, if tracked. */
export type OperatorInventoryRow = Readonly<{ productId: string; sku: string; name: string }> &
  (Readonly<{ state: 'tracked'; onHand: number; effectiveHeld: number; available: number }> | Readonly<{ state: 'untracked' }>);

export type OperatorInventoryResponse = {
  status: 'success';
  data: OperatorInventoryRow[];
};

export type InventoryMovementKind = 'receipt' | 'correction';

export type InventoryMovement = Readonly<{
  id: string;
  productId: string;
  kind: InventoryMovementKind;
  delta: number;
  reason: string;
  actorId: string;
  idempotencyKey: string;
  onHandBefore: number;
  onHandAfter: number;
  createdAt: string;
}>;

export type OperatorStockAdjustmentRequest = Readonly<{
  productId: string;
  delta: number;
  reason: string;
  idempotencyKey: string;
}>;

export type OperatorStockAdjustmentOutcome = 'applied' | 'replayed';

export type OperatorStockAdjustmentResponse = {
  status: 'success';
  data: {
    outcome: OperatorStockAdjustmentOutcome;
    movement: InventoryMovement;
    stock: ProductStockLevel;
  };
};

export type OperatorPermission = 'inventory:read' | 'inventory:write' | 'orders:fulfil' | 'orders:cancel';

export type OperatorMeResponse = {
  status: 'success';
  data: { accountId: string; permissions: OperatorPermission[] };
};
