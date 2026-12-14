create extension if not exists pgcrypto;
do $$ begin if not exists(select 1 from pg_roles where rolname='workspace_app') then create role workspace_app nologin; end if; end $$;
grant workspace_app to current_user;
create table organisations(id uuid primary key default gen_random_uuid(),name text not null,mode text not null check(mode in ('demo','test','live')),created_at timestamptz not null default now());
create table memberships(id uuid primary key default gen_random_uuid(),org_id uuid not null references organisations(id),user_id uuid not null,role text not null check(role in ('admin','sales','viewer')),email text,unique(org_id,user_id));
alter table organisations enable row level security;
alter table memberships enable row level security;
create policy org_scope on organisations for select to workspace_app using(id=current_setting('app.org_id',true)::uuid);
create policy membership_scope on memberships for select to workspace_app using(org_id=current_setting('app.org_id',true)::uuid);
grant select on organisations,memberships to workspace_app;
do $$ declare t text; begin
 foreach t in array array['companies','contacts','campaigns','campaign_memberships','agent_versions','knowledge_sources','calls','call_events','threads','messages','templates','tasks','meetings','channel_preferences','suppressions','usage','audit_entries','settings'] loop
 execute format('create table %I (id uuid primary key default gen_random_uuid(),org_id uuid not null references organisations(id),contact_id uuid,data jsonb not null default ''{}'',created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(org_id,id))',t);
 execute format('create index on %I(org_id,created_at desc)',t);
 execute format('create index on %I(org_id,contact_id)',t);
 execute format('alter table %I enable row level security',t);
 execute format('alter table %I force row level security',t);
 execute format('create policy read_scope on %I for select to workspace_app using(org_id=current_setting(''app.org_id'',true)::uuid)',t);
 execute format('create policy insert_scope on %I for insert to workspace_app with check(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true) in (''admin'',''sales''))',t);
 if t <> 'audit_entries' and t <> 'call_events' and t <> 'agent_versions' then
 execute format('create policy update_scope on %I for update to workspace_app using(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true) in (''admin'',''sales'')) with check(org_id=current_setting(''app.org_id'',true)::uuid)',t);
 end if;
 execute format('create policy delete_scope on %I for delete to workspace_app using(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true)=''admin'')',t);
 execute format('grant select,insert,update,delete on %I to workspace_app',t);
 end loop;
 foreach t in array array['companies','contacts','campaigns','campaign_memberships','agent_versions','knowledge_sources','calls','call_events','threads','messages','templates','tasks','meetings','channel_preferences','suppressions','usage','audit_entries','settings'] loop
 execute format('alter table %I add foreign key(org_id,contact_id) references contacts(org_id,id) on delete cascade',t);
 end loop;
end $$;
-- Config requires an administrator even through direct database access.
drop policy insert_scope on settings; drop policy update_scope on settings;
create policy config_insert on settings for insert to workspace_app with check(org_id=current_setting('app.org_id',true)::uuid and current_setting('app.role',true)='admin');
create policy config_update on settings for update to workspace_app using(org_id=current_setting('app.org_id',true)::uuid and current_setting('app.role',true)='admin');
create unique index calls_provider_id on calls((data->>'providerId')) where data->>'providerId' is not null;
create unique index messages_provider_id on messages((data->>'providerId')) where data->>'providerId' is not null;
create unique index one_settings_per_org on settings(org_id);
create unique index one_campaign_member on campaign_memberships(org_id,(data->>'campaignId'),contact_id);
create unique index tool_execution on call_events(org_id,(data->>'toolCallId')) where data->>'toolCallId' is not null;
create table jobs(id uuid primary key default gen_random_uuid(),org_id uuid not null references organisations(id),contact_id uuid,kind text not null,payload jsonb not null default '{}',state text not null default 'queued' check(state in ('queued','leased','succeeded','failed','cancelled','ambiguous')),run_at timestamptz not null default now(),lease_until timestamptz,attempts int not null default 0,idempotency_key text not null,provider_id text,error text,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(org_id,idempotency_key),foreign key(org_id,contact_id) references contacts(org_id,id) on delete cascade);
create index jobs_ready on jobs(run_at) where state='queued';
create index jobs_tenant on jobs(org_id,state);
alter table jobs enable row level security;
create policy jobs_read on jobs for select to workspace_app using(org_id=current_setting('app.org_id',true)::uuid);
create policy jobs_write on jobs for all to workspace_app using(org_id=current_setting('app.org_id',true)::uuid and current_setting('app.role',true) in ('admin','sales')) with check(org_id=current_setting('app.org_id',true)::uuid and current_setting('app.role',true) in ('admin','sales'));
grant select,insert,update,delete on jobs to workspace_app;
create table webhook_receipts(provider text not null,event_key text not null,org_id uuid not null references organisations(id),response jsonb,created_at timestamptz not null default now(),primary key(provider,event_key));
alter table webhook_receipts enable row level security;
create table rate_limits(key text primary key,hits int not null,expires_at timestamptz not null);
alter table rate_limits enable row level security;
-- Explicit relationships inside the flexible, versioned JSON payloads are protected by scoped service code.
-- Contacts are separate people; phone is intentionally NOT unique (shared switchboards).
