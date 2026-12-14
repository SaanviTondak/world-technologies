do $$ declare t text; begin
 foreach t in array array['agent_versions','knowledge_sources','templates'] loop
 execute format('drop policy insert_scope on %I',t);
 execute format('create policy admin_insert on %I for insert to workspace_app with check(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true)=''admin'')',t);
 if t <> 'agent_versions' then
 execute format('drop policy update_scope on %I',t);
 execute format('create policy admin_update on %I for update to workspace_app using(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true)=''admin'') with check(org_id=current_setting(''app.org_id'',true)::uuid and current_setting(''app.role'',true)=''admin'')',t);
 end if;
 end loop;
end $$;
create unique index usage_call on usage(org_id,(data->>'callId')) where data->>'callId' is not null;
create unique index usage_message on usage(org_id,(data->>'messageId')) where data->>'messageId' is not null;
-- Provider-ID indexes must also include tenant context in application lookups (enforced by RLS).
