import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

let testPort = 0;
let baseUrl = '';
let tempDir = '';
let proc: ChildProcess | null = null;
const logs: string[] = [];
let bootToHealthMs = 0;
let bootToRootMs = 0;

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function pollUntilOk(url: string, startMs: number, timeoutMs = 15000): Promise<number> {
  while (Date.now() - startMs < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status === 200) return Date.now() - startMs;
    } catch {
      // retry until server binds
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${url}.\nLogs:\n${logs.join('')}`);
}

describe('Phase 1-4 Reliability, Performance, Landing Page & 7-Stage Demo', () => {
  before(async () => {
    testPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${testPort}`;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-perf-'));
    const startMs = Date.now();
    proc = spawn('node', ['dist/server.cjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(testPort),
        NODE_ENV: 'production',
        CHURNVEDA_DATA_DIR: tempDir,
        DATABASE_URL: '',
        POSTGRES_URL: '',
        DATABASE_URL_UNPOOLED: ''
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    proc.stdout?.on('data', (d) => logs.push(d.toString()));
    proc.stderr?.on('data', (d) => logs.push(d.toString()));

    [bootToHealthMs, bootToRootMs] = await Promise.all([
      pollUntilOk(`${baseUrl}/health`, startMs),
      pollUntilOk(`${baseUrl}/`, startMs)
    ]);

    // Wait briefly for SQLite init so /ready flips to 200
    await pollUntilOk(`${baseUrl}/ready`, startMs, 10000);
  });

  after(async () => {
    if (proc && proc.pid) {
      try {
        proc.kill('SIGTERM');
      } catch {}
      await new Promise((r) => setTimeout(r, 300));
      try {
        proc.kill('SIGKILL');
      } catch {}
    }
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('1. /health, /api/health, and /ready respond cleanly with schema version and zero secrets', async () => {
    assert.ok(bootToHealthMs < 8000, `Expected fast /health boot, got ${bootToHealthMs}ms`);
    assert.ok(bootToRootMs < 8000, `Expected fast / boot, got ${bootToRootMs}ms`);

    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthData = await healthRes.json();
    assert.equal(healthData.status, 'ok');

    const readyRes = await fetch(`${baseUrl}/api/ready`);
    assert.equal(readyRes.status, 200);
    const readyText = await readyRes.text();
    const readyData = JSON.parse(readyText);
    assert.equal(readyData.status, 'ready');
    assert.equal(readyData.db.initialized, true);
    assert.ok(readyData.db.schemaVersion, 'Expected schemaVersion in /api/ready');
    assert.doesNotMatch(readyText, /DATABASE_URL|SECRET|PASSWORD|KEY/i);
  });

  test('2. Root HTML serves immediately with updated $99 JSON-LD and no-cache header', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(res.headers.get('cache-control') || '', /no-cache/i);
    assert.match(html, /"price":\s*"99"/);
    assert.doesNotMatch(html, /"price":\s*"29"/);
  });

  test('3. Render Starter blueprint and advisory-locked migration versioning are configured safely', () => {
    const renderYaml = fs.readFileSync(path.resolve(process.cwd(), 'render.yaml'), 'utf8');
    assert.match(renderYaml, /plan:\s*starter/);
    assert.match(renderYaml, /numInstances:\s*1/);
    assert.match(renderYaml, /healthCheckPath:\s*\/health/);
    assert.match(renderYaml, /preDeployCommand:\s*npm run db:migrate/);
    assert.match(renderYaml, /SKIP_STARTUP_MIGRATE/);
    assert.doesNotMatch(renderYaml, /rzp_live_|whsec_|re_[A-Za-z0-9]{10,}/);

    const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/db.ts'), 'utf8');
    assert.match(dbSrc, /pg_advisory_lock/);
    assert.match(dbSrc, /schema_migrations/);
    assert.match(dbSrc, /CURRENT_SCHEMA_VERSION/);
  });

  test('4. PDF export dependencies are dynamically imported (excluded from initial entry)', () => {
    for (const rel of [
      'src/utils/generatePdfReport.ts',
      'src/components/RoiCalculatorView.tsx',
      'src/components/DataIntegrationView.tsx'
    ]) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.doesNotMatch(content, /^import\s+.*['"]jspdf['"]/m, `${rel} must not statically import jspdf`);
      assert.doesNotMatch(content, /^import\s+.*['"]html2canvas['"]/m, `${rel} must not statically import html2canvas`);
    }
  });

  test('5. Landing page & 7-stage interactive demo include honest labeling and accurate pricing', () => {
    const landingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/LandingPageView.tsx'), 'utf8');
    assert.match(landingSrc, /\$99/);
    assert.match(landingSrc, /\$199/);
    assert.match(landingSrc, /\$349/);
    assert.match(landingSrc, /14-day free trial/i);
    assert.match(landingSrc, /No credit card required/i);
    assert.match(landingSrc, /never replace it/i);
    assert.doesNotMatch(landingSrc, /\$29\/mo/);

    const demoSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/InteractiveWorkflowDemo.tsx'), 'utf8');
    for (const stageLabel of [
      'Connect Data',
      'Analyze Behaviour',
      'Detect Churn Risk',
      'Prioritize Customers',
      'Generate Retention Actions',
      'Human Approval',
      'Track Outcomes'
    ]) {
      assert.ok(demoSrc.includes(stageLabel), `Missing stage label: ${stageLabel}`);
    }
    assert.match(demoSrc, /Illustrative/i);
    assert.match(demoSrc, /no real emails sent|no external message is sent/i);
  });
});
