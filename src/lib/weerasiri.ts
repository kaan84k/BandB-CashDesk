import type { FeedEvent } from '../../supabase/functions/weerasiri-feed/protocol'

export type ProductMapping = {
  sku: string
  outlet_product_id: string
  track_from: string
  opening_other_units: number
}
export type AmountConfirmation = { movement_id: string; amount_minor: number }
export type PriceRecord =
  | { kind: 'outlet_close'; source_key: string; product_id: string; price_day: string; amount_minor: number | null }
  | { kind: 'confirmed'; source_key: string; product_id: null; price_day: null; amount_minor: number }
export type FeedStatus = {
  id: string; label: string; source: 'outlet' | 'register' | 'manual'; enabled: boolean;
  last_seen_at: string | null; tracking_from: string | null; use_outlet_cost: boolean
}
export type ManualSale = {
  sale_id: string; revision: number; dispatch_id: string; reference: string; sold_at: string;
  quantity: number; returned_units: number; restocked_units: number;
  net_sales_minor: number; paid_minor: number | null; voided: boolean
}

type Dispatch = Extract<FeedEvent, { kind: 'dispatch' }>
type Return = Extract<FeedEvent, { kind: 'supplier_return' }>
type Bill = Extract<FeedEvent, { kind: 'bill' }>
type Line = Bill['lines'][number]
type Refund = Line['refunds'][number]

export type DispatchSummary = {
  dispatch: Dispatch
  sent: number
  returned: number
  sold: number
  available: number
  unitPurchase: number | null
  purchase: number | null
  pendingCreditIds: string[]
  unitSale: number | null
  priceSource: 'confirmed' | 'dispatch' | 'outlet' | null
  expected: number | null
  actual: number
  received: number
  salesTracked: boolean
  paymentsComplete: boolean
  bills: Array<{ reference: string; at: string; units: number; actual: number; received: number | null }>
}

type Lot = { dispatch: DispatchSummary | null; remaining: number }
type Portion = { lot: Lot | null; quantity: number; refunded: number; actual: number }
type TimelineItem =
  | { type: 'stock'; at: number; sku: string; lot: Lot }
  | { type: 'sale'; at: number; bill: Bill }
  | { type: 'restock'; at: number; billId: string; lineId: string; refund: Refund; start: number }

// Allocating cumulative intervals keeps every minor unit, including when the amount is split across lots.
function allocation(amount: number, start: number, end: number, total: number) {
  if (!total) return 0
  return Number(BigInt(amount) * BigInt(end) / BigInt(total) - BigInt(amount) * BigInt(start) / BigInt(total))
}

const colomboDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit' })
const groupKey = (day: string, productId: string) => day + ':' + productId

