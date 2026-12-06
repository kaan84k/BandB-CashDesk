import { describe, expect, it } from 'vitest'
import { eventSchema, type FeedEvent } from '../supabase/functions/weerasiri-feed/protocol'
import { weerasiriReport, type ManualSale } from '../src/lib/weerasiri'

const base = { revision: 1, productId: '4', product: 'Bread' }
const first = {
  kind: 'dispatch', id: 'first', ...base, day: '2026-12-01', at: '2026-12-01T03:00:00Z',
  quantity: 50, quotedPurchaseMinor: 8000, sellingMinor: 12000,
} as const
const supplierReturn = {
  kind: 'supplier_return', id: 'ret', ...base, day: first.day, at: '2026-12-01T09:00:00Z', quantity: 5,
} as const
const sale: ManualSale = {
  sale_id: 'receipt-1', revision: 1, dispatch_id: first.id, reference: '1', sold_at: '2026-12-02T05:00:00Z',
  quantity: 35, returned_units: 0, restocked_units: 0, net_sales_minor: 420000, paid_minor: 400000, voided: false,
}
const basic = { registerReady: false, useOutletCost: true, manualFrom: first.day }

describe('Weerasiri reporting', () => {
  it('uses historical dispatch prices and separates expected sales, billed sales, and collections', () => {
    const report = weerasiriReport([supplierReturn, first], [], [
      { movement_id: supplierReturn.id, amount_minor: 40000 },
    ], { ...basic, sales: [sale] })
    expect(report.rows[0]).toMatchObject({
      sent: 50, returned: 5, sold: 35, available: 10, purchase: 360000, expected: 540000,
      actual: 420000, received: 400000, salesTracked: true, paymentsComplete: true,
    })
  })

  it('does not use current catalog prices to fill historical gaps or count unconfirmed payments', () => {
    const report = weerasiriReport([{ ...first, sellingMinor: null }, supplierReturn], [], [], {
      ...basic, sales: [{ ...sale, paid_minor: null }],
    })
    expect(report.rows[0]).toMatchObject({ purchase: null, expected: null, actual: 420000, paymentsComplete: false })
    expect(weerasiriReport([first], [], [], { ...basic, useOutletCost: false }).rows[0].unitPurchase).toBeNull()
  })

  it('uses oldest verified stock across suppliers and applies customer refunds to the sold lot', () => {
    const bill = eventSchema.parse({
      kind: 'bill', id: 'bill', revision: 2, reference: '42', at: '2026-12-02T05:00:00Z',
      paidMinor: 42000, voided: false,
      lines: [{ id: 'line', sku: 'bread', quantity: 4, netMinor: 48000, refunds: [
        { at: '2026-12-02T06:00:00Z', quantity: 1, salesMinor: 12000, paidMinor: 12000, restockedQuantity: 1 },
      ] }],
    })
    const events: FeedEvent[] = [{ ...first, quantity: 3 }, bill, {
      kind: 'stock', id: 'other', revision: 1, sku: 'bread', at: '2026-12-01T04:00:00Z', quantity: 2,
    }]
    const report = weerasiriReport(events, [{
      sku: 'bread', outlet_product_id: '4', track_from: first.day, opening_other_units: 0,
    }], [], { registerReady: true, useOutletCost: true })
    expect(report.rows[0]).toMatchObject({ sold: 2, available: 1, actual: 24000, received: 20000 })
    expect(report.unmatchedSold).toBe(0)
  })
})
