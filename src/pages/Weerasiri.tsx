import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, Search } from 'lucide-react'
import { Badge, Empty, Money, PageHeading } from '../components/ui'
import { formatDate, today } from '../lib/domain'
import { useStore } from '../lib/store'
import type { DispatchSummary } from '../lib/weerasiri'
import { buildWeerasiriReport, useWeerasiri } from '../lib/useWeerasiri'
import '../weerasiri.css'

const time = new Intl.DateTimeFormat('en-LK', { timeZone: 'Asia/Colombo', hour: 'numeric', minute: '2-digit' })
const saleDate = new Intl.DateTimeFormat('en-LK', { timeZone: 'Asia/Colombo', dateStyle: 'medium' })
const number = new Intl.NumberFormat('en-LK')

function Amount({ value, missing = 'Amount pending' }: { value: number | null; missing?: string }) {
  return value === null ? <span className="weera-dash" aria-label={missing}>—</span> : <Money value={value}/>
}

function sum(rows: DispatchSummary[], amountFor: (row: DispatchSummary) => number | null) {
  let value = 0
  let count = 0
  for (const row of rows) {
    const amount = amountFor(row)
    if (amount === null) continue
    count++
    value += amount
  }
  return { value: count ? value : null, missing: rows.length - count }
}

const payment = (row: DispatchSummary) => row.paymentsComplete || row.received > 0 ? row.received : null
const sales = (row: DispatchSummary) => row.salesTracked ? row.actual : null
const countLabel = (n: number, singular: string, plural: string) => number.format(n) + ' ' + (n === 1 ? singular : plural)

function Totals({ rows }: { rows: DispatchSummary[] }) {
  const cost = sum(rows, row => row.purchase)
  const expected = sum(rows, row => row.expected)
  const actual = sum(rows, sales)
  const received = sum(rows, payment)
  const estimated = rows.filter(row => row.priceSource === 'outlet').length
  const credits = new Set(rows.flatMap(row => row.pendingCreditIds)).size
  const unconfirmed = rows.filter(row => row.salesTracked && !row.paymentsComplete).length
  const cards = [
    { label: 'Purchase cost', value: cost.value, notes: [
      credits > 0 && 'Before pending credits on ' + countLabel(credits, 'return', 'returns'),
      cost.missing > 0 && countLabel(cost.missing, 'unit cost needed', 'unit costs needed'),
    ] },
    { label: 'Expected sales', value: expected.value, notes: [
      estimated > 0 && 'Includes ' + countLabel(estimated, 'Outlet price estimate', 'Outlet price estimates'),
      expected.missing > 0 && countLabel(expected.missing, 'selling price needed', 'selling prices needed'),
    ] },
    { label: 'Actual sales', value: actual.value, notes: [
      actual.value === null ? 'Sales receipts needed' : actual.missing > 0 && 'Recorded sales so far',
    ] },
    { label: 'Money received', value: received.value, notes: [
      unconfirmed > 0 ? 'Some payments need confirmation' :
        received.value === null ? 'Sales and payments needed' : received.missing > 0 && 'Confirmed payments so far',
    ] },
  ]
  return <section className="weera-totals" aria-label="Weerasiri totals for the selected dates">
    {cards.map(({ label, value, notes }) => <div className="panel weera-metric" key={label}>
      <span>{label}</span>
      <strong><Amount value={value} missing={notes.filter(Boolean).join('. ')}/></strong>
      {notes.some(Boolean) && <small>{notes.filter(Boolean).join(' · ')}</small>}
    </div>)}
  </section>
}

