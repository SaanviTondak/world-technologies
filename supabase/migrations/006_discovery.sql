-- Company-level prospect discovery, source evidence and durable runs.
do $$ declare t text; begin
 foreach t in array array['discovery_runs','prospects','crawl_hosts'] loop
 execute format('create table %I(id uuid primary key default gen_random_uuid(),org_id uuid not null references organisations(id),contact_id uuid,data jsonb not null default ''{}'',created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(org_id,id),foreign key(org_id,contact_id) references contacts(org_id,id) on delete cascade)',t);
 execute format('create index on %I(org_id,created_at desc)',t);
 execute format('alter table %I enable row level security',t);
 execute format('alter table %I force row level security',t);
 execute format('create policy scoped_read on %I for select to workspace_app using(org_id=current_setting(''app.org_id'',true)::uuid)',t);
 execute format('create policy scoped_write on %I for all to workspace_app using(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true) in (''admin'',''sales'')) with check(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true) in (''admin'',''sales''))',t);
 execute format('grant select,insert,update,delete on %I to workspace_app',t);
 end loop;
end $$;
create unique index one_discovered_business on prospects(org_id,(data->>'host'));
create unique index one_crawl_host on crawl_hosts(org_id,(data->>'host'));
create unique index one_discovered_contact on contacts(org_id,(data->>'discoveryHost')) where data->>'discoveryHost' is not null;
create unique index one_discovery_search_reservation on usage(org_id,(data->>'discoveryJobId')) where data->>'discoveryJobId' is not null;
