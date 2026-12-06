import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Empty, Money, PageHeading } from '../components/ui'
import { formatDate, today } from '../lib/domain'
import { useStore } from '../lib/store'
import type { DispatchSummary } from '../lib/weerasiri'
import { buildWeerasiriReport, useWeerasiri } from '../lib/useWeerasiri'

const time = new Intl.DateTimeFormat('en-LK', {
  timeZone: 'Asia/Colombo', hour: 'numeric', minute: '2-digit', second: '2-digit',
})
const number = new Intl.NumberFormat('en-LK')

function Amount({ value, partial = false }: { value: number | null; partial?: boolean }) {
  return value === null ? <span className="cell-note">Unavailable</span> : <>
    <Money value={value}/>{partial && <small className="cell-note">Known subtotal</small>}
  </>
}

function sum(rows: DispatchSummary[], value: (row: DispatchSummary) => number | null, incomplete = false) {
  let total = 0
  let count = 0
  for (const row of rows) {
    const amount = value(row)
    if (amount === null) continue
    count++
    total += amount
  }
  return { value: count ? total : null, partial: incomplete || count < rows.length }
}

function Report({ branchId }: { branchId: string }) {
  const { online } = useStore()
  const { data, error, live } = useWeerasiri(branchId)
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<string>()
  const registers = data?.feeds.filter(feed => feed.enabled && feed.source === 'register') ?? []
  const registerReady = registers.some(feed => !!feed.last_seen_at)
  const outlet = data?.feeds.find(feed => feed.enabled && feed.source === 'outlet')
  const manual = data?.feeds.some(feed => feed.enabled && feed.source === 'manual')
  const delayed = !!data && (!online || !!error || (!!outlet
    && (!outlet.last_seen_at || data.syncedAt - Date.parse(outlet.last_seen_at) > 100_000)) || registers.some(feed =>
    !feed.last_seen_at || data.syncedAt - Date.parse(feed.last_seen_at) > 90_000))
  const report = useMemo(() => data ? buildWeerasiriReport(data) : null, [data])
  const rows = (report?.rows ?? []).filter(row => row.dispatch.day >= from && row.dispatch.day <= to
    && row.dispatch.product.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).reverse()
  const totals = [
    ['Total purchase cost', sum(rows, row => row.purchase)],
    ['Expected sales', sum(rows, row => row.expected)],
    ['Actual sales', sum(rows, row => row.salesTracked ? row.actual : null)],
    ['Money received', sum(rows, row => row.paymentsComplete || row.received > 0 ? row.received : null, rows.some(row => !row.paymentsComplete))],
  ] as const

  return <>
    <section className="panel">
      <div className="office-controls" style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'end' }}>
        <label>Dispatch from <input type="date" value={from} max={to} onChange={event => setFrom(event.target.value)}/></label>
        <label>Dispatch to <input type="date" value={to} min={from} max={today()} onChange={event => setTo(event.target.value)}/></label>
        <label>Product <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search products"/></label>
      </div>
      <p className="form-note" role="status">
        {data && <><Badge tone={delayed ? 'warning' : 'success'}>{delayed ? 'Sync delayed' : live ? 'Live' : 'Refreshing automatically'}</Badge>
          {' '}Last refreshed {time.format(data.syncedAt)} Sri Lanka time.</>}
        {!data && !error && 'Loading Weerasiri dispatches…'}
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {data && !outlet &&
        <p className="form-note">The Outlet System feed is awaiting setup for this branch.</p>}
      {outlet?.last_seen_at && <p className="form-note">Latest Outlet System sync {time.format(Date.parse(outlet.last_seen_at))} Sri Lanka time.</p>}
      {data && manual && <p className="form-note">Sales and customer payments are entered in CashDesk.</p>}
      {data && !registerReady && !manual && <p className="form-note">Sales entry is awaiting setup for this branch.</p>}
      {data && registerReady && <p className="form-note">Latest register sync {time.format(Math.max(...registers.map(feed =>
        feed.last_seen_at ? Date.parse(feed.last_seen_at) : 0)))} Sri Lanka time.</p>}
      {report && (report.unmatchedSold > 0 || report.unmatchedReturns > 0 || report.unmatchedManual > 0) && <p className="form-note">
        {report.unmatchedSold > 0 && number.format(report.unmatchedSold) + ' register units have no verified stock match in the feed history. '}
        {report.unmatchedReturns > 0 && number.format(report.unmatchedReturns) + ' supplier return units have no matching dispatch. '}
        {report.unmatchedManual > 0 && number.format(report.unmatchedManual) + ' manual sales reference a dispatch that was removed.'}
      </p>}
    </section>
    {rows.length > 0 && <>
      <div className="detail-grid panel">
        {totals.map(([label, amount]) => <div key={label}><small>{label}</small><strong><Amount {...amount}/></strong></div>)}
      </div>
      <section className="panel table-scroll">
        <table>
          <thead><tr>{['Dispatch date', 'Product', 'Sent', 'Returned', 'Sold', 'Unit purchase price', 'Planned selling price',
            'Purchase cost', 'Expected sales', 'Actual sales', 'Money received'].map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => <DispatchRow key={row.dispatch.id} row={row} expanded={expanded === row.dispatch.id}
            toggle={() => setExpanded(current => current === row.dispatch.id ? undefined : row.dispatch.id)}/>)}</tbody>
        </table>
      </section>
    </>}
    {data && rows.length === 0 && <Empty title="No matching dispatches" description="Choose a different dispatch date range or product."/>}
  </>
}

