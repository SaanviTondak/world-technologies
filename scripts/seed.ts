import { sql, tenant, insert } from '../lib/db';
import { DEMO_ORG, DEMO_USER, demoContext } from '../lib/types';
import { defaultAgent } from '../lib/agent';
import { mode } from '../lib/config';
if (mode() !== 'demo') throw new Error('Seed is restricted to APP_MODE=demo');
await sql`insert into organisations(id,name,mode) values (${DEMO_ORG},'World Technologies · Demo','demo') on conflict do nothing`;
await sql`insert into memberships(org_id,user_id,role,email) values (${DEMO_ORG},${DEMO_USER},'admin','operator@example.test') on conflict do nothing`;
await tenant(demoContext, async (tx) => {
  if ((await tx`select id from contacts limit 1`).length) {
    console.log('Demo already seeded; no records overwritten');
    return;
  }
  await insert(tx, 'settings', {
    stopOutreach: false,
    activated: false,
    concurrency: 1,
    budgetUsd: 100,
    estimatedMinuteUsd: 0.2,
    estimatedSmsUsd: 0.1,
    estimatedEmailUsd: 0.002,
    assumptionsDate: '2026-12-14',
    cooldownHours: 48,
    retentionDays: 90,
    startHour: 9,
    endHour: 18,
    weekdays: [1, 2, 3, 4, 5],
    timezone: 'Asia/Singapore',
    exclusionDates: [],
    smsTwoWay: false,
    businessName: 'World Technologies',
    notes:
      'Demo only. Fictional records. Rates are editable planning assumptions in USD, not provider quotations.',
  });
  const agent = await insert(tx, 'agent_versions', {
    ...defaultAgent,
    version: 1,
    published: true,
    reviewedAt: new Date().toISOString(),
  });
  await insert(tx, 'knowledge_sources', {
    title: 'Core service facts',
    content: defaultAgent.facts,
    url: 'https://worldtechnologies.sg/',
    status: 'Approved',
    reviewedAt: new Date().toISOString(),
  });
  const cold = await insert(tx, 'campaigns', {
    name: 'Industrial water · introduction',
    type: 'cold',
    status: 'Draft',
    agentVersionId: agent.id,
    description: 'Establish relevance with reviewed business contacts.',
    budgetUsd: 30,
    concurrency: 1,
    retryLimit: 1,
    retryHours: 48,
    startHour: 9,
    endHour: 18,
    weekdays: [1, 2, 3, 4, 5],
    timezone: 'Asia/Singapore',
    exclusionDates: [],
  });
  const enquiry = await insert(tx, 'campaigns', {
    name: 'RO & UF · enquiry follow-up',
    type: 'enquiry',
    status: 'Paused',
    agentVersionId: agent.id,
    description: 'Respond to stated maintenance and water-reuse enquiries.',
    budgetUsd: 40,
    concurrency: 1,
    retryLimit: 1,
    retryHours: 48,
    startHour: 9,
    endHour: 18,
    weekdays: [1, 2, 3, 4, 5],
    timezone: 'Asia/Singapore',
    exclusionDates: [],
  });
  const names = [
    'Aster Precision',
    'Harbourlight Foods',
    'Meridian Components',
    'Juniper Packaging',
    'Bluehaven Textiles',
    'Orchid Circuits',
    'Tidal Process Works',
    'Cedar Bioprocess',
    'Northbank Materials',
    'Seagrass Manufacturing',
    'Atlas Surface Works',
    'Elm Industrial',
    'Rainfield Plastics',
    'Cove Fabrication',
    'Quartz Assemblies',
    'Fern Systems',
    'Beacon Moulding',
    'Riverstone Foods',
    'Spruce Industrial',
    'Solstice Packaging',
    'Coral Engineering',
    'Willow Process',
  ];
  const people = ['Alex Tan', 'Jamie Lim', 'Sam Lee', 'Morgan Ng', 'Taylor Goh', 'Casey Wong'];
  for (let i = 0; i < names.length; i++) {
    const company = await insert(tx, 'companies', {
      name: names[i] + ' (fictional)',
      industry: ['Precision engineering', 'Food & beverage', 'Electronics', 'Packaging'][i % 4],
      location: ['Tuas', 'Jurong', 'Woodlands', 'Senoko'][i % 4],
    });
    const lead = await insert(tx, 'contacts', {
      company: company.data.name,
      companyId: company.id,
      name: people[i % 6],
      email: `contact${i + 1}@example.test`,
      phone: `+120255501${String(i + 10).padStart(2, '0')}`,
      demo: true,
      industry: company.data.industry,
      location: company.data.location,
      service: ['RO maintenance', 'Water audit', 'UF systems', 'Water reuse'][i % 4],
      source: i % 3 === 0 ? 'Website enquiry' : 'Demo CSV',
      stage: i === 7 ? 'Suppressed' : i % 5 === 0 ? 'Qualified' : i % 3 === 0 ? 'Contacted' : 'New',
      owner: 'Demo operator',
      tags: i % 3 === 0 ? 'Enquiry, Priority' : 'Industrial',
      basis:
        i % 3 === 0
          ? 'Fictional requested enquiry follow-up'
          : 'Fictional operator-reviewed business relevance',
      voicePermission: true,
      emailPermission: i % 3 === 0,
      smsPermission: false,
      equipment: i % 2 === 0 ? 'Reverse osmosis skid' : 'Unknown',
      painPoints: i % 5 === 0 ? 'Review maintenance schedule' : '',
      timeline: i % 5 === 0 ? 'Next quarter' : '',
      budget: '',
      role: 'Facilities contact',
      suppressed: i === 7,
    });
    await insert(
      tx,
      'campaign_memberships',
      { campaignId: i % 3 === 0 ? enquiry.id : cold.id },
      lead.id,
    );
    if (i === 7)
      await insert(
        tx,
        'suppressions',
        { channel: 'all', reason: 'Fictional stop-contact request', source: 'Demo call' },
        lead.id,
      );
    if (i < 9) {
      const date = new Date(Date.now() - (i * 8 + 2) * 3600000).toISOString();
      const call = await insert(
        tx,
        'calls',
        {
          campaignId: i % 3 === 0 ? enquiry.id : cold.id,
          status: 'ended',
          outcome:
            i === 7
              ? 'not_interested'
              : i % 4 === 0
                ? 'qualified'
                : i % 4 === 1
                  ? 'voicemail'
                  : 'callback',
          humanContact: i % 4 !== 1,
          providerConnected: true,
          durationSeconds: 95 + i * 12,
          estimatedCostUsd: 0.32 + i * 0.03,
          providerCostUsd: null,
          simulated: true,
          endedReason: i % 4 === 1 ? 'voicemail' : 'customer-ended-call',
          summary:
            i % 4 === 1
              ? 'Simulated voicemail. No human conversation.'
              : 'Discussed water-system maintenance. Requested an engineer follow-up; no quotation given.',
          transcript: [
            {
              role: 'assistant',
              text: 'Hello, I’m World Technologies’ AI assistant. Is now a convenient time?',
            },
            {
              role: 'user',
              text:
                i % 4 === 1
                  ? '[Voicemail greeting]'
                  : 'We are reviewing our RO maintenance. Could an engineer contact us next week?',
            },
            {
              role: 'assistant',
              text: 'I can request that. Which follow-up channel would you prefer?',
            },
            { role: 'user', text: 'Please email the information to the address I provided.' },
          ],
          analysis: {
            outcome: 'callback',
            interest: 'Maintenance review',
            serviceCategory: 'RO maintenance',
            existingSystem: 'RO skid',
            painPoints: null,
            timeline: 'Next week',
            role: null,
            requestedNextAction: 'Engineer follow-up',
            preferredChannel: 'email',
            humanContact: i % 4 !== 1,
            evidence: [{ field: 'timeline', quote: 'Could an engineer contact us next week?' }],
          },
          startedAt: date,
          endedAt: date,
          recordingUnavailable: 'Simulated call · no audio recording',
          latencyMs: null,
        },
        lead.id,
      );
      await tx`update calls set created_at=${date} where id=${call.id}`;
      if (i % 3 === 0) {
        const thread = await insert(
          tx,
          'threads',
          { channel: 'email', subject: 'Your water-system enquiry' },
          lead.id,
        );
        await insert(
          tx,
          'messages',
          {
            threadId: thread.id,
            channel: 'email',
            direction: 'outbound',
            status: i === 0 ? 'draft' : 'simulated-delivered',
            subject: 'Following up on your RO maintenance enquiry',
            body: 'Thank you for speaking with our AI assistant. We can arrange an engineer to discuss your maintenance requirements. Please let us know a convenient time.',
            simulated: true,
          },
          lead.id,
        );
      }
    }
    if (i < 5)
      await insert(
        tx,
        'tasks',
        {
          title: [
            'Review RO maintenance requirement',
            'Confirm preferred contact time',
            'Prepare water audit information',
            'Engineer callback requested',
            'Review enquiry details',
          ][i],
          status: 'Open',
          owner: 'Demo operator',
          dueAt: new Date(Date.now() + (i - 1) * 86400000).toISOString(),
        },
        lead.id,
      );
    if (i === 0 || i === 3)
      await insert(
        tx,
        'meetings',
        {
          title: 'Maintenance discovery call',
          status: 'Pending request',
          start: new Date(Date.now() + (i + 1) * 86400000).toISOString(),
          end: new Date(Date.now() + (i + 1) * 86400000 + 1800000).toISOString(),
          owner: 'Demo operator',
          notes: 'No external calendar connected; awaiting staff confirmation',
          simulated: true,
        },
        lead.id,
      );
  }
  await insert(tx, 'templates', {
    name: 'Requested service information',
    channel: 'email',
    approved: true,
    body: 'Thank you for requesting information from World Technologies. An engineer will review your requirements and contact you using your preferred channel. Reply if your requirements change.',
    automationEnabled: false,
  });
  console.log('Seeded 22 fictional leads, two campaigns, calls, messages, tasks and requests.');
});
await sql.end();
