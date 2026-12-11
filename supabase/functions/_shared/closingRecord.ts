import type { NightClosingReport } from '../../../src/domain/types.ts';

export function closingRecord(r: NightClosingReport) {
  return {
    id: r.id,
    branch_id: r.branchId,
    closing_date: r.closingDate,
    shift_id: r.shiftId,
    shift_number: r.shiftNumber,
    was_auto_closed: r.wasAutoClosed,
    expected_cash_cents: r.expectedCashCents,
    counted_cash_cents: r.countedCashCents,
    confirmed_card_cents: r.confirmedCardCents,
    confirmed_transfer_cents: r.confirmedTransferCents,
    pending_transfer_cents: r.pendingTransferCents,
    pending_balance_cents: r.pendingBalanceCents,
    pending_delivery_count: r.pendingDeliveryCount,
    pending_delivery_amount_cents: r.pendingDeliveryAmountCents,
    total_confirmed_cents: r.totalConfirmedCents,
    report_text: r.reportText,
    executed_at: r.executedAt,
    executed_by: r.executedBy,
  };
}
