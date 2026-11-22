import http from 'node:http';
import { runUsage, UsageError } from './usage.ts';
import { buildStatusView } from '../shared/status-view.ts';

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';

if (!Number.isInteger(port) || port < 1 || port > 65_535 || !token) {
  process.stderr.write('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required\n');
  process.exit(1);
}

const json = (res: http.ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(body));
};

const safeUsageFailure = (error: unknown): { status: number; body: { error: string } } => {
  if (error instanceof UsageError) {
    return {
      status: error.kind === 'auth' ? 503 : 502,
      body: { error: error.message },
    };
  }
  return { status: 502, body: { error: 'Command Code usage failed' } };
};

const server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    json(res, 401, { error: 'unauthorized' });
    return;
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/health') {
    json(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/status') {
    // The Work Status section polls here; the host draws the rows, so a failure
    // is one note rather than an HTTP error it cannot render.
    const hours = Number(url.searchParams.get('hours') ?? '');
    const windowHours = Number.isFinite(hours) && hours > 0 ? hours : undefined;
    void runUsage({ windowHours }).then(
      (payload) => json(res, 200, buildStatusView(payload, windowHours ?? 12)),
      (error) => json(res, 200, buildStatusView(
        { error: error instanceof UsageError ? error.message : 'Command Code usage failed' },
        windowHours ?? 12,
      )),
    );
    return;
  }

  if (req.method === 'GET' && url.pathname === '/usage') {
    const hours = url.searchParams.get('hours');
    const windowHours = hours === null || hours.trim() === '' ? undefined : Number(hours);
    void runUsage({ windowHours }).then(
      (payload) => json(res, 200, payload),
      (error) => {
        const failure = safeUsageFailure(error);
        json(res, failure.status, failure.body);
      },
    );
    return;
  }

  json(res, 404, { error: 'not-found' });
});

// Keep startup failures diagnosable through the host's SERVICE_FAILED state,
// without writing OS paths or child-process diagnostics to the service output.
server.on('error', () => process.exit(1));
server.listen(port, '127.0.0.1');
