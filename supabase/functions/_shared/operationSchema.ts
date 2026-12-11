import { z } from 'npm:zod@4.1.13';

const id = z.string().trim().min(1).max(120);
const amount = z.number().int().min(0).max(100_000_000);
const lines = z.array(z.object({
  method: z.enum(['efectivo', 'tarjeta', 'transferencia']),
  amountCents: amount.positive(),
  cashReceivedCents: amount.optional(),
  confirmImmediately: z.boolean().optional(),
  reference: z.string().trim().max(60).optional(),
})).max(3);

const orderItemsSchema = z.array(z.object({
  itemId: z.string().trim().min(1).max(40),
  quantity: z.number().int().min(1).max(200),
})).min(1).max(20);

const catalogItemSchema = z.object({
  id: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(80),
  priceCents: amount.min(100).max(10_000_000),
  requiresMachine: z.boolean(),
  loyaltyCredits: z.number().int().min(0).max(10),
  pricePendingConfirmation: z.boolean().optional(),
  active: z.boolean(),
});

const machineIdsSchema = z.array(z.string().trim().min(1).max(60)).max(20);

export const activeBranchSchema = z.enum(['lomas', 'trevino']);

export const operationSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    input: z.object({
      serviceType: z.enum(['autoservicio', 'encargo']),
      folio: z.string().trim().max(30).optional(),
      customerAlias: z.string().trim().max(100).optional(),
      customerId: z.string().trim().max(120).optional(),
      redeemFreeCombo: z.boolean().optional(),
      comboCount: z.number().int().min(1).max(100).optional(),
      items: orderItemsSchema.optional(),
      machineIds: machineIdsSchema.optional(),
      paymentLines: lines,
      allowPartialPayment: z.boolean().optional(),
      promisedDeliveryAt: z.string().trim().max(40).nullable().optional(),
      weightKg: z.number().min(0).max(500).nullable().optional(),
      notes: z.string().trim().max(160).nullable().optional(),
      manualDiscountCents: amount.optional(),
    }),
  }),
  z.object({ action: z.literal('capture'), orderId: id, lines }),
  z.object({ action: z.literal('confirm'), lineId: id, reference: z.string().trim().max(60).optional() }),
  z.object({ action: z.literal('advance'), orderId: id, machineIds: machineIdsSchema.optional() }),
  z.object({ action: z.literal('deliver'), orderId: id }),
  z.object({ action: z.literal('emit'), orderId: id, simulateFailure: z.boolean() }),
  z.object({ action: z.literal('reprint'), orderId: id }),
  z.object({
    action: z.literal('upsertMachine'),
    machine: z.object({
      id: id.optional(),
      code: z.string().trim().min(1).max(12),
      name: z.string().trim().min(1).max(50),
      kind: z.enum(['lavadora', 'secadora']),
      model: z.string().trim().max(60).optional(),
      serialNumber: z.string().trim().max(50).optional(),
      capacityKg: z.number().min(1).max(200).optional(),
    }),
  }),
  z.object({ action: z.literal('deleteMachine'), machineId: id }),
  z.object({ action: z.literal('seedSampleMachines') }),
  z.object({
    action: z.literal('setMachineStatus'),
    machineId: id,
    status: z.enum(['disponible', 'fuera_de_servicio']),
    reason: z.string().trim().max(100).optional(),
  }),
  z.object({ action: z.literal('assignMachines'), orderId: id, machineIds: machineIdsSchema }),
  z.object({ action: z.literal('recordWhatsappSent'), orderId: id }),
  z.object({
    action: z.literal('upsertCustomer'),
    customer: z.object({
      id: id.optional(),
      name: z.string().trim().min(1).max(80),
      phone: z.string().trim().min(8).max(20),
      contactConsent: z.boolean(),
    }),
  }),
  z.object({
    action: z.literal('runRaffleDraw'),
    year: z.number().int().min(2025).max(2100).optional(),
    notes: z.string().trim().max(140).optional(),
    winnerTicketId: id.optional(),
  }),
  z.object({ action: z.literal('seedSampleCustomers') }),
  z.object({
    action: z.literal('runNightClosing'),
    closingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    enforce2300Rule: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('confirmTransferBatch'),
    items: z.array(z.object({
      lineId: id,
      reference: z.string().trim().max(60).optional(),
    })).min(1).max(50),
  }),
  z.object({ action: z.literal('openShift'), amount }),
  z.object({ action: z.literal('closeShift'), amount }),
  z.object({
    action: z.literal('movement'),
    kind: z.enum(['entrada', 'retiro']),
    amount: amount.positive(),
    reason: z.string().trim().min(1).max(100),
  }),
  z.object({
    action: z.literal('updateSettings'),
    settings: z.object({
      comboPriceCents: amount.min(100).max(10_000_000).optional(),
      branchDisplayName: z.string().trim().max(60).optional(),
      branchAddress: z.string().trim().max(120).optional(),
      businessName: z.string().trim().min(1).max(80).optional(),
      branchPhone: z.string().trim().max(40).optional(),
      scheduleText: z.string().trim().max(80).optional(),
      ticketFooter: z.string().trim().max(160).optional(),
      defaultPaperWidth: z.enum(['80mm', '58mm']).optional(),
      allowOperatorReprint: z.boolean().optional(),
      catalog: z.array(catalogItemSchema).min(1).max(30).optional(),
    }),
  }),
  z.object({
    action: z.literal('upsertSupplyItem'),
    supply: z.object({
      id: id.optional(),
      name: z.string().trim().min(1).max(80),
      unitLabel: z.string().trim().min(1).max(24),
      unitCostCents: amount.min(100).max(50_000_000),
      notes: z.string().trim().max(120).optional(),
    }),
  }),
  z.object({ action: z.literal('deleteSupplyItem'), supplyId: id }),
  z.object({
    action: z.literal('upsertExpense'),
    expense: z.object({
      id: id.optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      category: z.enum(['insumos', 'renta', 'luz', 'agua', 'gas', 'sueldos', 'mantenimiento']),
      concept: z.string().trim().min(1).max(100),
      unitLabel: z.string().trim().max(24).optional(),
      quantity: z.number().positive().max(10000),
      unitCostCents: amount.min(100).max(50_000_000),
      supplyItemId: z.string().trim().max(120).nullable().optional(),
      notes: z.string().trim().max(160).optional(),
    }),
  }),
  z.object({ action: z.literal('deleteExpense'), expenseId: id }),
]);

export const operationRequestSchema = z.object({
  branch: activeBranchSchema,
  version: z.number().int().min(0).max(2147483646),
  operationId: z.uuid(),
  operation: operationSchema,
});
