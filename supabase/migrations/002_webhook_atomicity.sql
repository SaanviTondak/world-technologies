grant select,insert on webhook_receipts to workspace_app;
create policy receipt_read on webhook_receipts for select to workspace_app using(org_id=current_setting('app.org_id',true)::uuid);
create policy receipt_write on webhook_receipts for insert to workspace_app with check(org_id=current_setting('app.org_id',true)::uuid and current_setting('app.role',true)='admin');
create unique index event_dedup_key on call_events(org_id,(data->>'eventKey')) where data->>'eventKey' is not null;
create unique index call_job_id on calls(org_id,(data->>'jobId')) where data->>'jobId' is not null;
-- No direct access by public Supabase roles. Application transactions use workspace_app with verified context.
revoke all on all tables in schema public from public;
