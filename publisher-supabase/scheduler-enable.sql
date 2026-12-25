-- Run only in Ramach Publisher project after scheduler migration + Edge Function deployed and verified.
-- First activation requires no authorized/scheduled/in-flight jobs. Existing held approvals stay inert.
begin;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
do $$ begin
 if exists(select 1 from public.publisher_jobs where state in ('scheduled','claimed','attempting')) then
   raise exception 'Review active jobs before first scheduler activation';
 end if;
 if exists(select 1 from cron.job where jobname='ramach-linkedin-text-worker') then
   raise exception 'Scheduler cron already exists; inspect its existing configuration';
 end if;
end $$;
select cron.schedule('ramach-linkedin-text-worker','* * * * *',$job$select publisher_private.scheduler_tick();$job$);
update publisher_private.scheduler_config set enabled=true where singleton;
commit;
-- Verify (safe, secret not selected):
-- select enabled from publisher_private.scheduler_config where singleton;
-- select jobid,jobname,schedule,active from cron.job where jobname='ramach-linkedin-text-worker';
-- Emergency pause: update publisher_private.scheduler_config set enabled=false where singleton;
-- Then, if desired, select cron.unschedule('ramach-linkedin-text-worker');
-- Pause prevents new attempts, but an already attempting external request may finish.
