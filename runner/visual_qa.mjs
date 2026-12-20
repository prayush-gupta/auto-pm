// Call only inside the coordinator's existing QA sandbox; previewOrigin is trusted policy input.
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../workspace/package.json', import.meta.url));

export function summarize(receipts = []) {
  return receipts.map(r => ({ elapsedMs: Number.isFinite(r.elapsedMs) ? r.elapsedMs : null,
    provider: r.provider || 'unknown', cost: ['reported', 'estimated'].includes(r.cost?.status) &&
      Number.isFinite(r.cost.amount) && r.cost.amount >= 0 && r.cost.currency && r.cost.basis
      ? r.cost : { status: 'unknown' } }));
}

export async function verify(input, { previewOrigin, artifactDir, signal, timeoutMs = 30000 } = {}) {
  const started = performance.now();
  const result = { bundleHash: input.bundleHash, implementationRevision: input.implementationRevision,
    screenshots: [], interactions: [], accessibility: [], elapsedMs: 0, status: 'failed' };
  let browser, timer, active;
  try {
    if (!/^[a-f0-9]{64}$/.test(input.bundleHash || '') || !input.implementationRevision)
      throw Error('Resolved approved bundle hash and implementation revision required');
    const origin = new URL(previewOrigin);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) throw Error('Invalid policy preview origin');
    if (!['localhost','127.0.0.1','[::1]'].includes(origin.hostname)) throw Error('Disposable local preview required');
    if (!Array.isArray(input.scenarios) || input.scenarios.length < 1 || input.scenarios.length > 6) throw Error('Declare 1–6 scenarios');
    for (const s of input.scenarios) {
      if (s.steps !== undefined && (!Array.isArray(s.steps) || s.steps.length > 20 ||
          s.steps.some(step => !['fill','button','link','expect'].includes(step?.action) ||
            typeof step.name !== 'string' || !step.name.trim() || step.name.length > 160 ||
            (step.action === 'fill' && (typeof step.value !== 'string' || step.value.length > 256)))))
        throw Error('Invalid journey steps');
      if (!s.path?.startsWith('/') || s.path.startsWith('//') || new URL(s.path, origin).origin !== origin.origin || !s.state ||
          !Number.isInteger(s.viewport?.width) || !Number.isInteger(s.viewport?.height) ||
          s.viewport.width < 200 || s.viewport.width > 1920 || s.viewport.height < 200 || s.viewport.height > 1200)
        throw Error('Invalid scenario path/state/viewport');
    }
    const { chromium } = require('playwright');
    const axePath = require.resolve('axe-core/axe.min.js');
    const controller = new AbortController();
    const cancel = () => controller.abort(Error('Visual QA cancelled'));
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      const work = async () => {
        if (controller.signal.aborted) throw controller.signal.reason;
        browser = await chromium.launch({ headless: true, timeout: 10000 });
        if (controller.signal.aborted) throw controller.signal.reason;
        await mkdir(artifactDir, { recursive: true });
        const context = await browser.newContext({ serviceWorkers: 'block' });
        await context.route('**/*', route => new URL(route.request().url()).origin === origin.origin ? route.continue() : route.abort());
        for (const [i, s] of input.scenarios.entries()) {
          const page = await context.newPage();
          active = {page, state:s.state, viewport:s.viewport, index:i};
          page.setDefaultTimeout(5000);
          await page.setViewportSize(s.viewport);
          const response = await page.goto(new URL(s.path, origin).href, { waitUntil: 'networkidle', timeout: 8000 });
          if (!response?.ok()) throw Error('Preview response failed');
          for (const step of s.steps ?? []) {
            const options = {name:step.name, exact:true};
            if (step.action === 'fill') {
              const field = page.getByLabel(step.name, {exact:true});
              if (await field.getAttribute('type') === 'password') throw Error('Credential fields are unavailable');
              await field.fill(step.value);
            } else if (step.action === 'expect') {
              await page.getByText(step.name, {exact:true}).waitFor();
            } else {
              await page.getByRole(step.action, options).click();
            }
            if (new URL(page.url()).origin !== origin.origin) throw Error('Journey left preview');
          }
          if (s.checkLayout && await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
            throw Error('Horizontal overflow');
          if (s.click) await page.getByRole('button', { name: s.click, exact: true }).click();
          if (s.expectedText) await page.getByText(s.expectedText, { exact: true }).waitFor();
          const layout = await page.evaluate(() => ({
            horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 2,
            clipped: Array.from(document.querySelectorAll('button,label,h1,h2,h3,a,[role=button]'))
              .filter(el => {
                const css = getComputedStyle(el);
                return el.clientWidth && css.visibility !== 'hidden' &&
                  (['hidden','clip'].includes(css.overflowX) && el.scrollWidth > el.clientWidth + 2 ||
                   ['hidden','clip'].includes(css.overflowY) && el.scrollHeight > el.clientHeight + 2);
              }).slice(0,20).map(el => el.tagName.toLowerCase())
          }));
          result.interactions.push({ state: s.state, status: 'passed', layout });
          await page.addScriptTag({ path: axePath });
          const audit = await page.evaluate(async () => { const a = await window.axe.run(); return { violations: a.violations, incomplete: a.incomplete }; });
          result.accessibility.push({ state: s.state, ...audit });
          const path = `screenshot-${i}.png`;
          await page.screenshot({ path: `${artifactDir}/${path}`, fullPage: false });
          result.screenshots.push({ path, viewport: s.viewport, state: s.state });
          active = undefined;
          await page.close();
        }
        result.status = result.accessibility.some(a => a.violations.length) ||
          result.interactions.some(i => i.layout.horizontalOverflow || i.layout.clipped.length) ? 'findings' : 'passed';
      };
      const abort = new Promise((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
        if (controller.signal.aborted) reject(controller.signal.reason);
      });
      timer = setTimeout(() => controller.abort(Error('Visual QA timeout')), Math.min(60000, Math.max(1, timeoutMs)));
      await Promise.race([work(), abort]);
    } finally { signal?.removeEventListener('abort', cancel); }
  } catch (error) {
    result.error = active ? 'Preview journey failed' : error.message;
    if (active) {
      const {page,state,viewport,index} = active;
      result.interactions.push({state, status:'failed'});
      const path = `failure-${index}.png`;
      try {
        await page.screenshot({path:`${artifactDir}/${path}`, timeout:1500, mask:[page.locator('input,textarea')]});
        result.screenshots.push({path,state,viewport,failure:true});
      } catch { result.error += ' and screenshot unavailable'; }
    }
  }
  finally { clearTimeout(timer); await browser?.close(); result.elapsedMs = Math.round(performance.now() - started); }
  return result;
}
