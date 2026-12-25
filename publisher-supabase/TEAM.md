# Ramach team Telegram — source-ready, not deployed

Use only Supabase project `siagiqpnozynunfeavcv`. Existing owner allowlist `publisher_private.workspace_owner` is reused. No employee records, task text, tokens, or secrets are committed. The only public page is a generic Auth shell.

## Deploy
1. Apply `team-migration.sql` to the specified project; do not apply elsewhere. SQL assumes foundation migration and pgcrypto in extensions. All operational tables live in unexposed team_private schema, RLS enabled; no public table privileges.
2. Deploy the **same** standalone file `functions/team-telegram.ts` twice as `team-telegram-admin` and `team-telegram-webhook`: entrypoint `index.ts`, verify_jwt=false, file content from the source. Admin verifies live authenticated owner/session through RPC. Webhook verifies Telegram's secret token against DB, with atomic Update ID deduplication.
3. Supabase secret TELEGRAM_BOT_TOKEN was entered privately by owner. Do not print/read it or put it into GitHub. Verify missing-auth POST to each endpoint is HTTP 401. Do not send valid synthetic Telegram commands to production. Before enabling, verify private schemas inaccessible, service RPC permission restricted, and no members/tasks/deliveries exist.
4. After UI release, owner logs in to `publisher-supabase/team.html` and clicks “بررسی هویت و فعال‌سازی وب‌هوک بات”. Admin calls Telegram getMe and confirms exact username RamachTaskAssistantBot, then configures official setWebhook for https://siagiqpnozynunfeavcv.supabase.co/functions/v1/team-telegram-webhook with private 256-bit random secret and allowed_updates message; verifies via getWebhookInfo, then sets enabled. No message is sent in setup.
5. Owner creates a one-use link (192-bit random, SHA-256 at rest, 24h), shares manually to intended employee. Employee starts the bot in private conversation; becomes pending and cannot see task details. Owner confirms that exact Telegram numeric ID out of band with the intended employee, then activates it explicitly. Disabling member prevents future private access and cancels unclaimed approved sends.
6. Owner selects activated employee, creates task (no outbound send), reviews exact body and recipient, and confirms immediate sending. Queue stores the exact immutable body + recipient. Atomic claim transitions approved→attempting only once; no retries if response lost. Unknown result becomes uncertain on next snapshot after two minutes. Employee can also retrieve assigned tasks, change own status, and report via bot. /tasks, /task CODE (full detail and Tehran due date), /status CODE doing|done|blocked, /report CODE متن. Task IDs are random UUIDs. Telegram numeric chat/user match required, no groups or public task disclosure.

No daily scheduled delivery in this MVP: manually approved immediate outbound task messages and employee-triggered task/status/report functions only. Daily reminders, scheduling, richer reporting and moderation can be a second explicit opt-in. No messaging real recipients until owner confirms exact target/task; no automatic invite delivery. Employee reports are received as plain untrusted content, never executed; no HTML or Markdown parse_mode. Telegram messages are not end-to-end encrypted; avoid secrets, contracts, or sensitive data. Disable cannot recall a message already attempting/sent. Review uncertain deliveries manually, never retry automatically.

## SQL security checks (root after deployment)
```sql
select c.relname,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='team_private' and c.relkind='r';
select has_schema_privilege('anon','team_private','USAGE'),has_schema_privilege('authenticated','team_private','USAGE'),has_function_privilege('anon','public.team_owner_status()','EXECUTE'),has_function_privilege('authenticated','public.team_service_ingest(text,bigint,bigint,bigint,text)','EXECUTE');
select (select count(*) from team_private.members) members,(select count(*) from team_private.tasks) tasks,(select count(*) from team_private.delivery) deliveries,(select enabled from team_private.config) enabled;
```
Expected: seven RLS tables, every shown permission false, counts zero, enabled false. Do not select config secret. Test with actual owner session privately only after root reviews; no synthetic valid production webhook calls.

Official docs: https://core.telegram.org/bots/api#setwebhook and https://core.telegram.org/bots/api#sendmessage ; https://supabase.com/docs/guides/functions/auth ; https://supabase.com/docs/guides/database/postgres/row-level-security .
