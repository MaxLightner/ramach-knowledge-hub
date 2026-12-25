-- Ramach team Telegram MVP: private owner data; employee identity verified by private-chat invite plus owner confirmation.
begin;
create schema team_private;
revoke all on schema team_private from public,anon,authenticated,service_role;
create table team_private.config(singleton boolean primary key default true check(singleton), secret text not null check(secret ~ '^[0-9a-f]{64}$'), bot_id bigint, enabled boolean not null default false);
insert into team_private.config(secret) values(encode(extensions.gen_random_bytes(32),'hex'));
create table team_private.members(id uuid primary key default gen_random_uuid(), name text not null check(length(trim(name)) between 1 and 120), telegram_user bigint unique, telegram_chat bigint unique, state text not null default 'invited' check(state in('invited','pending','active','disabled')), created_at timestamptz not null default now());
create table team_private.invites(hash text primary key, member_id uuid unique not null references team_private.members(id), expires_at timestamptz not null, consumed_at timestamptz);
create table team_private.tasks(id uuid primary key default gen_random_uuid(), member_id uuid not null references team_private.members(id), title text not null check(length(trim(title)) between 1 and 180), detail text not null check(length(detail)<=1200), due_at timestamptz, state text not null default 'todo' check(state in('todo','doing','done','blocked')), created_at timestamptz not null default now());
create table team_private.reports(id bigint generated always as identity primary key, task_id uuid not null references team_private.tasks(id), member_id uuid not null references team_private.members(id), body text not null check(length(trim(body)) between 1 and 1000), created_at timestamptz not null default now());
create table team_private.delivery(id uuid primary key default gen_random_uuid(), task_id uuid unique not null references team_private.tasks(id), member_id uuid not null references team_private.members(id), chat_id bigint not null, body text not null check(length(body)<=1700), state text not null default 'approved' check(state in('approved','attempting','sent','failed','uncertain','cancelled')), approved_at timestamptz not null default now(), attempted_at timestamptz, finished_at timestamptz, provider_id bigint);
create table team_private.updates(update_id bigint primary key, received_at timestamptz not null default now());
alter table team_private.config enable row level security;
alter table team_private.members enable row level security;
alter table team_private.invites enable row level security;
alter table team_private.tasks enable row level security;
alter table team_private.reports enable row level security;
alter table team_private.delivery enable row level security;
alter table team_private.updates enable row level security;
revoke all on all tables in schema team_private from public,anon,authenticated,service_role;
create function team_private.owner_session() returns boolean language sql stable security definer set search_path='' as $$
select exists(select 1 from publisher_private.workspace_owner w join auth.users u on u.id=w.owner_id join auth.sessions s on s.user_id=u.id where w.owner_id=auth.uid() and u.email_confirmed_at is not null and s.id::text=auth.jwt()->>'session_id' and (s.not_after is null or s.not_after>now()));
$$;
create function public.team_owner_status() returns boolean language sql stable security definer set search_path='' as $$select team_private.owner_session()$$;
create function public.team_owner_snapshot() returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not team_private.owner_session() then raise exception 'not authorized'; end if;
 update team_private.delivery set state='uncertain',finished_at=now() where state='attempting' and attempted_at<now()-interval '2 minutes';
 return jsonb_build_object('enabled',(select enabled from team_private.config),'members',coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at desc) from team_private.members m),'[]'), 'tasks',coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at desc) from team_private.tasks t),'[]'),'reports',coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from (select * from team_private.reports order by created_at desc limit 500) r),'[]'),'delivery',coalesce((select jsonb_agg(to_jsonb(d)-'chat_id' order by d.approved_at desc) from team_private.delivery d),'[]'));
end $$;
create function public.team_owner_invite(p_name text) returns jsonb language plpgsql security definer set search_path='' as $$
declare k text; m uuid;
begin
 if not team_private.owner_session() then raise exception 'not authorized'; end if;
 k:=encode(extensions.gen_random_bytes(24),'hex');
 insert into team_private.members(name) values(trim(p_name)) returning id into m;
 insert into team_private.invites(hash,member_id,expires_at) values(encode(extensions.digest(k,'sha256'),'hex'),m,now()+interval '24 hours');
 return jsonb_build_object('member_id',m,'link','https://t.me/RamachTaskAssistantBot?start='||k,'expires_at',now()+interval '24 hours');
