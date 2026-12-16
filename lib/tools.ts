import { policy, agentEvent, handoff } from './autopilot';
import { z } from 'zod';
import { get, insert, patch, list, lockOrg, type Tx } from './db';
import { type Entity, type Data } from './types';
import { suppress, enqueue } from './domain';
import { mode, readiness } from './config';
import { availableSlots } from './providers';
const iso = z.iso.datetime({ offset: true });
export async function executeTool(tx: Tx, call: Entity, toolCall: Data) {
  await lockOrg(tx);
  const id = z.string().min(1).max(200).parse(toolCall.id);
  const [prior] =
    await tx`select data from call_events where org_id=current_setting('app.org_id')::uuid and data->>'toolCallId'=${id}`;
  if (prior) return prior.data.result;
  if (!call.contact_id) throw new Error('Call is not bound to a contact');
  const lead = await get(tx, 'contacts', call.contact_id);
  const name = toolCall.function?.name;
  const raw = toolCall.function?.arguments;
  const args = typeof raw === 'string' ? JSON.parse(raw) : raw;
  let result: Data;
  switch (name) {
    case 'update_lead': {
      const d = z
        .object({
          service: z.string().max(200).optional(),
          equipment: z.string().max(1000).optional(),
          painPoints: z.string().max(2000).optional(),
          timeline: z.string().max(500).optional(),
          role: z.string().max(200).optional(),
          budget: z.string().max(200).optional(),
        })
        .strict()
        .parse(args);
      await patch(tx, 'contacts', lead.id, d);
      result = { status: 'recorded' };
      break;
    }
    case 'record_followup_preference': {
      const d = z
        .object({
          channel: z.enum(['email', 'sms', 'phone']),
          permitted: z.boolean(),
          evidence: z.string().min(1).max(1000),
        })
        .strict()
        .parse(args);
      await insert(
        tx,
        'channel_preferences',
        { ...d, source: 'call tool', callId: call.id },
        lead.id,
      );
      await patch(tx, 'contacts', lead.id, {
        [d.channel === 'phone' ? 'voicePermission' : d.channel + 'Permission']: d.permitted,
      });
      result = { status: 'recorded', channel: d.channel, permitted: d.permitted };
      break;
    }
    case 'suppress_contact': {
      const d = z
        .object({ reason: z.string().min(1).max(500) })
        .strict()
        .parse(args);
      await suppress(tx, lead, d.reason, 'all', 'call tool');
      result = { status: 'suppressed', pendingOutreachCancelled: true };
      break;
    }
    case 'create_callback_task': {
      const d = z
        .object({
          reason: z.string().min(1).max(500),
          dueAt: iso.optional(),
          target: z.enum(['agent', 'human']).optional(),
        })
        .strict()
        .parse(args);
      if (d.dueAt && new Date(d.dueAt) <= new Date())
        throw new Error('Callback time must be in the future');
      const cfg = await policy(tx);
      if (
        call.data.autopilot &&
        cfg?.enabled &&
        (d.target === 'human' || /engineer|quotation|quote|human|person/i.test(d.reason))
      ) {
        await handoff(tx, lead, `human-callback:${id}`, d.reason);
        if (d.dueAt) {
          const task = (await list(tx, 'tasks', lead.id)).find(
            (t) => t.data.agentHandoff && t.data.status === 'Open',
          );
          if (task) await patch(tx, 'tasks', task.id, { dueAt: d.dueAt });
        }
        result = { status: 'human_callback_requested', scheduledCall: false };
        break;
      }
      if (
        call.data.autopilot &&
        cfg?.enabled &&
        d.target !== 'human' &&
        !/engineer|quotation|quote|human|person/i.test(d.reason) &&
        d.dueAt
      ) {
        await agentEvent(tx, lead.id, `callback:${id}`, {
          requestedCallback: true,
          callbackAt: d.dueAt,
        });
        result = {
          status: 'agent_callback_requested',
          scheduledCall: false,
          message: 'Agent will schedule within approved calling hours',
        };
        break;
      }
      await insert(
        tx,
        'tasks',
        {
          title: d.reason,
          dueAt: d.dueAt || new Date(Date.now() + 86400000).toISOString(),
          owner: lead.data.owner,
          status: 'Open',
          callId: call.id,
        },
        lead.id,
      );
      result = { status: 'callback_requested', scheduledCall: false };
      break;
    }
    case 'request_service_information': {
      const d = z
        .object({ question: z.string().min(1).max(2000) })
        .strict()
        .parse(args);
      if (call.data.autopilot) {
        const cfg = await policy(tx);
        if (
          cfg &&
          /services|offer|reverse osmosis|ultrafiltration|maintenance|water audit/i.test(
            d.question,
          ) &&
          !/quote|price|safety|diagnos|compliance|guarantee|emergency/i.test(d.question)
        ) {
          const version = await get(tx, 'agent_versions', cfg.agentVersionId);
          result = { status: 'answered_from_approved_facts', information: version.data.facts };
          break;
        }
        await handoff(tx, lead, `tool-handoff:${id}`, 'Engineer question: ' + d.question);
        result = { status: 'engineer_review_requested' };
        break;
      }
      await insert(
        tx,
        'tasks',
        {
          title: 'Engineer question: ' + d.question,
          status: 'Open',
          owner: lead.data.owner,
          dueAt: new Date(Date.now() + 86400000).toISOString(),
        },
        lead.id,
      );
      result = { status: 'engineer_review_requested' };
      break;
    }
    case 'get_available_slots': {
      z.object({}).strict().parse(args);
      result =
        mode() === 'demo' || !readiness().find((x) => x.capability === 'calendar')?.ready
          ? {
              status: 'calendar_unavailable',
              slots: [],
              alternative: 'Create a pending meeting request',
            }
          : { status: 'available', slots: await availableSlots() };
      break;
    }
    case 'book_meeting': {
      const d = z
        .object({ start: iso, notes: z.string().max(2000).optional() })
        .strict()
        .parse(args);
      if (new Date(d.start) <= new Date()) throw new Error('Meeting must be in the future');
      const m = await insert(
        tx,
        'meetings',
        {
          title: 'Engineer discussion',
          start: d.start,
          end: new Date(new Date(d.start).getTime() + 1800000).toISOString(),
          notes: d.notes || '',
          status: 'Pending request',
          owner: lead.data.owner,
          simulated: mode() === 'demo',
        },
        lead.id,
      );
      const cfg = await policy(tx);
      const managed = !!call.data.autopilot;
      const allowedByPolicy = !managed || !!(cfg?.enabled && cfg.autoBook);
      if (
        allowedByPolicy &&
        ((mode() !== 'demo' && readiness().find((x) => x.capability === 'calendar')?.ready) ||
          (mode() === 'demo' && managed))
      ) {
        await enqueue(
          tx,
          'book',
          lead.id,
          { meetingId: m.id, ...(managed ? { autopilot: true, policyVersion: cfg!.version } : {}) },
          `book:${m.id}`,
        );
        await patch(tx, 'meetings', m.id, { status: 'Booking queued' });
      }
      result = {
        status: 'pending',
        confirmed: false,
        meetingRequestId: m.id,
        message:
          'Meeting is pending. Confirmation follows only after the calendar booking succeeds.',
      };
      break;
    }
    default:
      throw new Error('Tool not permitted');
  }
  await insert(tx, 'call_events', { toolCallId: id, name, result, callId: call.id }, lead.id);
  return result;
}