function DispatchRow({ row, expanded, toggle }: { row: DispatchSummary; expanded: boolean; toggle: () => void }) {
  return <>
    <tr>
      <td className="nowrap">{formatDate(row.dispatch.day)}</td>
      <td><button className="payee-link" onClick={toggle} aria-expanded={expanded}>{row.dispatch.product}</button></td>
      <td>{number.format(row.sent)}</td><td>{number.format(row.returned)}</td>
      <td>{row.salesTracked ? number.format(row.sold) : 'Unavailable'}</td>
      <td><Amount value={row.unitPurchase}/></td><td><Amount value={row.dispatch.sellingMinor}/></td>
      <td><Amount value={row.purchase}/></td><td><Amount value={row.expected}/></td>
      <td><Amount value={row.salesTracked ? row.actual : null}/></td>
      <td><Amount value={row.salesTracked && (row.paymentsComplete || row.received > 0) ? row.received : null} partial={!row.paymentsComplete}/></td>
    </tr>
    {expanded && <tr><td colSpan={11}>
      {row.bills.length ? <ul>{row.bills.map((bill, index) => <li key={index}>
        Bill {bill.reference} · {new Intl.DateTimeFormat('en-LK', {
          timeZone: 'Asia/Colombo', dateStyle: 'medium',
        }).format(Date.parse(bill.at))} · {number.format(bill.units)} units · <Money value={bill.actual}/> in sales
        {bill.received !== null && <> · <Money value={bill.received}/> received</>}
      </li>)}</ul> : <p className="form-note">No matching bills have been recorded for this dispatch.</p>}
    </td></tr>}
  </>
}

export default function Weerasiri() {
  const { data, branch, demo } = useStore()
  const branchId = branch === 'all' ? data?.branches[0]?.id : branch
  return <>
    <PageHeading eyebrow="SUPPLIER PURCHASES" title="From Weerasiri" description="BandB dispatches, purchase costs, and sales in LKR."
      action={<><Link className="button primary" to="/purchases/weerasiri/entry">Record sale or credit</Link><Link className="button secondary" to="/purchases">Supplier purchases</Link></>}/>
    {demo ? <Empty title="Live Outlet System report" description="Sign in to the connected CashDesk to view your branch’s dispatches."/> :
      branchId && <Report key={branchId} branchId={branchId}/>}
  </>
}
