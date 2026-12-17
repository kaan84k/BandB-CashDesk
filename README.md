# Cashflow — business cashbook

A simple cashbook for independent businesses. Track daily cash, bank deposits, money in your personal safe, and cheques. Amounts are in LKR and dates use Sri Lanka time.

## Your daily routine

1. **Open day:** count the cash in your drawer and record the opening balance.
2. **Record income and expenses:** sales, supplier purchases, rent, bills, and other money paid or received.
3. **Move money:** record a deposit to the bank, money kept in your safe, or money brought back to the drawer.
4. **Track cheques:** record issued/received cheques and confirm their bank status. Upcoming, overdue, and returned cheques appear in Reminders.
5. **Close day:** count your closing cash. Any difference from the expected amount is recorded separately, with your note.
6. **Reports:** view and export opening/closing cash, cash flow, bank/safe transfers, and cheques as PDF or Excel. PDFs use landscape A4 grids, embedded Poppins, aligned decimal amounts, repeated column headings and page numbers.

Delivery quantities are recorded per purchase. Cashflow does not maintain a stock-on-hand balance or a product cost catalog.

## Owner and supplier entry logins

Owners use the full cashbook, balances, reminders, reports, backups and team settings. Invite a teammate from **Team & access** using their own email. They accept the invitation to join the **same business** with Supplier entry access. New users set a password through Supabase Auth’s invitation email; existing users sign in to accept. Invitations expire after 7 days and can be revoked. Owners can remove a teammate from **Team & access** after confirmation. Access is revoked in the database, existing entries and audit history are retained, and the person disappears from the active team. Owners cannot remove themselves or leave the business without an active owner. A fresh invitation restores access to the same business as Supplier entry staff; removing access does not delete the person’s login.

Staff with **Supplier entry** access can record new paid, partially paid, unpaid and free deliveries. Each payment posts a linked expense automatically. Database permissions reserve purchase history, later payments and the rest of the cashbook for owners and managers. Only owners manage invitations and team roles.

## Employees, attendance and salary

The owner opens **Employees & salary** to manage employee records without creating website logins. Add a monthly salary or daily wage, mark attendance and paid/unpaid leave, then review and approve the monthly salary. Inactive employees keep their history. A paid-leave allowance is an optional tracking reference; the app does not assign statutory entitlements.

Monthly pay uses the reviewed working-day divisor and scheduled days, with deductions for marked unpaid absence. Unmarked dates do not reduce monthly pay; daily wages pay only marked paid units. Review the schedule for a joining month. Half days count as half paid and half unpaid. Attendance corrections require a note and are retained in private history.

Enable EPF and/or ETF per employee when applicable. Defaults are employee EPF **8%**, employer EPF **12%**, and employer ETF **3%**; rates are editable. Review eligible earnings before approval. Employer contributions are additional business costs and do not reduce take-home pay. Approved runs preserve the employee’s rates, attendance and calculation, even after profile changes.

Approval locks that month’s attendance and does not move money. Record full or partial salary, EPF and ETF payments when actually paid; each creates one cashbook expense. Salary advances are expenses when paid, and can be allocated as deductions or carried forward. An advance deduction does not create another expense. Void an unpaid run with a reason to correct it; runs with payments retain their approved history. Download a salary slip or the monthly attendance, salary and contributions report as a PDF.

Employee records and payroll are private to business owners, enforced by database permissions. Managers retain their financial cashbook access but cannot read employee details; supplier entry users cannot access employee records.

## Personal cashbook and supplier purchases

Use the **Business / Personal** switch to open your private cashbook. Owners and managers can add personal payment accounts, enter expenses, and review a monthly report by category. An owner can move money from a business account into a personal account with **Owner withdrawal**. Both balances update together. The withdrawal is shown separately from business operating expenses, and connected business backups exclude personal records.

Open **Reminders** to see active employees with unmarked attendance and select a status for each employee. Choose an earlier date to fill gaps from each employee’s joining date. Approved salary months remain locked.

