export const mode = () => {
  const value = process.env.APP_MODE || 'demo';
  if (!['demo', 'test', 'live'].includes(value))
    throw new Error('APP_MODE must be demo, test or live');
  return value as 'demo' | 'test' | 'live';
};
export function required(name: string) {
  const value = process.env[name];
  if (!value)
    throw new Error(`Setup required: ${name} is missing. See Settings and INTEGRATIONS.md.`);
  return value;
}
export function readiness() {
  return [
    {
      name: 'Brave web search · prospect discovery',
      capability: 'discovery',
      keys: ['BRAVE_SEARCH_API_KEY'],
    },
    {
      name: 'Vapi browser voice test · ElevenLabs TTS (no carrier)',
      capability: 'voiceBrowser',
      keys: ['VAPI_API_KEY', 'VAPI_WEBHOOK_SECRET', 'VAPI_SERVER_CREDENTIAL_ID', 'APP_URL'],
    },
    {
      name: 'Vapi phone outbound · ElevenLabs TTS (needs carrier number)',
      capability: 'voice',
      keys: [
        'VAPI_API_KEY',
        'VAPI_PHONE_NUMBER_ID',
        'VAPI_WEBHOOK_SECRET',
        'VAPI_SERVER_CREDENTIAL_ID',
        'APP_URL',
      ],
    },
    {
      name: 'Resend email sending',
      capability: 'email',
      keys: ['RESEND_API_KEY', 'EMAIL_FROM', 'EMAIL_REPLY_DOMAIN', 'RESEND_WEBHOOK_SECRET'],
    },
    {
      name: 'Email replies',
      capability: 'emailReplies',
      keys: ['RESEND_API_KEY', 'EMAIL_REPLY_DOMAIN', 'RESEND_WEBHOOK_SECRET'],
    },
    {
      name: 'Twilio SMS',
      capability: 'sms',
      keys: [
        'TWILIO_ACCOUNT_SID',
        'TWILIO_AUTH_TOKEN',
        'TWILIO_SMS_FROM',
        'SMS_OPTOUT_TEXT',
        'APP_URL',
      ],
    },
    {
      name: 'Google Calendar',
      capability: 'calendar',
      keys: [
        'GOOGLE_CLIENT_ID',
        'GOOGLE_CLIENT_SECRET',
        'GOOGLE_REFRESH_TOKEN',
        'GOOGLE_CALENDAR_ID',
      ],
    },
    {
      name: 'Supabase authentication',
      capability: 'auth',
      keys: ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'],
    },
  ].map((x) => ({
    ...x,
    missing: x.keys.filter((k) => !process.env[k]),
    ready: x.keys.every((k) => !!process.env[k]),
  }));
}
export function assertDestination(destination: string) {
  if (mode() === 'demo') throw new Error('Demo records cannot use external providers');
  if (/@.*\.(test|invalid|example)$/i.test(destination) || /^\+120255501\d\d$/.test(destination))
    throw new Error('Fictional destination blocked');
  if (
    mode() === 'test' &&
    !(process.env.TEST_ALLOWLIST || '')
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .includes(destination.toLowerCase())
  )
    throw new Error('Destination is not in TEST_ALLOWLIST');
}
