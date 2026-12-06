import { useState, type FormEvent } from 'react'
import { ArrowLeftRight, LockKeyhole, Plus, Wallet } from 'lucide-react'
import { useScope, useStore } from '../lib/store'
import { formatDate, parseMoney, today, type Command } from '../lib/domain'
import { personalBalance, personalMonthlyReport } from '../lib/cashbooks'
import { errorMessage } from '../components/EntryForm'
import { Empty, Modal, Money } from '../components/ui'
import '../personal.css'

type Form = 'account' | 'expense' | 'withdrawal'
const formTitles = {account: 'Add personal account', expense: 'Record personal expense', withdrawal: 'Record owner withdrawal'}

export default function Personal() {
  const {personal, accounts} = useScope()
  const {user} = useStore()
  const [month, setMonth] = useState(today().slice(0, 7))
  const [form, setForm] = useState<Form | null>(null)
  const report = personalMonthlyReport(personal, month)
  const hasAccounts = personal.accounts.length > 0

  return <div className="personal-dashboard">
    <header className="personal-header">
      <div>
        <p className="personal-privacy"><LockKeyhole size={14} aria-hidden="true"/>Private to your login</p>
        <h1>Your personal cashbook.</h1>
      </div>
      {hasAccounts && <div className="personal-actions">
        {user?.role === 'owner' && accounts.length > 0 && <button className="button secondary" onClick={() => setForm('withdrawal')}><ArrowLeftRight size={16}/>Owner withdrawal</button>}
        <button className="button primary" onClick={() => setForm('expense')}><Plus size={17}/>Record personal expense</button>
      </div>}
    </header>
    <section className="panel personal-panel" aria-labelledby="personal-balances-heading">
      <header className="personal-panel-heading">
        <h2 id="personal-balances-heading">Personal balances</h2>
        <button className="button secondary small" onClick={() => setForm('account')}><Plus size={16}/>Add personal account</button>
      </header>
      {hasAccounts ? <div className="personal-balance-grid">
        <dl className="personal-total">
          <div>
            <dt><Wallet size={16} aria-hidden="true"/>Total personal balance</dt>
            <dd><Money value={personalBalance(personal)}/></dd>
          </div>
        </dl>
        <dl className="personal-account-grid">
          {personal.accounts.map(account => <div key={account.id}>
            <dt>{account.name}</dt>
            <dd><Money value={personalBalance(personal, account.id)}/></dd>
          </div>)}
        </dl>
      </div> : <Empty title="Set up your first personal account" description="Add a wallet or bank account and enter its starting balance."/>}
    </section>
    {hasAccounts && <section className="personal-month" aria-labelledby="personal-month-heading">
      <div className="panel personal-panel">
        <header className="personal-panel-heading">
          <h2 id="personal-month-heading">Monthly report</h2>
          <label className="cashbook-field">Report month<input type="month" value={month} max={today().slice(0, 7)} onChange={e => {if (e.target.value) setMonth(e.target.value)}}/></label>
        </header>
        <dl className="personal-month-metrics">
          <div><dt>Opening balance</dt><dd><Money value={report.opening}/></dd></div>
          <div><dt>From business</dt><dd><Money value={report.received}/></dd></div>
          <div><dt>Personal expenses</dt><dd><Money value={report.spent}/></dd></div>
          <div className="personal-closing"><dt>Closing balance</dt><dd><Money value={report.closing}/></dd></div>
        </dl>
      </div>
      <div className={'personal-activity' + (report.categories.length > 0 ? ' has-categories' : '')}>
        <section className="panel personal-panel" aria-labelledby="personal-entries-heading">
          <header className="personal-panel-heading"><h2 id="personal-entries-heading">Monthly entries</h2></header>
          {report.entries.length ? <ul className="personal-entries" role="list">
            {report.entries.map(entry => <li key={entry.id}>
              <div className="personal-entry-label">
                <strong>{entry.description}</strong>
                {entry.kind === 'expense' && <small>{entry.category}</small>}
              </div>
              <div className="personal-entry-context">
                <span>{personal.accounts.find(account => account.id === entry.accountId)?.name}</span>
                <time dateTime={entry.date}>{formatDate(entry.date)}</time>
              </div>
              <div className={'personal-entry-amount' + (entry.kind === 'withdrawal' ? ' personal-entry-inflow' : '')}>
                <Money value={entry.kind === 'expense' ? -entry.amount : entry.amount} sign/>
              </div>
            </li>)}
          </ul> : <Empty title="No entries for this month" description="Personal expenses and owner withdrawals will appear here."/>}
        </section>
        {report.categories.length > 0 && <section className="panel personal-panel" aria-labelledby="personal-categories-heading">
          <header className="personal-panel-heading"><h2 id="personal-categories-heading">Spending by category</h2></header>
          <dl className="personal-categories">
            {report.categories.map(([category, amount]) => <div key={category}><dt>{category}</dt><dd><Money value={amount}/></dd></div>)}
          </dl>
        </section>}
      </div>
    </section>}
    {form && <PersonalEntryForm key={form} kind={form} onClose={() => setForm(null)} onDate={date => setMonth(date.slice(0, 7))}/>}
  </div>
}

function PersonalEntryForm({kind, onClose, onDate}: {kind: Form; onClose: () => void; onDate: (date: string) => void}) {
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
        const entry = {id, date: value('date'), accountId: value('account'), amount: parseMoney(value('amount'))}
        if (kind === 'expense') {
          command = {type: 'addPersonalExpense', payload: {...entry, category: value('category'), description: value('description')}}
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
  return <Modal open title={formTitles[kind]} description={kind === 'withdrawal' ? 'Move money from a business account to your personal cashbook.' : 'Only you can see this personal record.'} onClose={() => {if (!busy) onClose()}}>
    <form className="entry-form" onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      {kind === 'account' ? <>
        <label>Personal account name<input name="name" maxLength={160} required placeholder="e.g. Wallet or savings"/></label>
        <label>Starting balance (LKR)<input name="opening" inputMode="decimal" defaultValue="0.00" required/></label>
      </> : <>
        <div className="form-grid"><label>Date<input name="date" type="date" defaultValue={today()} max={today()} required/></label>
          <label>Amount (LKR)<input name="amount" inputMode="decimal" required placeholder="0.00"/></label></div>
        {kind === 'withdrawal' && <label>Business account<select name="businessAccount" required>{accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}
        <label>{kind === 'expense' ? 'Payment account' : 'Personal account'}<select name="account" required>{personal.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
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
