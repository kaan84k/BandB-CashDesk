# Vercel + Supabase setup

GitHub deploys the code. Supabase must also have the database migrations, and Vercel must have the public connection settings. The local tests do not establish that these external settings have been applied.

## 1. Connect the frontend

In Vercel Project Settings → Environment Variables, configure the Production environment:

| Setting | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | Your Supabase HTTPS project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | The public publishable key, or legacy anon key |

The public variable names supplied by the Supabase/Vercel integration are also accepted; see `.env.example`. Do not copy service-role keys, database passwords, Resend keys, or Cron secrets into frontend variables. Vercel runs Node 24, `npm ci`, and `npm run build`, serving `dist/` with the supplied SPA routing and headers.

Redeploy after changing environment variables: they are compiled into the build. A missing or invalid connection fails a Vercel build with a clear message. For an intentional demonstration only, set `VITE_CASHDESK_DEMO=true`. Local development without settings still opens a labelled demo.

## 2. Apply database migrations

Use the existing Supabase GitHub integration if it manages your production migrations. Migrations live in `supabase/migrations` and must run in filename order. The current app requires all twelve migrations, through `20261217005149_supplier_deliveries.sql`. Apply the schema version 10 migration before deploying this frontend. It links existing purchase expenses to their original purchases without posting any new movements. Refresh open tabs before entering free stock or installment payments.

If the original two migrations are already applied, apply only the pending migrations. If they were run manually, verify and repair their migration-history entries before using CLI automation. Do not rerun existing setup scripts or mark an unapplied migration as applied.

A **Deploy Supabase** GitHub Actions workflow is included as a fallback. It uses the verified Supabase CLI 3.0.0, runs tests first, applies pending remote migrations, and deploys the reminder and staff-invitation functions without Docker. Configure these repository secrets securely:

- `SUPABASE_ACCESS_TOKEN`
- `SUPABASE_DB_PASSWORD`
- `SUPABASE_PROJECT_REF` (the project reference from its URL)

Run the workflow manually from GitHub Actions. To use it automatically on `main`, set repository variable `SUPABASE_DEPLOY_WITH_ACTIONS=true`. Leave that off when the native Supabase integration already owns production migrations, so two systems do not compete. The workflow never adds demo transactions or seeds live financial records.

CLI 3 commands used by the workflow:

```sh
supabase link --project-ref "$SUPABASE_PROJECT_REF" --yes
supabase db push --remote --yes
supabase functions deploy cheque-reminders invite-staff weerasiri-feed --remote="$SUPABASE_PROJECT_REF" --use-api --yes
```

The app's anonymous `cashdesk_health` probe discloses only `app` and `schemaVersion`. Version 10 is required. A missing/stale schema produces a setup message before login, rather than creating a local demo.

## 3. Set up the business owner

In Supabase Authentication → URL Configuration:

- Site URL: `https://band-b-cash-desk.vercel.app`
- Allow the same production URL for confirmation/password-reset redirects.
- Add only the separate preview/development URLs you intend to use.

Create the owner through the app's **New business? Get started** flow or the Supabase Auth dashboard. Email signups must be enabled for app signup; dashboard-created users can sign in without enabling public signup. Verify the email, sign in, and create the business. Enter starting bank/safe balances; opening the first cash day records the starting drawer cash.

This creates a new private company and its cash drawer, bank account, and personal safe. It never attaches a user to someone else's existing company. A new login intended to join an existing cafe accepts an owner invitation from **Team & access**. Creating another business does not grant access to the original.

Existing memberships and financial records remain intact. Existing supplier records are available in Supplier purchases for owners and managers. Staff can submit deliveries without reading the supplier directory or financial history.

## Staff invitations

The owner opens **Team & access**, enters a name and email, and sends an invitation. The `invite-staff` Edge Function verifies the session through Supabase Auth and saves an owner-checked pending invitation before requesting email delivery. Supabase supplies its service-role key only to the function. Auth invitation emails use **Supabase Auth email delivery**, independently of Resend cheque reminders. Configure production SMTP in Supabase Auth for reliable delivery and appropriate email limits.

The function defaults to `https://band-b-cash-desk.vercel.app` for redirects and CORS. For a different deployment, set the server-side `APP_URL` Edge Function secret to its exact HTTPS origin and allow that origin in Supabase Auth URL Configuration. Allow the production URL for invitation redirects as well as confirmation and reset links. No additional browser secrets are needed.

New users open the Auth invite email, choose a password, then explicitly join the business. Existing accounts sign in with the invited, verified email and accept the invitation. The database assigns `staff`; neither the invitation recipient nor the client can choose an owner role or another company. An account already belonging to a cafe cannot be reassigned by an invitation. Pending invitations block accidental new-cafe setup until accepted or declined.

If email delivery fails, the invitation remains saved and the owner sees the failure. Correct Auth email delivery and submit the same address to retry; a sent invitation is reused. An existing login can accept by signing in even without a new invite email. Expired invitations can be replaced after seven days; revoke pending invitations from the team page. Changing a member to Supplier entry limits the account to submitting supplier purchases immediately, and the app refreshes roles on focus and every 30 seconds. The owner cannot demote the final owner; the UI keeps self-role changes disabled to avoid accidental lockout. Existing manager accounts retain their earlier access.

## 4. Optional email reminders

In-app reminders work without an email provider. To send daily emails:

