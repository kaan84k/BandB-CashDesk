import { useState, type FormEvent } from 'react'
import { ArrowLeftRight, LockKeyhole, Plus, Wallet } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { useScope, useStore } from '../lib/store'
import { formatDate, parseMoney, today, type Command } from '../lib/domain'
import { personalBalance, personalMonthlyReport, type PersonalEntry } from '../lib/cashbooks'
import { errorMessage } from '../components/EntryForm'
import { Badge, Empty, Modal, Money, PageHeading, PanelHeading } from '../components/ui'

type Form = 'account' | 'expense' | 'withdrawal'
type Allocation = { withdrawal: PersonalEntry; remaining: number }
const formTitles = {account: 'Add personal account', expense: 'Record personal expense', withdrawal: 'Record owner withdrawal'}

export default function Personal() {
  const {personal, accounts} = useScope()
  const {user} = useStore()
  const [search, setSearch] = useSearchParams()
  const withdrawalId = search.get('withdrawal')
  const withdrawal = withdrawalId ? personal.entries.find(entry => entry.id === withdrawalId && entry.kind === 'withdrawal') : undefined
  const [month, setMonth] = useState(() => (withdrawal?.date ?? today()).slice(0, 7))
  const [form, setForm] = useState<Form | null>(null)
  const [allocationId, setAllocationId] = useState<string | null>(null)
  const report = personalMonthlyReport(personal, month)
  const hasAccounts = personal.accounts.length > 0
  const spending = withdrawal ? personal.entries.filter(entry => entry.withdrawalId === withdrawal.id)
    .sort((a, b) => b.date.localeCompare(a.date)) : []
  const allocated = spending.reduce((sum, entry) => sum + entry.amount, 0)

  const openWithdrawal = (id: string) => {
    setAllocationId(null)
    setSearch({withdrawal: id})
  }
  const closeWithdrawal = () => {
    setAllocationId(null)
    setSearch({}, {replace: true})
  }

  return <>
    <PageHeading eyebrow="PERSONAL CASHBOOK" title="Your personal cashbook." description="Track your spending and balances in this private space."
      action={<div className="heading-actions">
        {user?.role === 'owner' && hasAccounts && accounts.length > 0 && <button className="button secondary" onClick={() => setForm('withdrawal')}><ArrowLeftRight size={16}/>Owner withdrawal</button>}
        {hasAccounts && <button className="button primary" onClick={() => setForm('expense')}><Plus size={17}/>Record personal expense</button>}
      </div>}/>
    <div className="reminder-status"><span className="notification-live"><LockKeyhole size={15}/> Private to your login</span></div>
    <section className="panel">
      <PanelHeading title="Personal balances" action={<button className="button secondary small" onClick={() => setForm('account')}><Plus size={16}/>Add personal account</button>}/>
      {hasAccounts ? <div className="summary-row personal-balances">
        <div><div><small>Total personal balance</small><strong><Money value={personalBalance(personal)}/></strong></div></div>
        {personal.accounts.map(a => <div key={a.id}><div><small>{a.name}</small><strong><Money value={personalBalance(personal, a.id)}/></strong></div></div>)}
      </div> : <Empty title="Set up your first personal account" description="Add a wallet or bank account and enter its starting balance." action={<Wallet size={22}/>}/>}
    </section>
    {hasAccounts && <>
      <section className="panel">
        <PanelHeading title="Monthly report" action={<label className="cashbook-field">Report month<input type="month" value={month} max={today().slice(0, 7)} onChange={e => {if (e.target.value) setMonth(e.target.value)}}/></label>}/>
        <div className="summary-row personal-balances">
          <div><div><small>Opening balance</small><strong><Money value={report.opening}/></strong></div></div>
          <div><div><small>From business</small><strong><Money value={report.received}/></strong></div></div>
          <div><div><small>Personal expenses</small><strong><Money value={report.spent}/></strong></div></div>
          <div><div><small>Closing balance</small><strong><Money value={report.closing}/></strong></div></div>
        </div>
      </section>
      {report.categories.length > 0 && <section className="panel">
        <PanelHeading title="Spending by category"/>
        <div className="table-scroll"><table><thead><tr><th>Category</th><th className="text-right">Total</th></tr></thead>
          <tbody>{report.categories.map(([category, amount]) => <tr key={category}><td>{category}</td><td className="text-right"><Money value={amount}/></td></tr>)}</tbody>
        </table></div>
      </section>}
      <section className="panel">
        <PanelHeading title="Monthly entries"/>
        {report.entries.length ? <div className="table-scroll"><table><thead><tr><th>Description</th><th>Payment account</th><th>Date</th><th className="text-right">Amount</th></tr></thead>
          <tbody>{report.entries.map(entry => {
            const {withdrawalId} = entry
            return <tr key={entry.id}>
              <td>
                <strong>{entry.description}</strong>
                <small className="cell-note">{entry.kind === 'withdrawal' ? <Badge>Owner withdrawal</Badge> : entry.category}</small>
                {entry.kind === 'withdrawal' ? <button type="button" className="text-link" onClick={() => openWithdrawal(entry.id)}>View spending</button> : null}
                {withdrawalId ? <button type="button" className="text-link" onClick={() => openWithdrawal(withdrawalId)}>View transfer</button> : null}
              </td>
              <td>{personal.accounts.find(a => a.id === entry.accountId)?.name}</td><td className="nowrap">{formatDate(entry.date)}</td>
              <td className="text-right nowrap"><Money value={entry.kind === 'expense' ? -entry.amount : entry.amount} sign/></td>
            </tr>
          })}</tbody>
        </table></div> : <Empty title="No entries for this month" description="Personal expenses and owner withdrawals will appear here."/>}
      </section>
    </>}
    {form && !withdrawal && <PersonalEntryForm key={form} kind={form} onClose={() => setForm(null)} onDate={date => setMonth(date.slice(0, 7))}/>}
    {withdrawal && (allocationId === withdrawal.id
      ? <PersonalEntryForm key={withdrawal.id} kind="expense" allocation={{withdrawal, remaining: withdrawal.amount - allocated}}
          onClose={() => setAllocationId(null)} onDate={date => setMonth(date.slice(0, 7))}/>
      : <WithdrawalSpending withdrawal={withdrawal} spending={spending} allocated={allocated}
          accountName={personal.accounts.find(account => account.id === withdrawal.accountId)?.name ?? 'Personal account'}
          onAdd={() => setAllocationId(withdrawal.id)} onClose={closeWithdrawal}/>)}
  </>
}