export function weerasiriReport(
  events: FeedEvent[], mappings: ProductMapping[], amounts: AmountConfirmation[],
  options: { registerReady: boolean; useOutletCost: boolean; sales?: ManualSale[]; prices?: PriceRecord[] },
) {
  const { registerReady, useOutletCost, sales = [], prices = [] } = options
  const mappingBySku = new Map(mappings.map(mapping => [mapping.sku, mapping]))
  const mappingByProduct = new Map(mappings.map(mapping => [mapping.outlet_product_id, mapping]))
  const confirmations = new Map(amounts.map(item => [item.movement_id, item.amount_minor]))
  const movements = events.filter((event): event is Dispatch | Return => event.kind === 'dispatch' || event.kind === 'supplier_return')
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at) || left.id.localeCompare(right.id))
  const rows: DispatchSummary[] = []
  const rowsByDay = new Map<string, DispatchSummary[]>()
  const outletPrices = new Map<string, number | null>()
  const confirmedPrices = new Map<string, number>()
  for (const price of prices) {
    if (price.kind === 'outlet_close') outletPrices.set(groupKey(price.price_day, price.product_id), price.amount_minor)
    else confirmedPrices.set(price.source_key, price.amount_minor)
  }
  let unmatchedReturns = 0
  for (const movement of movements) {
    if (movement.kind !== 'dispatch') continue
    const mapping = mappingByProduct.get(movement.productId)
    const confirmedCost = confirmations.get(movement.id) ?? (useOutletCost ? movement.quotedPurchaseMinor : null)
    const salesTracked = registerReady && !!mapping && movement.day >= mapping.track_from
    const key = groupKey(movement.day, movement.productId)
    const confirmedPrice = confirmedPrices.get(movement.id)
    const sourcePrice = outletPrices.get(key) ?? null
    const unitSale = confirmedPrice ?? movement.sellingMinor ?? sourcePrice
    const priceSource = confirmedPrice !== undefined ? 'confirmed'
      : movement.sellingMinor !== null ? 'dispatch' : sourcePrice !== null ? 'outlet' : null
    const row: DispatchSummary = {
      dispatch: movement, sent: movement.quantity, returned: 0, sold: 0, available: movement.quantity,
      unitPurchase: confirmedCost, purchase: confirmedCost === null ? null : confirmedCost * movement.quantity,
      pendingCreditIds: [], unitSale, priceSource,
      expected: null, actual: 0, received: 0, salesTracked, paymentsComplete: salesTracked, bills: [],
    }
    const peers = rowsByDay.get(key) ?? []
    peers.push(row)
    rowsByDay.set(key, peers)
    rows.push(row)
  }
  for (const movement of movements) {
    if (movement.kind !== 'supplier_return') continue
    const credit = confirmations.get(movement.id)
    let assigned = 0
    for (const row of rowsByDay.get(groupKey(movement.day, movement.productId)) ?? []) {
      const quantity = Math.min(movement.quantity - assigned, row.sent - row.returned)
      if (quantity === 0) continue
      row.returned += quantity
      if (credit === undefined) row.pendingCreditIds.push(movement.id)
      else if (row.purchase !== null) row.purchase -= allocation(credit, assigned, assigned + quantity, movement.quantity)
      assigned += quantity
    }
    unmatchedReturns += movement.quantity - assigned
  }

  const lots = new Map<string, Lot[]>()
  const rowsById = new Map(rows.map(row => [row.dispatch.id, row]))
  const manualStock = new Map<string, number>()
  for (const sale of sales) {
    if (sale.voided) continue
    const row = rowsById.get(sale.dispatch_id)
    if (!row) continue
    if (!row.salesTracked) { row.salesTracked = true; row.paymentsComplete = true }
    const units = sale.quantity - sale.returned_units
    row.sold += units
    row.actual += sale.net_sales_minor
    row.received += sale.paid_minor ?? 0
    if (sale.paid_minor === null) row.paymentsComplete = false
    row.bills.push({ reference: sale.reference, at: sale.sold_at, units, actual: sale.net_sales_minor, received: sale.paid_minor })
    manualStock.set(sale.dispatch_id, (manualStock.get(sale.dispatch_id) ?? 0) + sale.quantity - sale.restocked_units)
  }
  const timeline: TimelineItem[] = []
  for (const mapping of mappings) {
    timeline.push({ type: 'stock', at: Date.parse(mapping.track_from + 'T00:00:00+05:30'), sku: mapping.sku,
      lot: { dispatch: null, remaining: mapping.opening_other_units } })
  }
  for (const row of rows) {
    const kept = row.sent - row.returned
    row.available = Math.max(0, kept - (manualStock.get(row.dispatch.id) ?? 0))
    row.expected = row.unitSale === null ? null : kept * row.unitSale
    const mapping = mappingByProduct.get(row.dispatch.productId)
    if (mapping && row.dispatch.day >= mapping.track_from) {
      timeline.push({ type: 'stock', at: Math.max(Date.parse(row.dispatch.at), Date.parse(row.dispatch.day + 'T00:00:00+05:30')),
        sku: mapping.sku, lot: { dispatch: row, remaining: row.available } })
    }
  }

  for (const event of events) {
    if (event.kind === 'stock') {
      const mapping = mappingBySku.get(event.sku)
      if (mapping && colomboDay.format(new Date(event.at)) >= mapping.track_from) {
        timeline.push({ type: 'stock', at: Date.parse(event.at), sku: event.sku, lot: { dispatch: null, remaining: event.quantity } })
      }
    }
    if (event.kind === 'bill' && !event.voided) {
      timeline.push({ type: 'sale', at: Date.parse(event.at), bill: event })
      for (const line of event.lines) {
        let start = 0
        for (const refund of line.refunds) {
          if (refund.restockedQuantity) timeline.push({ type: 'restock', at: Date.parse(refund.at),
            billId: event.id, lineId: line.id, refund, start })
          start += refund.quantity
        }
      }
    }
  }

  const order = { stock: 0, sale: 1, restock: 2 }
  timeline.sort((a, b) => a.at - b.at || order[a.type] - order[b.type]
    || (a.type === 'sale' && b.type === 'sale' ? a.bill.id.localeCompare(b.bill.id) : 0))
  const allocationsByLine = new Map<string, Portion[]>()
  let unmatchedSold = 0
  for (const item of timeline) {
    if (item.type === 'stock') {
      const stock = lots.get(item.sku) ?? []
      stock.push(item.lot)
      lots.set(item.sku, stock)
      continue
    }
    if (item.type === 'restock') {
      let used = 0
      for (const portion of allocationsByLine.get(item.billId + ':' + item.lineId) ?? []) {
        const end = used + portion.quantity
        const units = Math.max(0, Math.min(end, item.start + item.refund.restockedQuantity) - Math.max(used, item.start))
        if (portion.lot) portion.lot.remaining += units
        used = end
      }
      continue
    }

    const { bill } = item
    const gross = bill.lines.reduce((sum, line) => sum + line.netMinor, 0)
    const paidRefunds = bill.lines.flatMap(line => line.refunds).reduce((sum, refund) => sum + refund.paidMinor, 0)
    const netPaid = bill.paidMinor === null ? null : bill.paidMinor - paidRefunds
    const lineAmount = (line: Line) => line.netMinor - line.refunds.reduce((sum, refund) => sum + refund.salesMinor, 0)
    const net = bill.lines.reduce((sum, line) => sum + lineAmount(line), 0)
    let billPosition = 0
    for (const line of bill.lines) {
      const mapping = mappingBySku.get(line.sku)
      const weight = net ? lineAmount(line) : line.netMinor
      const paid = netPaid === null ? null : allocation(netPaid, billPosition, billPosition + weight, net || gross)
      billPosition += weight
      if (!mapping || colomboDay.format(new Date(bill.at)) < mapping.track_from) {
        unmatchedSold += line.quantity
        continue
      }

      const portions: Portion[] = []
      let remaining = line.quantity
      for (const lot of lots.get(line.sku) ?? []) {
        const quantity = Math.min(remaining, lot.remaining)
        if (quantity) {
          lot.remaining -= quantity
          portions.push({ lot, quantity, refunded: 0, actual: 0 })
          remaining -= quantity
        }
        if (!remaining) break
      }
      if (remaining) {
        unmatchedSold += remaining
        portions.push({ lot: null, quantity: remaining, refunded: 0, actual: 0 })
      }
      allocationsByLine.set(bill.id + ':' + line.id, portions)

      let position = 0
      for (const portion of portions) {
        portion.actual = allocation(line.netMinor, position, position + portion.quantity, line.quantity)
        position += portion.quantity
      }
      let refunded = 0
      for (const refund of line.refunds) {
        let position = 0
        for (const portion of portions) {
          const end = position + portion.quantity
          if (refund.quantity) {
            const startInRefund = Math.max(0, Math.min(refund.quantity, position - refunded))
            const endInRefund = Math.max(0, Math.min(refund.quantity, end - refunded))
            portion.refunded += endInRefund - startInRefund
            portion.actual -= allocation(refund.salesMinor, startInRefund, endInRefund, refund.quantity)
          } else {
            portion.actual -= allocation(refund.salesMinor, position, end, line.quantity)
          }
          position = end
        }
        refunded += refund.quantity
      }

      const payable = portions.reduce((sum, portion) => sum + Math.max(0, portion.actual), 0)
      let paidPosition = 0
      for (const portion of portions) {
        const payableWeight = payable ? Math.max(0, portion.actual) : portion.quantity
        const received = paid === null ? null : allocation(paid, paidPosition, paidPosition + payableWeight, payable || line.quantity)
        paidPosition += payableWeight
        const row = portion.lot?.dispatch
        if (!row) continue
        const units = portion.quantity - portion.refunded
        row.sold += units
        row.actual += portion.actual
        row.received += received ?? 0
        if (received === null) row.paymentsComplete = false
        row.bills.push({ reference: bill.reference, at: bill.at, units, actual: portion.actual, received })
      }
    }
  }
  for (const stock of lots.values()) for (const lot of stock) { if (lot.dispatch) lot.dispatch.available = lot.remaining }
  const unmatchedManual = sales.filter(sale => !sale.voided && !rowsById.has(sale.dispatch_id)).length
  return { rows, unmatchedSold, unmatchedReturns, unmatchedManual }
}
