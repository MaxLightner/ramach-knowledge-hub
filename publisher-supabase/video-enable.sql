-- Run only after worker deployed and private staged job verified. No immediate post: date gates in worker.
begin;
do $$ begin
 if exists(select 1 from cron.job where jobname='ramach-linkedin-video-worker') then raise exception 'duplicate cron'; end if;
end $$;
select cron.schedule('ramach-linkedin-video-worker','* * * * *','select publisher_private.video_tick()');
update publisher_private.video_config set enabled=true;
commit;