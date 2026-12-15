export type Role = 'admin' | 'sales' | 'viewer';
export type Context = { orgId: string; userId: string; role: Role };
export type Data = Record<string, any>;
export type Entity = {
  id: string;
  org_id: string;
  contact_id: string | null;
  data: Data;
  created_at: string;
  updated_at: string;
};
export const tables = [
  'companies',
  'contacts',
  'campaigns',
  'campaign_memberships',
  'agent_versions',
  'knowledge_sources',
  'calls',
  'call_events',
  'threads',
  'messages',
  'templates',
  'tasks',
  'meetings',
  'channel_preferences',
  'suppressions',
  'usage',
  'audit_entries',
  'settings',
  'agent_cases',
  'agent_decisions',
  'discovery_runs',
  'prospects',
  'crawl_hosts',
] as const;
export type Table = (typeof tables)[number];
export const DEMO_ORG = '10000000-0000-4000-8000-000000000001';
export const DEMO_USER = '10000000-0000-4000-8000-000000000002';
export const demoContext: Context = { orgId: DEMO_ORG, userId: DEMO_USER, role: 'admin' };
