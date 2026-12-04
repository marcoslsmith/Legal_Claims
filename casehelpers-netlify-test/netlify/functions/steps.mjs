import { createHmac, timingSafeEqual } from 'node:crypto';

const env = process.env;

function response(status, body) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function sign(value) {
  return createHmac('sha256', env.CASEHELPERS_SIGNING_KEY).update(value).digest('hex');
}

// First-party step counter. Records which form screen a session reaches:
// request id and screen number only, never answers or contact details.
export default async function handler(request) {
  // Same explicit activation and configuration as the intake handler.
  if (env.CASEHELPERS_INTAKE_ENABLED !== 'true' || !env.CASEHELPERS_SIGNING_KEY
    || !env.CASEHELPERS_SUPABASE_URL || !env.CASEHELPERS_SUPABASE_SECRET
    || !env.CASEHELPERS_ALLOWED_ORIGIN) return response(503, {});
  const url = new URL(request.url);
  if (url.origin !== env.CASEHELPERS_ALLOWED_ORIGIN) return response(403, {});
  if (request.method !== 'POST') return response(405, {});
  if (request.headers.get('origin') !== url.origin) return response(403, {});
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return response(415, {});

  let body;
  try {
    const text = await request.text();
    if (Buffer.byteLength(text) > 1024) return response(413, {});
    body = JSON.parse(text);
  } catch {
    return response(400, {});
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !Number.isInteger(body.step) || !Number.isInteger(body.screens)
    || body.step < 1 || body.step > body.screens || body.screens > 20) return response(422, {});

  // Require a genuine signed session id, like /api/leads, so the table only
  // holds real visits. Store the uuid part only, never the signature.
  const token = typeof body.requestId === 'string'
    && body.requestId.match(/^([a-f0-9-]{36})\.(\d{13})\.([a-f0-9]{64})$/);
  if (!token) return response(422, {});
  const [, id, issued, signature] = token;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(sign(`${id}.${issued}`)))) return response(422, {});

  try {
    const endpoint = new URL('/rest/v1/casehelpers_steps?on_conflict=request_id,step', env.CASEHELPERS_SUPABASE_URL);
    if (endpoint.protocol !== 'https:') return response(503, {});
    const result = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: env.CASEHELPERS_SUPABASE_SECRET,
        'Content-Type': 'application/json',
        Prefer: 'resolution=ignore-duplicates,return=minimal',
      },
      body: JSON.stringify({ request_id: id, step: body.step, screens: body.screens }),
      signal: AbortSignal.timeout(6500),
    });
    return result.ok ? response(201, {}) : response(503, {});
  } catch {
    return response(503, {});
  }
}

export const config = {
  path: '/api/steps',
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip'] },
};