function Report({ branchId }: { branchId: string }) {
  const { online } = useStore()
  const { data, error, live } = useWeerasiri(branchId)
  const [start, setStart] = useState<string>()
  const [to, setTo] = useState(today)
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<string>()
  const report = useMemo(() => data ? buildWeerasiriReport(data) : null, [data])
  const latestDay = report?.rows.reduce((latest, row) => row.dispatch.day > latest ? row.dispatch.day : latest, '')
  const from = start ?? (latestDay || today())
  const registers = data?.feeds.filter(feed => feed.enabled && feed.source === 'register') ?? []
  const outlet = data?.feeds.find(feed => feed.enabled && feed.source === 'outlet')
  const manual = data?.feeds.some(feed => feed.enabled && feed.source === 'manual')
  const delayed = !!data && (!online || !!error || (!!outlet
    && (!outlet.last_seen_at || data.syncedAt - Date.parse(outlet.last_seen_at) > 100_000)) || registers.some(feed =>
    !feed.last_seen_at || data.syncedAt - Date.parse(feed.last_seen_at) > 90_000))
  const rows = (report?.rows ?? []).filter(row => row.dispatch.day >= from && row.dispatch.day <= to
    && row.dispatch.product.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .sort((a, b) => b.dispatch.day.localeCompare(a.dispatch.day) || Date.parse(b.dispatch.at) - Date.parse(a.dispatch.at))

  return <div className="weera-report">
    <section className="panel weera-filters" aria-label="Filter Weerasiri dispatches">
      <div className="weera-filter-fields">
        <label>Dispatch from<input type="date" value={from} max={to} onChange={event => setStart(event.target.value || undefined)}/></label>
        <label>Dispatch to<input type="date" value={to} min={from} max={today()} onChange={event => {
          if (!event.target.value) return
          if (event.target.value < from) setStart(event.target.value)
          setTo(event.target.value)
        }}/></label>
        <label>Product<span className="weera-search"><Search size={17} aria-hidden="true"/>
          <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search products"/>
        </span></label>
      </div>
      <div className="weera-sync" role="status">
        {data && <Badge tone={delayed ? 'warning' : 'success'}>{delayed ? 'Sync delayed' : live ? 'Live' : 'Auto-refresh'}</Badge>}
        {outlet?.last_seen_at && <span>Outlet synced at {time.format(Date.parse(outlet.last_seen_at))} Sri Lanka time</span>}
        {!data && !error && <span>Loading Weerasiri dispatches…</span>}
        {data && !outlet && <span>The Outlet feed is awaiting setup for this branch.</span>}
        {data && !manual && !registers.length && <span>Sales entry is awaiting setup.</span>}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {report && (report.unmatchedSold > 0 || report.unmatchedReturns > 0 || report.unmatchedManual > 0) && <p className="form-note">
        {report.unmatchedSold > 0 && number.format(report.unmatchedSold) + ' register units have no verified stock match. '}
        {report.unmatchedReturns > 0 && number.format(report.unmatchedReturns) + ' supplier return units have no matching dispatch. '}
        {report.unmatchedManual > 0 && number.format(report.unmatchedManual) + ' sales reference a removed dispatch.'}
      </p>}
    </section>
    {rows.length > 0 && <>
      <Totals rows={rows}/>
      <section className="panel weera-dispatches" aria-label="Weerasiri dispatches">
        <header className="weera-list-heading">
          <h2>Dispatches</h2><span>{countLabel(rows.length, 'dispatch', 'dispatches')}</span>
        </header>
        <table className="weera-table" role="table">
          <colgroup><col/><col/><col/><col/><col/><col/><col/><col/></colgroup>
          <thead role="rowgroup"><tr role="row">{['Product', 'Units', 'Unit purchase price', 'Selling price',
            'Purchase cost', 'Expected sales', 'Actual sales', 'Money received'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody role="rowgroup">{rows.map(row => <DispatchRow key={row.dispatch.id} row={row} editableSales={!!manual}
            expanded={expanded === row.dispatch.id} toggle={() => setExpanded(current => current === row.dispatch.id ? undefined : row.dispatch.id)}/>)}</tbody>
        </table>
      </section>
    </>}
    {data && rows.length === 0 && <Empty title="No matching dispatches" description="Choose a different dispatch date range or product."/>}
  </div>
}

function ValueCell({ label, value, note, missing }: { label: string; value: number | null; note?: ReactNode; missing?: string }) {
  return <td className="weera-value" role="cell">
    <span className="weera-mobile-label" aria-hidden="true">{label}</span>
    <Amount value={value} missing={missing}/>{note && <small>{note}</small>}
  </td>
}

function DispatchRow({ row, editableSales, expanded, toggle }: {
  row: DispatchSummary; editableSales: boolean; expanded: boolean; toggle: () => void
}) {
  const id = row.dispatch.id
  const entry = '/purchases/weerasiri/entry'
  const detailId = 'dispatch-' + id
  const creditId = row.pendingCreditIds[0]
  return <>
    <tr className="weera-dispatch" role="row">
      <td className="weera-product" role="cell">
        <button type="button" className="payee-link" onClick={toggle} aria-expanded={expanded} aria-controls={expanded ? detailId : undefined}>
          <span>{row.dispatch.product}</span><ChevronDown size={15} aria-hidden="true"/>
        </button>
        <time dateTime={row.dispatch.day}>{formatDate(row.dispatch.day)}</time>
      </td>
      <td className="weera-units" role="cell"><dl>
        <div><dt>Sent</dt><dd>{number.format(row.sent)}</dd></div>
        <div><dt>Returned</dt><dd>{number.format(row.returned)}</dd></div>
        <div><dt>Sold</dt><dd>{row.salesTracked ? number.format(row.sold) : <span className="weera-dash" aria-label="Sale needed">—</span>}</dd></div>
      </dl></td>
      <ValueCell label="Unit purchase price" value={row.unitPurchase} missing="Unit cost needed"/>
      <ValueCell label="Selling price" value={row.unitSale} note={row.priceSource === 'outlet' ? 'Outlet estimate' : undefined} missing="Selling price needed"/>
      <ValueCell label="Purchase cost" value={row.purchase} note={creditId ? 'Credit pending' : undefined} missing="Unit cost needed"/>
      <ValueCell label="Expected sales" value={row.expected} missing="Selling price needed"/>
      <ValueCell label="Actual sales" value={sales(row)} missing="Sale needed"/>
      <ValueCell label="Money received" value={payment(row)} note={row.received > 0 && !row.paymentsComplete ? 'Partly confirmed' : undefined}
        missing={row.salesTracked ? 'Payment confirmation needed' : 'Sale needed'}/>
    </tr>
    {expanded && <tr className="weera-detail" role="row" id={detailId}><td colSpan={8} role="cell">
      {row.priceSource === 'outlet' && <p>The selling price and expected sales use the Outlet System’s closing price for {formatDate(row.dispatch.day)}.</p>}
      {creditId && <p>Purchase cost includes confirmed credits. {countLabel(row.pendingCreditIds.length, 'return is', 'returns are')} still awaiting a credit amount.</p>}
      {row.bills.length ? <ul>{row.bills.map((bill, index) => <li key={index}>
        Bill {bill.reference} · {saleDate.format(Date.parse(bill.at))} · {number.format(bill.units)} units · <Money value={bill.actual}/> in sales
        {bill.received !== null ? <> · <Money value={bill.received}/> received</> : ' · payment needs confirmation'}
      </li>)}</ul> : <p>Sales receipts for this dispatch can be recorded against its dispatch date.</p>}
      <div className="weera-actions">
        {editableSales && row.available > 0 && <Link className="button small secondary" to={entry + '?dispatch=' + id}>Record sale</Link>}
        {row.priceSource !== 'confirmed' && <Link className="button small secondary" to={entry + '?kind=selling&movement=' + id}>Confirm selling price</Link>}
        {creditId && <Link className="button small secondary" to={entry + '?kind=credit&movement=' + creditId}>Record return credit</Link>}
      </div>
    </td></tr>}
  </>
}

export default function Weerasiri() {
  const { data, branch, demo } = useStore()
  const branchId = branch === 'all' ? data?.branches[0]?.id : branch
  return <div className="weera-page">
    <PageHeading eyebrow="SUPPLIER PURCHASES" title="From Weerasiri" description="BandB dispatches, purchase costs, and sales in LKR."
      action={<div className="weera-actions"><Link className="button secondary" to="/purchases">Supplier purchases</Link>
        <Link className="button primary" to="/purchases/weerasiri/entry">Record sale, price or credit</Link></div>}/>
    {demo ? <Empty title="Live Outlet System report" description="Sign in to the connected CashDesk to view your branch’s dispatches."/> :
      branchId && <Report key={branchId} branchId={branchId}/>}
  </div>
}
