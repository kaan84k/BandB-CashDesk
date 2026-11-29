import { useRef, useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { attendanceLabels, attendanceStatuses, attendanceReminder, type Attendance } from '../lib/employment'
import { formatDate } from '../lib/domain'
import { useStore } from '../lib/store'
import { errorMessage } from './EntryForm'
import { Badge, PanelHeading } from './ui'

export function AttendanceReminder({currentDay}: {currentDay: string}) {
  const {data, user, busy, execute, notify, online, syncError} = useStore()
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState<string | null>(null)
  const requests = useRef(new Map<string, string>())
  if (!data || user?.role !== 'owner') return null
  const day = selected || currentDay
  const {unmarked, locked, marked, earliest} = attendanceReminder(data.employment, day)
  const mark = async (employeeId: string, status: Attendance['status']) => {
    setError('')
    setSaving(employeeId)
    const key = `${employeeId}/${day}/${status}`
    const id = requests.current.get(key) ?? crypto.randomUUID()
    requests.current.set(key, id)
    try {
      const synced = await execute({type: 'setAttendance', requestId: id, payload: {id, employeeId, from: day, to: day, status, note: ''}})
      requests.current.delete(key)
      notify(synced ? 'Attendance recorded.' : 'Attendance saved. Refresh to update the reminder.')
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(null)
    }
  }
  return <section className="panel attendance-reminders" aria-label="Attendance reminders">
    <PanelHeading title="Attendance" action={<label className="cashbook-field">Attendance date<input type="date" value={day} min={earliest && earliest <= currentDay ? earliest : undefined} max={currentDay} disabled={busy} onChange={e => {if (e.target.value > currentDay) return;setSelected(e.target.value);setError('')}}/></label>}/>
    {error && <div className="form-error attendance-reminder-error" role="alert">{error}</div>}
    {unmarked.length > 0 ? <div className="attendance-notification">
      <div className="attendance-notification-heading"><span className="reminder-item-icon sand"><CalendarClock size={20}/></span>
        <div><h3>{day === currentDay ? 'Today’s attendance is unmarked' : `Unmarked attendance for ${formatDate(day)}`}</h3>
          <p>Choose a status to record attendance.</p></div>
        <Badge tone="warning">{unmarked.length} {unmarked.length === 1 ? 'employee' : 'employees'}</Badge>
      </div>
      <ul className="attendance-quick-list">{unmarked.map(employee => <li key={employee.id}>
        <strong>{employee.name}</strong>
        <select aria-label={`Attendance for ${employee.name}`} value="" disabled={busy || !online || Boolean(syncError)}
          onChange={e => {if (e.target.value) void mark(employee.id, e.target.value as Attendance['status'])}}>
          <option value="" disabled>{saving === employee.id ? 'Saving…' : 'Choose status'}</option>
          {attendanceStatuses.map(status => <option key={status} value={status}>{status === 'half_day' ? 'Half day' : attendanceLabels[status]}</option>)}
        </select>
      </li>)}</ul>
    </div> : <p className="page-note attendance-reminder-empty" role="status">{marked ? 'All available attendance has been recorded for this date.' : 'No attendance to mark for this date.'}</p>}
    {locked > 0 && <p className="page-note attendance-reminder-empty">{locked === 1 ? 'One employee has' : `${locked} employees have`} unmarked attendance protected by approved payroll.</p>}
  </section>
}