1. Verify a sender domain in Resend.
2. Put `RESEND_API_KEY` and a strong random `REMINDER_CRON_SECRET` in Supabase Edge Function secrets. Supabase supplies the service-role key server-side. None belongs in Vercel frontend settings.
3. Deploy `cheque-reminders`. Its configuration disables JWT verification because it requires a constant-time-checked `x-cron-secret`. Requests without the correct secret are rejected.
4. In Cashflow → Reminders → **Email preferences**, set recipients and the verified sender and enable daily reminders. This saves preferences; it does not send an email or install a scheduler.
5. Enable Supabase Cron (`pg_cron`), `pg_net`, and Vault. In the secure Vault UI, create `cashdesk_reminder_url` (your function URL) and `cashdesk_reminder_cron_secret` (matching the function secret).

Schedule the main run at **08:00 Asia/Colombo**, with retries at 08:20 and 08:40:

```sql
do $setup$
declare job_sql text := $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name='cashdesk_reminder_url'),
    headers := jsonb_build_object('Content-Type','application/json',
      'x-cron-secret',(select decrypted_secret from vault.decrypted_secrets where name='cashdesk_reminder_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$job$;
begin
  perform cron.schedule('cashdesk-cheque-reminders','30 2 * * *',job_sql);
  perform cron.schedule('cashdesk-cheque-reminders-retry-1','50 2 * * *',job_sql);
  perform cron.schedule('cashdesk-cheque-reminders-retry-2','10 3 * * *',job_sql);
end $setup$;
```

Reminders run at 7/3/1 days before due, on the due date, and daily for unresolved overdue/returned cheques. They claim at most 50 per invocation, pace provider requests, and retry stale/failed claims after 15 minutes, at most three attempts per day/stage. Retry requests retain the same provider idempotency key. Reminder processing never moves money or changes cheque status.

Check recent delivery results in Reminders and Cron HTTP outcomes in Supabase. A sent delivery means the provider accepted it; later bounces are monitored in Resend. Configure Supabase Auth's email delivery separately for account confirmations and password resets.

## 5. Verify the deployment

```sh
npm run smoke:deployment -- https://band-b-cash-desk.vercel.app
```

The **Deployment health** GitHub workflow runs after successful deployment-status events and can also be dispatched manually. `CASHDESK_APP_URL` can override the default production URL. It checks page routes, application scripts, the manifest/icons, matching service-worker build, and connected mode. A protected Vercel preview will fail with its HTTP status; use the accessible production URL or the deployment protection settings intended for that preview.

Then sign in and verify the public database health check, owner setup, opening cash, an income/expense, a bank/safe transfer, closing cash, and report download in a designated test cafe. Do not add sample movements to real books. These hosted checks require access to your actual deployment and project.

## Records and backups

Closed cash days are protected. Transfers have two matching movements in one database transaction; sales/expense reports exclude them. Cash count differences are separately recorded and explained. Retrying a confirmed request does not write it again. Financial records remain append-only to app users.

Export backups from Settings, keep them securely, and test restoration. The JSON export covers records visible to your account. Full PostgreSQL/Auth/grant/delivery backups and production restores remain administrator operations; browser restore is deliberately demo-only.

Owner exports include sensitive employee, attendance, salary and contribution records. Managers and supplier entry users cannot read these records. Employees are separate from Auth accounts and business memberships; archiving an employee does not change website access. Employee payments use the existing cashbook validation and request receipts, and each HR payment links to its single expense transaction. The server independently calculates payroll and rejects stale approval totals.

See [Employees, attendance and salary](../README.md#employees-attendance-and-salary) for the owner workflow, attendance rules, configurable EPF/ETF basis and approval/payment distinction. Test this flow in a designated test business before entering live salaries; do not add sample payroll payments to real books.

## Removing business users

An owner opens Team & access, selects the remove icon for another member, and confirms **Remove access**. This revokes business permissions immediately at the database, clears branch access, removes their known email addresses from daily reminder recipients, and cancels pending invitations for that member or created by them. The existing login remains valid, with an access-removed screen on the next app refresh (focus or at most 30 seconds). Records, cheque events and audit history keep their original actor references. Removed members cannot create a second workspace to bypass removal.

Self-removal and removal of the final active owner are rejected. Owners may send a fresh invitation to restore a removed member to the same business as staff, with only the newly selected location access. Existing membership history is not reassigned to another company. Migration 6 changes no existing user’s access until an owner explicitly removes them.

## Weerasiri pilot

Apply the CashDesk migration and deploy the `weerasiri-feed` Edge Function. Apply the matching dispatch-feed migration to the production Outlet Management System PostgreSQL project. It captures live receipts, returns and corrections, and queues the existing BnB movement history. The price feed adds matching Outlet close prices as estimates. Enter confirmed historical BandB selling prices on the CashDesk entry page.

Bind the report to the confirmed CashDesk branch in `cashdesk_weerasiri_feeds`. For the Outlet source, store the SHA-256 hash of a separate random 32-byte token. Add a Vault secret named `cashdesk_weerasiri_outlet_feed` in the Outlet database containing a JSON object with the CashDesk function HTTPS URL and the hex token. Keep the token in Vault and rotate it at both ends together. Enable `use_outlet_cost` only when the buyer confirms that the Outlet cost is the amount charged.

Add a `manual` source with the pilot's first sales date to enable **Record sale or credit**. CashDesk owners and managers record item sales against a Weerasiri dispatch, confirm customer receipts and supplier credits, and can amend an existing bill with an audit trail. Purchase cost equals units sold multiplied by the unit purchase price. Enter an explicit zero if no supplier credit or customer payment is due. An unconfirmed customer payment can be left blank.

For an automatic register integration, provision separate scoped credentials per register and validate product IDs, opening stock and the start date before enabling it. Reconcile the transition at the bill level to avoid importing sales that were already entered manually.

Confirm the branch receives dispatches, and compare the four totals with actual credits, receipts and payments. A pilot operator can leave the report open on a second device to time the confirmed updates. To pause incoming dispatches, disable the Outlet feed and remove its Vault configuration. Its outbox retains unsent records for later replay.