function WithdrawalSpending({withdrawal, spending, allocated, accountName, onAdd, onClose}: {
  withdrawal: PersonalEntry; spending: PersonalEntry[]; allocated: number; accountName: string
  onAdd: () => void; onClose: () => void
}) {
  const remaining = withdrawal.amount - allocated
  return <Modal open title="Transfer from business" description={`${accountName} · ${formatDate(withdrawal.date)}`} onClose={onClose}>
    <div className="entry-form">
      <div className="detail-grid">
        <div><small>Transferred</small><strong><Money value={withdrawal.amount}/></strong></div>
        <div><small>Allocated</small><strong><Money value={allocated}/></strong></div>
        <div><small>Remaining from transfer</small><strong><Money value={remaining}/></strong></div>
      </div>
      {spending.length ? <div className="table-scroll"><table aria-label="Expenses from this transfer">
        <thead><tr><th>Expense</th><th>Date</th><th className="text-right">Amount</th></tr></thead>
        <tbody>{spending.map(entry => <tr key={entry.id}><td><strong>{entry.description}</strong><small className="cell-note">{entry.category}</small></td>
          <td className="nowrap">{formatDate(entry.date)}</td><td className="text-right nowrap"><Money value={entry.amount}/></td></tr>)}</tbody>
      </table></div> : <p className="form-note">Add an expense to track how you spent this transfer.</p>}
      <div className="form-footer">
        <button type="button" className="button secondary" onClick={onClose}>Close</button>
        <button type="button" className="button primary" disabled={remaining === 0} onClick={onAdd}><Plus size={17}/>Add expense</button>
      </div>
    </div>
  </Modal>
}

function PersonalEntryForm({kind, allocation, onClose, onDate}: {kind: Form; allocation?: Allocation; onClose: () => void; onDate: (date: string) => void}) {
  const {personal, accounts} = useScope()
  const {busy, execute, notify, online, syncError} = useStore()
  const [id] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    const fields = new FormData(event.currentTarget)
    const value = (name: string) => String(fields.get(name) ?? '').trim()
    try {
      let command: Command
      if (kind === 'account') {
        command = {type: 'addPersonalAccount', payload: {id, name: value('name'), openingBalance: parseMoney(value('opening'), true)}}
      } else {
        const entry = {id, date: value('date'), accountId: allocation?.withdrawal.accountId ?? value('account'), amount: parseMoney(value('amount'))}
        if (kind === 'expense') {
          command = {type: 'addPersonalExpense', payload: {...entry, category: value('category'), description: value('description'),
            ...(allocation && {withdrawalId: allocation.withdrawal.id})}}
        } else {
          const source = accounts.find(a => a.id === value('businessAccount'))
          if (!source) throw new Error('Choose a business account')
          command = {type: 'addOwnerWithdrawal', payload: {...entry, branchId: source.branchId, businessAccountId: source.id}}
        }
      }
      const synced = await execute(command)
      if (command.type !== 'addPersonalAccount') onDate(command.payload.date)
      notify(synced ? 'Saved to your personal cashbook.' : 'Saved. Refresh to see your updated cashbook.')
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  return <Modal open title={allocation ? 'Add expense from transfer' : formTitles[kind]} description={kind === 'withdrawal' ? 'Move money from a business account to your personal cashbook.' : 'Only you can see this personal record.'} onClose={() => {if (!busy) onClose()}}>
    <form className="entry-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      {kind === 'account' ? <>
        <label>Personal account name<input name="name" maxLength={160} required placeholder="e.g. Wallet or savings"/></label>
        <label>Starting balance (LKR)<input name="opening" inputMode="decimal" defaultValue="0.00" required/></label>
      </> : <>
        {allocation && <p className="form-note"><Money value={allocation.remaining}/> remaining from this transfer.</p>}
        <div className="form-grid"><label>Date<input name="date" type="date" defaultValue={today()} min={allocation?.withdrawal.date} max={today()} required/></label>
          <label>Amount (LKR)<input name="amount" inputMode="decimal" required placeholder="0.00"/></label></div>
        {kind === 'withdrawal' && <label>Business account<select name="businessAccount" required>{accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}
        {!allocation && <label>{kind === 'expense' ? 'Payment account' : 'Personal account'}<select name="account" required>{personal.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}
        {kind === 'expense' && <>
          <label>Category<input name="category" maxLength={160} required placeholder="e.g. Groceries"/></label>
          <label>Description<input name="description" maxLength={160} required/></label>
        </>}
      </>}
      <div className="form-footer"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="button primary" disabled={busy || !online || Boolean(syncError)}>{busy ? 'Saving…' : 'Save ' + (kind === 'account' ? 'account' : kind)}</button></div>
    </form>
  </Modal>
}
