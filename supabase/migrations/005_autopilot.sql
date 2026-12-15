-- Agent-owned cases and append-only decision evidence share tenant/contact boundaries.
do $$ declare t text; begin
 foreach t in array array['agent_cases','agent_decisions'] loop
 execute format('create table %I(id uuid primary key default gen_random_uuid(),org_id uuid not null references organisations(id),contact_id uuid,data jsonb not null default ''{}'',created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(org_id,id),foreign key(org_id,contact_id) references contacts(org_id,id) on delete cascade)',t);
 execute format('create index on %I(org_id,contact_id,created_at desc)',t);
 execute format('alter table %I enable row level security',t);
 execute format('alter table %I force row level security',t);
 execute format('create policy scoped_read on %I for select to workspace_app using(org_id=current_setting(''app.org_id'',true)::uuid)',t);
 execute format('create policy scoped_write on %I for all to workspace_app using(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true) in (''admin'',''sales'')) with check(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true) in (''admin'',''sales''))',t);
 execute format('grant select,insert,update,delete on %I to workspace_app',t);
 end loop;
end $$;
create unique index one_agent_case on agent_cases(org_id,contact_id);
create unique index one_agent_decision_event on agent_decisions(org_id,(data->>'eventKey'));
create unique index one_intake_event on contacts(org_id,(data->>'intakeEventKey')) where data->>'intakeEventKey' is not null;