end $$;
create function public.team_owner_member(p_id uuid,p_action text,p_telegram_user bigint default null) returns boolean language plpgsql security definer set search_path='' as $$
declare changed boolean;
begin
 if not team_private.owner_session() then raise exception 'not authorized'; end if;
 if p_action='activate' then
 update team_private.members set state='active' where id=p_id and state='pending' and telegram_user=p_telegram_user;
 changed:=found;
 elsif p_action='disable' then
 update team_private.members set state='disabled' where id=p_id and state<>'disabled';
 changed:=found;
 update team_private.delivery set state='cancelled',finished_at=now() where member_id=p_id and state='approved';
 else raise exception 'invalid action'; end if;
 return changed;
end $$;
create function public.team_owner_task(p_member uuid,p_title text,p_detail text,p_due_at timestamptz) returns uuid language plpgsql security definer set search_path='' as $$
declare t uuid;
begin
 if not team_private.owner_session() then raise exception 'not authorized'; end if;
 perform 1 from team_private.members where id=p_member and state='active' for update;
 if not found then raise exception 'member not active'; end if;
 insert into team_private.tasks(member_id,title,detail,due_at) values(p_member,trim(p_title),p_detail,p_due_at) returning id into t;
 return t;
end $$;
create function public.team_owner_approve(p_task uuid,p_member uuid,p_chat bigint,p_exact_body text,p_confirmation text) returns uuid language plpgsql security definer set search_path='' as $$
declare t team_private.tasks; m team_private.members; expected text; j uuid;
begin
 if not team_private.owner_session() or p_confirmation is distinct from 'SEND_EXACT_TASK_TO_VERIFIED_TEAM_MEMBER' then raise exception 'not authorized'; end if;
 select * into t from team_private.tasks where id=p_task;
 select * into m from team_private.members where id=p_member and state='active' for update;
 if t.id is null or m.id is null or t.member_id<>m.id or m.telegram_chat<>p_chat or t.state<>'todo' then raise exception 'invalid destination'; end if;
 expected:='وظیفه جدید: '||t.title||E'\n'||t.detail||E'\nکد: '||t.id::text;
 if p_exact_body is distinct from expected then raise exception 'content changed'; end if;
 insert into team_private.delivery(task_id,member_id,chat_id,body) values(t.id,m.id,m.telegram_chat,expected) returning id into j; return j;