Open **Supplier purchases** or select **Supplier purchase** from Today or Cashbook. Owners and managers can register a supplier and sales rep under **Suppliers**. Staff can still enter a name directly. Cashflow links a unique matching registered name for the location without sharing the supplier list with staff.

1. Enter the invoice or delivery reference. Use the same purchase for every payment. Cashflow checks references for duplicates per supplier and location.
2. Enter one line per product. If you buy 10 bottles at LKR 120 and get 2 more free, enter 10 billed and 2 free. The **Deliveries** log shows 12 received, LKR 1,200 billed and an effective cost of LKR 100 per bottle. Record a different free product on its own line with zero billed units. A completely free delivery requires a reference and creates no expense.
3. Choose **Paid**, **Partially paid** or **Unpaid**. For credit purchases you can enter a due date. Paying LKR 500 on that LKR 1,200 invoice leaves LKR 700 outstanding.
4. In **Invoices**, select the supplier on the invoice to see past payments or record another installment. Only amounts paid appear in the cashbook. Cash drawer payments require an open cash day. Avoid recording the same payment again as a separate expense.

## Important money rules

- Transfers move money between accounts. They do **not** count as sales or expenses, and do not change your total money.
- Opening and closing cash counts are separate from income/expenses. Count differences are visible adjustments, never hidden changes.
- A closed cash day cannot receive new cash entries. Record corrections on an open day.
- Registering a cheque does not move bank money. Clearing it records exactly one movement.
- Repeating a save after a lost network response does not record the same movement twice.

## Run locally

Use Node **24** and npm:

```sh
npm ci
npm run dev
```

With no public Supabase settings, local development opens a clearly labelled demo containing fictional cafe records. Demo changes stay in that browser. Existing demo storage and older JSON backups are preserved and supported. Settings provides backup, restore, and reset.

## Vercel + Supabase

The production frontend is intended for <https://band-b-cash-desk.vercel.app>.

Set these public variables in Vercel (or use the supported Supabase integration aliases):

```text
VITE_SUPABASE_URL
VITE_SUPABASE_PUBLISHABLE_KEY
```

`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_ANON_KEY`, and `VITE_SUPABASE_ANON_KEY` are accepted. Only public settings are included in the browser bundle. Secret/service-role keys are rejected as frontend keys.

Vercel builds require a configured Supabase connection. An intentional hosted demo requires `VITE_CASHDESK_DEMO=true`; a production build no longer silently falls back to browser-only records.

Apply the migrations in `supabase/migrations` through the native Supabase GitHub integration or the supplied deployment workflow. **Schema version 10** adds free deliveries and installment payments while retaining the staff entry restrictions. The app checks this before opening a connected cashbook. Do not reapply scripts already recorded in migration history.

For a new cafe, sign up or create an Auth user, verify the email, sign in, and complete the short cafe setup. Enter starting bank/safe balances; count your cash drawer when opening the first day. Owners invite teammates from **Team & access**. No sample transactions are uploaded to a connected business.

See [deployment and reminder setup](docs/deployment.md) for the exact remaining service settings, migration automation, and optional daily emails.

## Checks

```sh
npm run build
npm test
npm run test:e2e
npm run smoke:deployment -- https://band-b-cash-desk.vercel.app
```

Build before browser tests. They use system Chromium when present, or `PLAYWRIGHT_CHROMIUM_PATH`. Otherwise install Playwright Chromium once. Tests cover the business cash routine, transfers, cash counts, cheque clearance, reports, permissions, first-owner setup, password recovery, connection failures, employee attendance, payroll calculations, contributions, actual payments and duplicate-safe retries. Connected browser tests use an isolated mock; SQL tests execute the real migrations in embedded PostgreSQL.

GitHub runs checks on pushes and PRs. A deployment-health workflow checks Vercel assets, direct page routes, PWA files, and whether the deployment is connected rather than in demo mode. `/health.json` reports the build revision and required database version; it contains no keys and does not claim that the database is reachable.

PDFs embed the official Poppins Regular and SemiBold fonts under the [SIL Open Font License](public/licenses/Poppins-OFL.txt). PDF checks parse the generated documents to verify financial totals, pagination, complete records and printable bounds.
