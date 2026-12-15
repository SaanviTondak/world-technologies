import { z } from 'zod';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { parse } from 'csv-parse/sync';
export const leadSchema = z.object({
  company: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(150),
  email: z.union([z.email(), z.literal('')]).default(''),
  phone: z.string().max(40).default(''),
  industry: z.string().max(100).default('Industrial'),
  service: z.string().max(200).default('Water audit'),
  source: z.string().max(200).default('Manual'),
  owner: z.string().max(150).default('Unassigned'),
  tags: z.string().max(300).default(''),
  basis: z.string().max(500).default(''),
  voicePermission: z.boolean().default(false),
  emailPermission: z.boolean().default(false),
  smsPermission: z.boolean().default(false),
  stage: z
    .enum(['New', 'Contacted', 'Qualified', 'Meeting requested', 'Won', 'Closed', 'Suppressed'])
    .default('New'),
  equipment: z.string().max(1000).default(''),
  painPoints: z.string().max(2000).default(''),
  timeline: z.string().max(500).default(''),
  budget: z.string().max(200).default(''),
  role: z.string().max(200).default(''),
  location: z.string().max(200).default('Singapore'),
});
export function normalizePhone(input: string) {
  if (!input.trim()) return '';
  const phone = parsePhoneNumberFromString(input, 'SG');
  if (!phone?.isValid())
    throw new Error('Invalid phone number; use a valid Singapore or E.164 number');
  return phone.number;
}
export function validateLead(input: unknown) {
  const data = leadSchema.parse(input);
  return { ...data, phone: normalizePhone(data.phone) };
}
export function csvPreview(csv: string, mapping: Record<string, string> = {}) {
  if (Buffer.byteLength(csv) > 1_000_000) throw new Error('CSV exceeds 1 MB limit');
  const records = parse(csv, {
    columns: true,
    skip_empty_lines: true,
    bom: true,
    trim: true,
    relax_column_count: false,
  }) as Record<string, string>[];
  if (records.length > 1000) throw new Error('Maximum 1,000 rows per import');
  return records.map((row, index) => {
    try {
      const mapped = Object.fromEntries(Object.entries(row).map(([k, v]) => [mapping[k] || k, v])); // Imports never grant channel permission from unreviewed CSV text.
      const data = validateLead({
        ...mapped,
        voicePermission: false,
        emailPermission: false,
        smsPermission: false,
        source: mapped.source || 'CSV import',
      });
      return { row: index + 2, data, errors: [] as string[] };
    } catch (e) {
      return {
        row: index + 2,
        data: null,
        errors: [e instanceof Error ? e.message : 'Invalid row'],
      };
    }
  });
}
export function csvCell(value: unknown) {
  let s = String(value ?? '');
  if (/^[\s]*[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}
export function csvExport(rows: Record<string, unknown>[], keys: string[]) {
  return [
    keys.map(csvCell).join(','),
    ...rows.map((r) => keys.map((k) => csvCell(r[k])).join(',')),
  ].join('\r\n');
}
export const extractionSchema = z.object({
  outcome: z.enum([
    'qualified',
    'not_interested',
    'callback',
    'voicemail',
    'wrong_number',
    'unknown',
  ]),
  interest: z.string().nullable(),
  serviceCategory: z.string().nullable(),
  existingSystem: z.string().nullable(),
  painPoints: z.string().nullable(),
  timeline: z.string().nullable(),
  role: z.string().nullable(),
  requestedNextAction: z.string().nullable(),
  preferredChannel: z.enum(['email', 'sms', 'phone', 'unknown']).nullable(),
  humanContact: z.boolean().nullable(),
  callbackAt: z.iso.datetime({ offset: true }).nullable().optional(),
  evidence: z.array(z.object({ field: z.string(), quote: z.string() })).default([]),
});
