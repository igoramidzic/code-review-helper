import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { runExport } from '../src/core/export';
import { createQaService } from '../src/core/qa-service';
import type { RunningServer } from '../src/server/server';
import { startServer } from '../src/server/server';

/**
 * Smoke test: the built viewer renders the hand-written fixture, keyboard
 * navigation and skip work, progress survives a reload, a question goes out
 * through the file bridge and its answer comes back, and a walkthrough that
 * leaves code out shows it under "Uncovered changes".
 * Needs `npm run build` first (it serves dist/web).
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(repoRoot, 'fixtures', 'sample');

let root: string;
let server: RunningServer;

test.beforeAll(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'crh-e2e-')));
  cpSync(path.join(fixture, 'changes.diff'), path.join(root, 'changes.diff'));
  for (const name of ['walkthrough.json', 'journal.md']) cpSync(path.join(fixture, '.review', name), path.join(root, '.review', name));
  server = await startServer({ root, watchIntervalMs: 200, qa: createQaService({ root, provider: null, pollMs: 100 }) });
});

test.afterAll(async () => {
  await server.close();
});

test('walk through the fixture with the keyboard', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });

  await page.goto(server.url);
  await expect(page.getByTestId('overview-page')).toContainText('Carrier delivery-status webhooks');
  // The token is removed from the address bar once stored.
  expect(page.url()).not.toContain('token=');
  await expect(page.getByTestId('progress-text')).toHaveText('0/11 understood');
  await expect(page.getByTestId('uncovered-count')).toHaveText('0');

  // Next with "j": first step, with narrative, provenance badge and highlighted diff.
  await page.keyboard.press('j');
  await expect(page.getByTestId('step-title')).toHaveText('The webhook endpoint: verify, record once, move status forward');
  await expect(page.getByTestId('provenance').first()).toContainText('Recorded intent');
  const diff = page.getByTestId('diff-file').first();
  await expect(diff).toContainText('api/src/routes/webhooks.ts');
  await expect(diff.locator('tr.row.add').first()).toBeVisible();
  await expect(diff.locator('td.code span[style]').first()).toBeVisible();

  // Mark understood with "u", skip the next with "s".
  await page.keyboard.press('u');
  await expect(page.getByTestId('step-title')).toContainText('Signature verification');
  await page.keyboard.press('s');
  await expect(page.getByTestId('step-title')).toContainText('Mount the webhook router');
  await expect(page.getByTestId('progress-text')).toHaveText('1/11 understood · 1 skipped');

  // Back with "k" and the arrow keys.
  await page.keyboard.press('k');
  await expect(page.getByTestId('step-title')).toContainText('Signature verification');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('step-title')).toContainText('Mount the webhook router');

  // Jump from the outline to an inferred step.
  await page.getByTestId('outline-status-badge').click();
  await expect(page.getByTestId('provenance').first()).toContainText('Inferred from code');

  // "o" hides and shows the outline; "h" opens Request & history.
  await page.keyboard.press('o');
  await expect(page.getByTestId('outline')).toHaveCount(0);
  await page.keyboard.press('o');
  await expect(page.getByTestId('outline')).toBeVisible();
  await page.keyboard.press('h');
  await expect(page.getByTestId('history-panel')).toContainText('NorthPost is turning off the tracking API');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('history-panel')).toHaveCount(0);

  // Progress is written to .review/state.json and restored after a reload.
  await expect.poll(() => existsSync(path.join(root, '.review', 'state.json'))).toBe(true);
  await expect
    .poll(() => JSON.parse(readFileSync(path.join(root, '.review', 'state.json'), 'utf8')).walkthroughs['patch-932236c9e1ea']?.current)
    .toBe('status-badge');
  await page.reload();
  await expect(page.getByTestId('step-title')).toContainText('ShipmentList uses the hook');
  await expect(page.getByTestId('progress-text')).toHaveText('1/11 understood · 1 skipped');

  // The mechanical bucket and the (empty) uncovered section are reachable.
  await page.getByTestId('outline-mechanical').click();
  await expect(page.getByTestId('mechanical-page')).toContainText('api/package-lock.json');
  await page.getByTestId('outline-uncovered').click();
  await expect(page.getByTestId('coverage-ok')).toContainText('Nothing is hidden');

  // Marking an understood step again undoes it and stays on the step.
  await page.getByTestId('outline-webhook-handler').click();
  await expect(page.getByTestId('nav-understood')).toContainText('Undo understood');
  await page.keyboard.press('u');
  await expect(page.getByTestId('step-title')).toContainText('The webhook endpoint');
  await expect(page.getByTestId('progress-text')).toHaveText('0/11 understood · 1 skipped');
  await expect(page.getByTestId('nav-understood')).not.toContainText('Undo');

  expect(errors).toEqual([]);
});

test('a question is saved for the agent and the answer file shows up in the drawer', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(server.url);
  await page.getByTestId('outline-signature-check').click();
  await expect(page.getByTestId('step-title')).toContainText('Signature verification');
  await page.keyboard.press('?');
  const drawer = page.getByTestId('qa-drawer');
  await expect(drawer).toBeVisible();

  await page.getByTestId('qa-input').fill('Why timingSafeEqual and not ===?');
  await page.getByTestId('qa-copy').click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('Why timingSafeEqual and not ===?');
  expect(copied).toContain('api/src/routes/webhooks.ts');
  expect(copied).toContain('timingSafeEqual(');

  // Cmd+Enter (Ctrl+Enter elsewhere) adds a line; Enter sends.
  const box = page.getByTestId('qa-input');
  await box.press('ControlOrMeta+Enter');
  await expect(box).toHaveValue('Why timingSafeEqual and not ===?\n');
  await box.press('Enter');
  await expect(page.getByTestId('qa-pending')).toContainText('.review/questions/q-');
  const questions = readdirSync(path.join(root, '.review', 'questions'));
  expect(questions).toHaveLength(1);
  expect(readFileSync(path.join(root, '.review', 'questions', questions[0]!), 'utf8')).toContain('Why timingSafeEqual and not ===?');

  // What an agent does: write the answer next to it.
  writeFileSync(path.join(root, '.review', 'answers', questions[0]!), 'A plain `===` stops at the **first differing byte**, which leaks timing.');
  await expect(page.getByTestId('qa-answer')).toContainText('first differing byte');
  await expect(page.getByTestId('qa-pending')).toHaveCount(0);

  // The thread is still there after a reload.
  await page.reload();
  await expect(page.getByTestId('step-title')).toContainText('Signature verification');
  await page.keyboard.press('?');
  await expect(page.getByTestId('qa-answer')).toContainText('first differing byte');
});

test('code the walkthrough leaves out is shown as uncovered', async ({ page }) => {
  await page.goto(server.url);
  await expect(page.getByTestId('uncovered-count')).toHaveText('0');

  // Drop one step from the file on disk; the viewer notices and reloads.
  const file = path.join(root, '.review', 'walkthrough.json');
  const wt = JSON.parse(readFileSync(file, 'utf8'));
  wt.steps = wt.steps.filter((s: { id: string }) => s.id !== 'events-table');
  writeFileSync(file, JSON.stringify(wt, null, 2));

  await expect(page.getByTestId('uncovered-alert')).toContainText('1 uncovered');
  await page.getByTestId('uncovered-alert').click();
  await expect(page.getByTestId('coverage-bad')).toContainText('14 changed lines');
  const region = page.getByTestId('uncovered-region');
  await expect(region).toHaveCount(1);
  await expect(region).toContainText('db/migrations/002_shipment_events.sql');
  await expect(region).toContainText('CREATE TABLE shipment_events');
});

test('the exported HTML file works from disk without a server or network', async ({ page }) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'crh-export-')));
  cpSync(path.join(fixture, 'changes.diff'), path.join(dir, 'changes.diff'));
  for (const name of ['walkthrough.json', 'journal.md']) cpSync(path.join(fixture, '.review', name), path.join(dir, '.review', name));
  const { file } = await runExport({ root: dir });

  const errors: string[] = [];
  const requests: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('request', (r) => {
    if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) requests.push(r.url());
  });

  await page.goto(pathToFileURL(file).href);
  await expect(page.getByTestId('overview-page')).toBeVisible();
  await expect(page.getByText('read-only export')).toBeVisible();
  await expect(page.getByTestId('open-qa')).toHaveCount(0);
  await page.keyboard.press('j');
  await expect(page.getByTestId('step-title')).toContainText('webhook');
  // Syntax highlighting comes from the embedded tokens.
  await expect(page.locator('[data-testid="diff-file"] span[style*="--l"]').first()).toBeVisible();
  await page.keyboard.press('u');
  await expect(page.getByTestId('progress-text')).toContainText('1/11 understood');
  await page.getByTestId('outline-uncovered').click();
  await expect(page.getByTestId('coverage-ok')).toBeVisible();

  expect(errors).toEqual([]);
  expect(requests).toEqual([]);
});
