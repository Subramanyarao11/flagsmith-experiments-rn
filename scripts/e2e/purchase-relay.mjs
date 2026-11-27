import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const selfhost = fileURLToPath(new URL('../../selfhost/', import.meta.url));
const eventsUrl = 'http://127.0.0.1:8000/api/v1/events';
let run;

function counts(shopper) {
  const sql = `
    SELECT COUNT(*) FILTER (WHERE event = 'purchase'),
           COUNT(*) FILTER (WHERE event = 'purchase_confirmed')
    FROM public.experimentation_sdkexperimentationevent
    WHERE identifier = '${shopper}'`;
  const [purchase, purchaseConfirmed] = execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'sh',
      '-c',
      'exec psql -XAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-flagsmith}" -c "$1"',
      'psql',
      sql,
    ],
    { cwd: selfhost, encoding: 'utf8', timeout: 5000 }
  )
    .trim()
    .split('|')
    .map(Number);
  return { purchase, purchase_confirmed: purchaseConfirmed };
}

function requireCounts(observed, purchase, confirmation) {
  if (
    observed.purchase !== purchase ||
    observed.purchase_confirmed !== confirmation
  ) {
    throw new Error(
      `Expected ${purchase}/${confirmation}, got ${JSON.stringify(observed)}`
    );
  }
}

function respond(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function control(action, { variant, shopper }) {
  if (
    !['stock', 'durable'].includes(variant) ||
    !/^shopper_[a-z0-9]+$/.test(shopper)
  ) {
    throw new Error('Expected stock or durable with a valid shopper identity');
  }
  if (action === '/begin') {
    requireCounts(counts(shopper), 0, 0);
    run = { shopper, variant, stage: 'buying', blockedAttempts: 0 };
    return { shopper, variant };
  }
  if (!run || run.shopper !== shopper || run.variant !== variant) {
    throw new Error('No matching run; start with /begin');
  }
  switch (action) {
    case '/wait-before-kill':
      if (run.stage !== 'buying' || !run.confirmedAt) {
        throw new Error('Flagsmith has not accepted the purchase confirmation');
      }
      await delay(Math.max(0, 2000 - (Date.now() - run.confirmedAt)));
      return {};
    case '/before-relaunch': {
      const observed = counts(shopper);
      requireCounts(observed, 0, 1);
      if (
        run.stage !== 'buying' ||
        (variant === 'durable' && !run.blockedAttempts)
      ) {
        throw new Error(
          'Expected a blocked durable purchase attempt before relaunch'
        );
      }
      run.stage = 'released';
      return {
        shopper,
        variant,
        ...observed,
        blockedAttempts: run.blockedAttempts,
      };
    }
    case '/wait-open':
      await delay(5000);
      return {};
    case '/after-relaunch': {
      const observed = counts(shopper);
      requireCounts(observed, variant === 'durable' ? 1 : 0, 1);
      if (run.stage !== 'released') {
        throw new Error('Expected server verification before relaunch');
      }
      run.stage = 'done';
      return { shopper, variant, ...observed };
    }
    default:
      throw new Error('Unknown relay control action');
  }
}

createServer(async (request, response) => {
  if (request.method !== 'POST') {
    respond(response, 405, { error: 'POST required' });
    return;
  }
  try {
    let body = '';
    for await (const chunk of request.setEncoding('utf8')) {
      body += chunk;
      if (body.length > 1024 * 1024) throw new Error('Body too large');
    }
    const payload = JSON.parse(body);
    if (request.url !== '/api/v1/events') {
      const evidence = await control(request.url, payload);
      console.log(request.url, JSON.stringify(evidence));
      respond(response, 200, evidence);
      return;
    }

    const matches = (name) =>
      payload.events.some(
        ({ event, identifier }) =>
          run && identifier === run.shopper && event === name
      );
    if (
      run?.stage === 'buying' &&
      run.variant === 'durable' &&
      matches('purchase')
    ) {
      // Do not buffer failed batches in the relay: only the client can recover.
      run.blockedAttempts++;
      respond(response, 503, {
        error: 'Simulated purchase delivery interruption',
      });
      return;
    }
    const upstream = await fetch(eventsUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-environment-key': request.headers['x-environment-key'] ?? '',
      },
      body,
      signal: AbortSignal.timeout(4000),
    });
    if (upstream.ok && matches('purchase_confirmed')) {
      run.confirmedAt = Date.now();
    }
    response.writeHead(upstream.status, {
      'content-type':
        upstream.headers.get('content-type') ?? 'application/json',
    });
    response.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(request.url, message);
    respond(response, 422, { error: message });
  }
}).listen(8001, '127.0.0.1', () => {
  console.log('Local purchase relay ready on http://127.0.0.1:8001');
});
