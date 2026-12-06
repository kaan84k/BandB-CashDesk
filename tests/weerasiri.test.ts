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
const basic = { registerReady: false, useOutletCost: true }

describe('Weerasiri reporting', () => {
  it('uses historical dispatch prices and separates expected sales, billed sales, and collections', () => {
    const report = weerasiriReport([supplierReturn, first], [], [
      { movement_id: supplierReturn.id, amount_minor: 40000 },
    ], { ...basic, sales: [sale] })
    expect(report.rows[0]).toMatchObject({
      sent: 50, returned: 5, sold: 45, available: 10, purchase: 360000, expected: 540000,
      actual: 420000, received: 400000, salesTracked: true, paymentsComplete: true,
    })
    expect(report.rows[0].bills[0].units).toBe(35)
  })

  it('does not use current catalog prices to fill historical gaps or count unconfirmed payments', () => {
    const report = weerasiriReport([{ ...first, sellingMinor: null }, supplierReturn], [], [], {
      ...basic, sales: [{ ...sale, paid_minor: null }],
    })
    expect(report.rows[0]).toMatchObject({ purchase: 400000, pendingCreditIds: ['ret'], expected: null, actual: 420000, paymentsComplete: false })
    expect(weerasiriReport([first], [], [], { ...basic, useOutletCost: false }).rows[0].unitPurchase).toBeNull()
  })

  it('estimates from the matching Outlet day and gives a confirmed BandB price priority', () => {
    const dispatch = { ...first, sellingMinor: null }
    const reference = { kind: 'outlet_close' as const, source_key: 'price-4', product_id: '4',
      price_day: first.day, amount_minor: 10000 }
    expect(weerasiriReport([dispatch, supplierReturn], [], [], { ...basic, prices: [reference] }).rows[0])
      .toMatchObject({ unitSale: 10000, priceSource: 'outlet', sold: 45, expected: 450000, salesTracked: false, paymentsComplete: false })
    expect(weerasiriReport([dispatch], [], [], { ...basic, prices: [{ ...reference, price_day: '2026-12-02' }] }).rows[0].unitSale)
      .toBeNull()
    expect(weerasiriReport([first], [], [], { ...basic, prices: [reference] }).rows[0])
      .toMatchObject({ unitSale: 12000, priceSource: 'dispatch' })
    expect(weerasiriReport([first], [], [], { ...basic, prices: [reference, {
      kind: 'confirmed', source_key: first.id, product_id: null, price_day: null, amount_minor: 13000,
    }] }).rows[0]).toMatchObject({ unitSale: 13000, priceSource: 'confirmed', expected: 650000 })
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
    expect(report.rows[0]).toMatchObject({ sold: 3, available: 1, actual: 24000, received: 20000 })
    expect(report.rows[0].bills[0].units).toBe(2)
    expect(report.unmatchedSold).toBe(0)
  })
})
