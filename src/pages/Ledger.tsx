import { useState } from 'react'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, ChevronLeft, ChevronRight, Plus, ShoppingBag } from 'lucide-react'
import { useScope } from '../lib/store'
import { cashbookRows, cashbookSummary, formatDate, isOperating, today, type Snapshot, type Transaction } from '../lib/domain'
import { monthEnd } from '../lib/employment'
import { CafeTable, Money, PageHeading, SearchInput } from '../components/ui'
import type { PageActions } from './Dashboard'
import '../ledger.css'

const sections = [
  ['all', 'All entries'],
  ['income', 'Income'],
  ['expense', 'Expenditure'],
  ['other', 'Other movements'],
] as const
const pageSize = 12
const dateLabel = (date: string) => formatDate(date, {day: 'numeric', month: 'short', year: 'numeric'})

export default function Ledger({onAdd, onTransaction, onTransfer}: PageActions) {
  const data = useScope()
  const currentDay = today()
  const [month, setMonth] = useState(currentDay.slice(0, 7))
  const [range, setRange] = useState<{from: string; to: string} | null>(null)
  const [section, setSection] = useState<typeof sections[number][0]>('all')
  const [search, setSearch] = useState('')
  const [account, setAccount] = useState('all')

  const monthStart = month + '-01'
  const monthLastDay = monthEnd(monthStart)
  const monthToDate = monthLastDay < currentDay ? monthLastDay : currentDay
  const {from, to} = range ?? {from: monthStart, to: monthToDate}
  const periodTitle = range ? `${dateLabel(from)} – ${dateLabel(to)}` : formatDate(monthStart, {month: 'long', year: 'numeric'})
  const summary = cashbookSummary(data, from, to, account)
  const needle = search.trim().toLowerCase()
  const items = cashbookRows(data, account).filter(entry => entry.date >= from && entry.date <= to &&
    `${entry.description} ${entry.category}`.toLowerCase().includes(needle))
  const income = items.filter(entry => isOperating(entry) && entry.type === 'income')
  const expenditure = items.filter(entry => isOperating(entry) && entry.type === 'expense')
  const other = items.filter(entry => !isOperating(entry))
  const accountNames = new Map(data.accounts.map(item => [item.id, item.name]))
  const selection = accountNames.get(account) ?? 'All money accounts'
  const filtering = Boolean(needle)
  const pageKey = JSON.stringify([account, from, to, needle, section])
  const showOperating = section !== 'other'
  const showOther = section === 'other' || (section === 'all' && other.length > 0)

  return <>
    <PageHeading eyebrow="BUSINESS CASHBOOK" title="Your cashbook." description="Review income, expenditure, and counted cash by period."
      action={<div className="heading-actions ledger-actions">
        <button className="button secondary" onClick={() => onAdd('purchase')}><ShoppingBag size={17}/>Supplier purchase</button>
        <button className="button secondary" onClick={() => onAdd('expense')}><ArrowUpRight size={16}/>Record expense</button>
        <button className="button primary" onClick={() => onAdd('income')}><Plus size={17}/>Record income</button>
      </div>}/>

    <section className="panel ledger-controls" aria-label="Cashbook filters">
      <div className="ledger-period-fields">
        {range ? <>
          <label className="ledger-field">From date<input type="date" max={to} value={from} onChange={event => {
            const value = event.target.value
            if (value && value <= to) setRange({from: value, to})
          }}/></label>
          <label className="ledger-field">To date<input type="date" min={from} max={currentDay} value={to} onChange={event => {
            const value = event.target.value
            if (value && value >= from && value <= currentDay) setRange({from, to: value})
          }}/></label>
        </> : <label className="ledger-field">Month<input type="month" value={month} max={currentDay.slice(0, 7)} onChange={event => {
          const value = event.target.value
          if (/^\d{4}-\d{2}$/.test(value) && value <= currentDay.slice(0, 7)) setMonth(value)
        }}/></label>}
        <button type="button" className="text-link ledger-period-toggle" onClick={() => setRange(range ? null : {from, to})}>{range ? 'Use month' : 'Custom range'}</button>
      </div>
      <label className="ledger-field ledger-account">Account
        <select className="small-select" aria-label="Cashbook account" value={account} onChange={event => setAccount(event.target.value)}>
          <option value="all">All money accounts</option>
          {data.accounts.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>
      <SearchInput placeholder="Search cashbook…" value={search} onChange={setSearch}/>
    </section>

    <section className="panel ledger-sheet" aria-labelledby="cashbook-period-heading">
      <header className="ledger-sheet-header">
        <p className="ledger-company">{data.companyName ?? data.branches[0].name}</p>
        <h2 id="cashbook-period-heading">Cashbook for {periodTitle}</h2>
        <p className="ledger-scope">{selection} · LKR</p>
      </header>
      <CashbookSummary summary={summary}/>
      <div className="ledger-toolbar">
        <div className="segmented" role="group" aria-label="Cashbook entries">
          {sections.map(([value, label]) => <button type="button" key={value} aria-pressed={section === value}
            className={section === value ? 'active' : ''} onClick={() => setSection(value)}>{label}</button>)}
        </div>
        <button type="button" className="button secondary small" onClick={() => onTransfer()}><ArrowLeftRight size={16}/>Move money</button>
      </div>
      {showOperating && <div className="ledger-columns" key={pageKey}>
        {section !== 'expense' && <OperatingTable type="income" entries={income} accountNames={accountNames}
          opening={filtering ? undefined : summary.opening} filtering={filtering} onDetail={onTransaction}/>}
        {section !== 'income' && <OperatingTable type="expense" entries={expenditure} accountNames={accountNames}
          filtering={filtering} onDetail={onTransaction}/>}
      </div>}
      {showOther && <OtherMovements key={'other:' + pageKey} entries={other} data={data} onDetail={onTransaction}/>}
    </section>
  </>
}

function CashbookSummary({summary}: {summary: ReturnType<typeof cashbookSummary>}) {
  const {income, expenditure, closing, netOther, count} = summary
  return <section className="ledger-summary" aria-labelledby="cashbook-summary-heading">
    <h3 id="cashbook-summary-heading">Cashbook summary</h3>
    <div className="ledger-summary-grid">
      <dl>
        <div><dt>Income</dt><dd className="positive"><Money value={income}/></dd></div>
        <div><dt>Expenditure</dt><dd><Money value={expenditure}/></dd></div>
        {netOther !== 0 && <div><dt>Net other movements</dt><dd><Money value={netOther} sign/></dd></div>}
        <div className="ledger-balance"><dt>Balance as per cashbook</dt><dd><Money value={closing}/></dd></div>
      </dl>
      <dl>
        <div><dt>Actual cash in hand</dt><dd>{count ? <Money value={count.actual}/> : '—'}</dd></div>
        {count && <div><dt>Expected drawer cash at count</dt><dd><Money value={count.expected}/></dd></div>}
        <div><dt>Cash count difference</dt><dd className={count?.difference ? 'warm' : ''}>{count ? <Money value={count.difference} sign/> : '—'}</dd></div>
        <div className="ledger-count-note">
          <dt className="sr-only">Cash count details</dt>
          <dd>{count ? `${count.kind} · ${count.account} · ${dateLabel(count.date)}` : 'No cash count for this selection'}</dd>
        </div>
      </dl>
    </div>
  </section>
}

function OperatingTable({type, entries, accountNames, opening, filtering, onDetail}: {
  type: Transaction['type']; entries: Transaction[]; accountNames: Map<string, string>;
  opening?: number; filtering: boolean; onDetail: PageActions['onTransaction'];
}) {
  const [page, setPage] = useState(0)
  const currentPage = Math.min(page, Math.max(0, Math.ceil(entries.length / pageSize) - 1))
  const label = type === 'income' ? 'Income' : 'Expenditure'
  const total = entries.reduce((amount, entry) => amount + entry.amount, 0)
  const Icon = type === 'income' ? ArrowDownLeft : ArrowUpRight
  return <section className="ledger-entries" aria-label={label}>
    <h3><span className={`transaction-icon ${type}`}><Icon size={17}/></span>{label}</h3>
    <div className="table-scroll">
      <table className="ledger-table" aria-label={label + ' entries'}>
        <thead><tr><th scope="col">Date</th><th scope="col">Transaction details</th><th scope="col" className="text-right">Amount</th></tr></thead>
        <tbody>
          {opening !== undefined && currentPage === 0 && <tr className="ledger-opening"><td>—</td><th scope="row">Opening balance</th><td className="text-right"><Money value={opening}/></td></tr>}
          {entries.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(entry => <tr key={entry.id}>
            <td className="nowrap"><time dateTime={entry.date}>{formatDate(entry.date)}</time></td>
            <td>
              <button type="button" className="payee-link ledger-entry-link" aria-label={`View ${entry.description}`} onClick={() => onDetail(entry)}>{entry.description}</button>
              <small className="cell-note">{entry.category} · {accountNames.get(entry.accountId)}</small>
            </td>
            <td className="text-right nowrap"><Money value={entry.amount}/></td>
          </tr>)}
        </tbody>
        <tfoot><tr><th scope="row" colSpan={2}>{filtering ? 'Matching' : 'Total'} {label.toLowerCase()}</th><td className="text-right"><Money value={total}/></td></tr></tfoot>
      </table>
    </div>
    {entries.length === 0 && <p className="ledger-empty">{filtering ? 'No matching' : 'No'} {label.toLowerCase()} entries.</p>}
    <LedgerPagination label={label} count={entries.length} page={currentPage} onChange={setPage}/>
  </section>
}

function OtherMovements({entries, data, onDetail}: {
  entries: Transaction[]; data: Snapshot; onDetail: PageActions['onTransaction'];
}) {
  const [page, setPage] = useState(0)
  const currentPage = Math.min(page, Math.max(0, Math.ceil(entries.length / pageSize) - 1))
  return <section className="ledger-other" aria-label="Other movements">
    <h3>Other movements</h3>
    <p className="page-note">Transfers, owner withdrawals, and cash count adjustments.</p>
    {entries.length > 0 ? <CafeTable items={entries.slice(currentPage * pageSize, (currentPage + 1) * pageSize)} data={data} onDetail={onDetail}/> :
      <p className="ledger-empty">No other movements for this selection.</p>}
    <LedgerPagination label="Other movements" count={entries.length} page={currentPage} onChange={setPage}/>
  </section>
}

function LedgerPagination({label, count, page, onChange}: {
  label: string; count: number; page: number; onChange: (page: number) => void;
}) {
  if (count <= pageSize) return null
  const pages = Math.ceil(count / pageSize)
  return <div className="pagination ledger-pagination" aria-label={label + ' pages'}>
    <span>{count} entries</span>
    <div>
      <button type="button" className="icon-button" aria-label={`Previous ${label.toLowerCase()} page`} disabled={page === 0} onClick={() => onChange(page - 1)}><ChevronLeft size={17}/></button>
      <span>{page + 1} of {pages}</span>
      <button type="button" className="icon-button" aria-label={`Next ${label.toLowerCase()} page`} disabled={page + 1 >= pages} onClick={() => onChange(page + 1)}><ChevronRight size={17}/></button>
    </div>
  </div>
}