end $$;
create function public.team_owner_claim(p_job uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare d team_private.delivery; m team_private.members;
begin
 if not team_private.owner_session() then raise exception 'not authorized'; end if;
 if not (select enabled from team_private.config) then raise exception 'bot disabled'; end if;
 select * into d from team_private.delivery where id=p_job;
 if d.id is null then return null; end if;
 select * into m from team_private.members where id=d.member_id for update;
 if m.state is distinct from 'active' or m.telegram_chat is distinct from d.chat_id then return null; end if;
 update team_private.delivery set state='attempting',attempted_at=now() where id=p_job and state='approved' returning * into d;
 if not found then return null; end if;
 return jsonb_build_object('chat_id',d.chat_id,'body',d.body);
end $$;
create function public.team_service_finish(p_job uuid,p_state text,p_provider_id bigint) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_state not in('sent','failed','uncertain') or (p_state='sent' and coalesce(p_provider_id,0)<=0) then return false; end if;
 update team_private.delivery set state=p_state,provider_id=case when p_state='sent' then p_provider_id else null end,finished_at=now() where id=p_job and state='attempting'; return found;
end $$;
create function public.team_service_setup(p_action text,p_bot_id bigint default null) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if p_action='secret' then return jsonb_build_object('secret',(select secret from team_private.config)); end if;
 if p_action='enable' and p_bot_id>0 then update team_private.config set bot_id=p_bot_id,enabled=true; return jsonb_build_object('enabled',true); end if;
 raise exception 'invalid setup';
end $$;
create function public.team_service_ingest(p_secret text,p_update bigint,p_user bigint,p_chat bigint,p_text text) returns text language plpgsql security definer set search_path='' as $$
declare m team_private.members; i team_private.invites; v text; cmd text; arg text; tid uuid; reply text;
begin
 if not exists(select 1 from team_private.config where enabled and secret=p_secret) then raise exception 'not authorized'; end if;
 if p_user<=0 or p_user is distinct from p_chat or p_update<0 or length(p_text)>1400 then return null; end if;
 insert into team_private.updates(update_id) values(p_update) on conflict do nothing;
 if not found then return null; end if;
 select * into m from team_private.members where telegram_user=p_user and telegram_chat=p_chat for update;
 if p_text ~ '^/start [a-f0-9]{48}$' and m.id is null then
 select * into i from team_private.invites where hash=encode(extensions.digest(substr(p_text,8),'sha256'),'hex') and consumed_at is null and expires_at>now() for update;
 if i.member_id is null then return 'دعوت‌نامه معتبر نیست.'; end if;
 update team_private.members set telegram_user=p_user,telegram_chat=p_chat,state='pending' where id=i.member_id and state='invited';
 if not found then return 'دعوت‌نامه معتبر نیست.'; end if;
 update team_private.invites set consumed_at=now() where hash=i.hash;
 return 'درخواست عضویت ثبت شد. پس از تأیید مدیر، دسترسی فعال می‌شود.';
 end if;
 if m.state is distinct from 'active' then return null; end if;
 if p_text='/tasks' then
 select string_agg('• '||x.title||' ['||x.state||']'||E'\n'||x.id::text,E'\n\n') into reply from (select id,title,state from team_private.tasks where member_id=m.id and state<>'done' order by created_at desc limit 8) x;
 return coalesce(reply,'وظیفهٔ باز نداری.')||E'\n\n/task CODE برای شرح و موعد\n/status CODE doing|done|blocked\n/report CODE متن گزارش';
 end if;
 if p_text ~* '^/task [a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
 tid:=split_part(p_text,' ',2)::uuid;
 select 'وظیفه: '||t.title||E'\nوضعیت: '||t.state||E'\nموعد (تهران): '||coalesce(to_char(t.due_at at time zone 'Asia/Tehran','YYYY-MM-DD HH24:MI'),'بدون موعد')||E'\nشرح:\n'||t.detail||E'\nکد: '||t.id::text into reply from team_private.tasks t where t.id=tid and t.member_id=m.id;
 return coalesce(reply,'کد وظیفه معتبر نیست.');
 end if;
 if p_text ~ '^/(status|report) [0-9a-fA-F-]{36} ' then
 cmd:=split_part(p_text,' ',1); v:=split_part(p_text,' ',2);
 if v !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then return 'کد نامعتبر است.'; end if;
 tid:=v::uuid; arg:=trim(substr(p_text,length(cmd)+length(v)+3));
 perform 1 from team_private.tasks where id=tid and member_id=m.id for update;
 if not found then return 'کد وظیفه معتبر نیست.'; end if;
 if cmd='/status' and arg in('doing','done','blocked') then update team_private.tasks set state=arg where id=tid and member_id=m.id; return 'وضعیت ثبت شد.'; end if;
 if cmd='/report' and length(arg) between 1 and 1000 then insert into team_private.reports(task_id,member_id,body) values(tid,m.id,arg); return 'گزارش ثبت شد.'; end if;
 return 'دستور یا متن نامعتبر است.';
 end if;
 return 'دستورها: /tasks ، /task CODE ، /status CODE doing|done|blocked ، /report CODE متن گزارش';
end $$;
revoke all on all functions in schema team_private from public,anon,authenticated,service_role;
do $$declare f record; begin for f in select p.oid::regprocedure as sig,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'team_%' loop execute format('revoke all on function %s from public,anon,authenticated,service_role',f.sig); execute format('grant execute on function %s to %I',f.sig,case when f.proname like 'team_owner_%' then 'authenticated' else 'service_role' end); end loop; end $$;
commit;