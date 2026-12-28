// Open /test/vhs.browser.html in Vite. Exercise real React reconciliation,
// layout, animation and navigation with fixture data, never a live library.
import React, { Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/styles.css';
import '../src/themes.css';
import { LibraryScreen } from '../src/screens/LibraryScreen';
import { api, ApiError } from '../src/lib/api';
import { navigate } from '../src/lib/use-route';

const stage = document.querySelector('#stage');
const find = (selector) => stage.querySelector(selector);
const tape = (id) => find(`[data-list-id="${id}"] button`);
const overlay = '.vhs-shelf__scanlines';
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const original = { ...api };
const fixtureUrl = location.pathname;
const results = document.querySelector('#results');
let failed = 0;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function until(predicate, message, timeout = 1500) {
  const start = performance.now();
  while (!predicate()) {
    check(performance.now() - start < timeout, message);
    await frame();
  }
}

async function createList() {
  find('.vhs-newlist__open').click();
  await until(() => find('.vhs-newlist input'), 'Missing list name input');
  const input = find('.vhs-newlist input');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Gamma');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await frame();
  find('.vhs-newlist button[type=submit]').click();
  await until(() => find('.vhs-notice')?.textContent.includes('Gamma'), 'No creation confirmation');
}

// Each case gets its own root, list store, counters and animation observer.
async function scenario(name, run, selected = null) {
  const row = document.createElement('li');
  results.append(row);
  const root = createRoot(stage);
  const stats = { reads: 0, commits: 0, gets: 0, posts: 0, scans: 0, failRefresh: false };
  const lists = ['Alpha', 'Beta', 'Terror', 'Japo', 'Drama', 'Classics'].map(
    (name, index) => ({ id: index + 1, name }),
  );
  const movie = {
    id: 1, tmdbId: 1, title: 'Shared', year: 2019, posterPath: null,
    mediaState: 'ready', subtitleState: 'ready', progress: null,
    get listIds() { stats.reads++; return [1, 2, 4]; },
  };
  api.libraryItems = async () => ({ items: [movie] });
  api.watchedIds = async () => ({ tmdbIds: [] });
  api.lists = async () => {
    if (++stats.gets === 2 && stats.failRefresh) throw new ApiError(500, 'lists_unavailable');
    return { lists: [...lists] };
  };
  api.createList = async (name) => {
    stats.posts++;
    const list = { id: 7, name };
    lists.push(list);
    return { list };
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.matches?.(overlay) || node.querySelector?.(overlay)) stats.scans++;
      }
    }
  });
  observer.observe(stage, { childList: true, subtree: true });
  try {
    navigate(selected ? `/library?list=${selected}` : '/library', { replace: true });
    root.render(<Profiler id="library" onRender={() => stats.commits++}><LibraryScreen /></Profiler>);
    await until(() => tape(6) && (!selected || find('.vhs-collection')), 'Shelf not ready');
    await frame();
    await frame();
    await run(stats);
    row.dataset.status = 'pass';
    row.textContent = `PASS — ${name}`;
  } catch (error) {
    failed++;
    row.dataset.status = 'fail';
    row.textContent = `FAIL — ${name}: ${error.message}`;
  } finally {
    observer.disconnect();
    root.unmount();
    Object.assign(api, original);
    navigate(fixtureUrl, { replace: true });
  }
}

await scenario('Selected cassette visible after arrows mount', async (stats) => {
  const track = find('.vhs-shelf__track');
  check(stage.querySelectorAll('.vhs-shelf__arrow').length === 2 && track.scrollWidth > track.clientWidth, 'Expected overflow and both arrows');
  const { left, right } = track.getBoundingClientRect();
  const rect = find('[data-list-id="4"]').getBoundingClientRect();
  check(rect.left >= left - 1 && rect.right <= right + 1, `Clipped by ${Math.max(left - rect.left, rect.right - right)}px`);
  check(!window.scrollX && !stats.scans, 'Return scrolled document or triggered interference');
}, 4);

