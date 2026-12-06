import { z } from 'zod'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/)
const iso = z.iso.datetime({ offset: true })
const day = z.iso.date()
const quantity = z.number().int().min(1).max(999_999)
const unit = z.number().int().min(0).max(999_999_999)
const amount = z.number().int().min(0).max(999_999_999_999)
const identity = { id, revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }
const movement = {
  ...identity, at: iso, day, productId: id,
  product: z.string().trim().min(1).max(160), quantity,
}
const line = z.object({
  id, sku: id, quantity, netMinor: amount,
  refunds: z.array(z.object({ at: iso, quantity: quantity.min(0), salesMinor: amount, paidMinor: amount,
    restockedQuantity: quantity.min(0) })).max(100),
})

export const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dispatch'), ...movement, quotedPurchaseMinor: unit.nullable(), sellingMinor: unit.nullable() }),
  z.object({ kind: z.literal('supplier_return'), ...movement }),
  z.object({ kind: z.literal('remove'), ...identity }),
  z.object({ kind: z.literal('catalog'), ...identity, products: z.array(z.object({ sku: id, name: z.string().trim().min(1).max(160) })).max(2000) }),
  z.object({ kind: z.literal('stock'), ...identity, at: iso, sku: id, quantity }),
  z.object({
    kind: z.literal('bill'), ...identity, at: iso, reference: z.string().trim().min(1).max(64),
    lines: z.array(line).min(1).max(150), paidMinor: amount.nullable(), voided: z.boolean(),
  }),
]).superRefine((event, ctx) => {
  if (event.kind !== 'bill') return
  const { lines } = event
  const gross = lines.reduce((sum, item) => sum + item.netMinor, 0)
  const refunds = lines.flatMap(item => item.refunds).reduce((sum, item) => sum + item.paidMinor, 0)
  const invalid = new Set(lines.map(item => item.id)).size !== lines.length
    || gross > 999_999_999_999
    || (event.paidMinor !== null && (event.paidMinor > gross || refunds > event.paidMinor))
    || (event.paidMinor === null && refunds > 0)
    || (event.voided && ((event.paidMinor ?? 0) > 0 || refunds > 0))
    || lines.some(item => item.refunds.reduce((sum, refund) => sum + refund.quantity, 0) > item.quantity
      || item.refunds.reduce((sum, refund) => sum + refund.salesMinor, 0) > item.netMinor
      || item.refunds.reduce((sum, refund) => sum + refund.paidMinor, 0) > item.refunds.reduce((sum, refund) => sum + refund.salesMinor, 0)
      || item.refunds.some(refund => Date.parse(refund.at) < Date.parse(event.at) || refund.restockedQuantity > refund.quantity))
  if (invalid) ctx.addIssue({ code: 'custom', message: 'Invalid bill totals or line adjustments.' })
})

const outletPriceSchema = z.object({
  kind: z.literal('outlet_price'), ...identity, day,
  productId: z.string().regex(/^[0-9]{1,20}$/), amountMinor: unit.nullable(),
})

export const batchSchema = z.object({ events: z.array(z.union([eventSchema, outletPriceSchema])).max(100) })
export type FeedEvent = z.infer<typeof eventSchema>
