import { useEffect, useState } from 'react'
import { supabase } from './store'
import { weerasiriReport, type AmountConfirmation, type FeedStatus, type ManualSale, type PriceRecord, type ProductMapping } from './weerasiri'
import { eventSchema, type FeedEvent } from '../../supabase/functions/weerasiri-feed/protocol'

type Data = {
  events: FeedEvent[]
  mappings: ProductMapping[]
  amounts: AmountConfirmation[]
  feeds: FeedStatus[]
  sales: ManualSale[]
  prices: PriceRecord[]
  syncedAt: number
}
export function useWeerasiri(branchId: string) {
  const [data, setData] = useState<Data>()
  const [error, setError] = useState('')
  const [live, setLive] = useState(false)
  const [reload, setReload] = useState<(() => void) | undefined>()
  useEffect(() => {
    const client = supabase
    if (!client) return
    const stored = new Map<string, FeedEvent>()
    const sales = new Map<string, ManualSale>()
    const prices = new Map<string, PriceRecord>()
    let cursor = 0
    let salesCursor = 0
    let priceCursor = 0
    let closed = false
    let busy = false
    let pending = false
    let subscribed = false

    const refresh = async () => {
      if (closed) return
      if (busy) { pending = true; return }
      busy = true
      try {
        const sources = Promise.all([
          client.from('cashdesk_weerasiri_products').select('sku,outlet_product_id,track_from,opening_other_units').eq('branch_id', branchId),
          client.from('cashdesk_weerasiri_amounts').select('movement_id,amount_minor').eq('branch_id', branchId).order('id', { ascending: true }),
          client.from('cashdesk_weerasiri_feeds').select('id,label,source,enabled,last_seen_at,tracking_from,use_outlet_cost').eq('branch_id', branchId),
        ])
        const [mappings, amounts, feeds] = await sources
        if (mappings.error || amounts.error || feeds.error) throw new Error('Report unavailable')
        while (!closed) {
          const { data: rows, error: sourceError } = await client.from('cashdesk_weerasiri_events')
            .select('id,source,change_no,event').eq('branch_id', branchId).gt('change_no', cursor)
            .order('change_no').limit(500)
          if (sourceError) throw sourceError
          for (const row of rows) {
            const event = eventSchema.parse(row.event)
            const key = row.source + ':' + row.id
            if (event.kind === 'remove') stored.delete(key)
            else stored.set(key, event)
            cursor = row.change_no
          }
          if (rows.length < 500) break
        }
        while (!closed) {
          const {data: rows, error: salesError} = await client.from('cashdesk_weerasiri_sales')
            .select('change_no,sale_id,revision,dispatch_id,reference,sold_at,quantity,returned_units,restocked_units,net_sales_minor,paid_minor,voided')
            .eq('branch_id', branchId).gt('change_no', salesCursor).order('change_no').limit(500)
          if (salesError) throw salesError
          for (const row of rows) {
            sales.set(row.sale_id, row)
            salesCursor = row.change_no
          }
          if (rows.length < 500) break
        }
        while (!closed) {
          const { data: rows, error: priceError } = await client.from('cashdesk_weerasiri_prices')
            .select('change_no,kind,source_key,product_id,price_day,amount_minor')
            .eq('branch_id', branchId).gt('change_no', priceCursor).order('change_no').limit(500)
          if (priceError) throw priceError
          for (const row of rows) {
            prices.set(row.kind + ':' + row.source_key, row as PriceRecord)
            priceCursor = row.change_no
          }
          if (rows.length < 500) break
        }
        if (!closed) {
          setData({ events: [...stored.values()], mappings: mappings.data, amounts: amounts.data,
            feeds: feeds.data as FeedStatus[], sales: [...sales.values()], prices: [...prices.values()], syncedAt: Date.now() })
          setError('')
        }
      } catch {
        if (!closed) setError('The Weerasiri report could not refresh. Check the connection and try again.')
      } finally {
        busy = false
        if (pending) { pending = false; void refresh() }
      }
    }

    const channel = client.channel('weerasiri:' + branchId, { config: { private: true } })
    for (const table of ['cashdesk_weerasiri_events', 'cashdesk_weerasiri_products', 'cashdesk_weerasiri_amounts', 'cashdesk_weerasiri_sales', 'cashdesk_weerasiri_prices']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: 'branch_id=eq.' + branchId }, () => void refresh())
    }
    channel.subscribe(status => {
      if (closed) return
      subscribed = status === 'SUBSCRIBED'
      setLive(subscribed)
      if (subscribed) void refresh()
    })
    const recheck = () => { if (!document.hidden) void refresh() }
    let tick = 0
    // Recheck after reconnects and while the socket is unavailable. Also reconcile missed notifications.
    const timer = window.setInterval(() => { if (!subscribed || ++tick % 6 === 0) recheck() }, 5000)
    document.addEventListener('visibilitychange', recheck)
    window.addEventListener('online', recheck)
    setReload(() => () => void refresh())
    void refresh()
    return () => {
      closed = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', recheck)
      window.removeEventListener('online', recheck)
      void client.removeChannel(channel)
    }
  }, [branchId])
  return { data, error, live, reload }
}


export function buildWeerasiriReport(data: Data) {
  return weerasiriReport(data.events, data.mappings, data.amounts, {
    registerReady: data.feeds.some(feed => feed.enabled && feed.source === 'register' && !!feed.last_seen_at),
    useOutletCost: data.feeds.some(feed => feed.source === 'outlet' && feed.use_outlet_cost),
    prices: data.prices,
    sales: data.sales,
  })
}