await scenario('Library stays the page title, selected list is a separate heading', async () => {
  const title = () => find('h1')?.textContent.trim();
  check(title() === 'Library', 'Unexpected overview title');
  tape(1).click();
  await frame();
  check(title() === 'Library' && find('.vhs-collection h2')?.textContent === 'Alpha', 'Expected Library and Alpha headings');
  find('.vhs-collection__close').click();
  await frame();
  check(title() === 'Library' && !find('.vhs-collection'), 'Unexpected title or collection after close');
});

await scenario('First open has no interference', async (stats) => {
  tape(1).click();
  await delay(380);
  check(find('.vhs-collection') && !stats.scans && !find(overlay), 'First open failed or added scanlines');
});

await scenario('One 300ms shelf animation; shared card remains mounted', async (stats) => {
  const card = find('.libcard');
  const start = performance.now();
  tape(2).click();
  await frame();
  check(card && card === find('.libcard') && find('.vhs-collection h2').textContent === 'Beta', 'Card remounted or switch failed');
  const scan = find(overlay);
  check(scan?.closest('.vhs-shelf') && stage.querySelectorAll(overlay).length === 1, 'Expected one shelf-only overlay');
  check(!find('.vhs-collection').getAnimations().length, 'Grid animated');
  check(scan.getAnimations()[0]?.effect.getTiming().duration === 300, 'Wrong CSS duration');
  await until(() => !find(overlay), 'Overlay did not expire', 800);
  const elapsed = performance.now() - start;
  check(elapsed >= 270 && elapsed <= 800, `Overlay lifetime ${elapsed}ms`);
  await delay(100);
  check(stats.scans === 1 && !find(overlay) && card === find('.libcard'), 'Overlay repeated or card replaced');
}, 1);

for (const control of ['×', 'active tape']) {
  const close = () => (control === '×' ? find('.vhs-collection__close') : find('.vhs--active button')).click();
  await scenario(`${control} cancels pending animation`, async (stats) => {
    tape(2).click();
    await frame();
    check(find(overlay), 'No switch animation');
    close();
    await until(() => !find(overlay) && !find('.vhs-collection'), 'Close did not cancel overlay', 150);
    await delay(320);
    check(stats.scans === 1 && !find(overlay), 'Scanlines returned');
  }, 1);
  await scenario(`${control} clears confirmation`, async () => {
    await createList();
    close();
    await frame();
    check(!find('.vhs-notice') && !find('.vhs-collection'), 'Stale notice or collection');
  }, 1);
}

await scenario('Retry keeps the shelf and only repeats the list read', async (stats) => {
  const card = find('.libcard');
  stats.failRefresh = true;
  await createList();
  await until(() => stats.gets === 2, 'No refresh attempted');
  await frame();
  const retained = () => card && card === find('.libcard') && find('.vhs-collection h2')?.textContent === 'Alpha' && tape(6);
  check(retained(), 'Lost shelf, card or selection on refresh failure');
  const retry = find('[role=alert] button');
  check(retry?.textContent.trim() === 'Retry lists' && stats.posts === 1, 'Missing retry or duplicate POST');
  retry.click();
  await until(() => stats.gets === 3 && !find('[role=alert]') && tape(7), 'Retry did not restore the shelf');
  check(retained() && tape(7).textContent.includes('Gamma') && stats.posts === 1, 'Retry changed selection or repeated creation');
}, 1);

await scenario('Unchanged scroll boundaries do not re-render or recount', async (stats) => {
  const track = find('.vhs-shelf__track');
  const arrows = () => [...stage.querySelectorAll('.vhs-shelf__arrow')].map((button) => button.disabled).join();
  check(arrows() === 'true,false' && stats.reads > 0 && stats.commits > 0, 'Expected measurable scrollable shelf');
  stats.reads = stats.commits = 0;
  for (let i = 0; i < 12; i++) {
    track.dispatchEvent(new Event('scroll'));
    await frame();
  }
  check(arrows() === 'true,false' && !stats.reads && !stats.commits, `${stats.reads} membership reads, ${stats.commits} commits`);
});

const summary = document.querySelector('#summary');
summary.textContent = `${results.children.length - failed} passed, ${failed} failed`;
summary.dataset.state = failed ? 'failed' : 'done';
