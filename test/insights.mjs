// The insights pages: what they count, and who they answer.
//
// Builds a snapshot with GoatCounter's own schema and a few visits whose
// numbers are known, checks what report.js makes of them, then starts the
// service against that snapshot and a stand-in Prometheus and checks that it
// refuses without the password, refuses a wrong one, and serves every page
// with the right one. A service that fails open is the failure worth a test:
// it looks exactly like one that works.
//
//   node test/insights.mjs

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { spawn } from 'child_process';
import http from 'http';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

import * as report from '../insights/report.js';
import { html, escape } from '../insights/render.js';

let failures = 0;

const check = (what, ok, detail = '') => {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${ok || !detail ? '' : `: ${detail}`}`);
};

// GoatCounter v2.7.0's own definitions, copied from a running instance rather
// than written from memory: `session` is a blob, `width` is nullable, and a
// query that forgets either is wrong in a way a made-up schema would hide.
const SCHEMA = `
create table hits (hit_id integer primary key autoincrement, site_id integer not null,
  path_id integer not null, ref_id integer not null default 1, session blob default null,
  first_visit integer default 0, browser_id integer not null, system_id integer not null,
  campaign integer default null, width smallint null, location varchar not null default '',
  language varchar, created_at timestamp not null);
create table paths (path_id integer primary key autoincrement, site_id integer not null,
  path varchar not null, title varchar not null default '', event integer default 0);
create table refs (ref_id integer primary key autoincrement, ref varchar not null,
  ref_scheme varchar not null);

insert into paths (path_id, site_id, path, event) values
  (1, 1, '/', 0), (2, 1, '/playground/', 0), (3, 1, 'playground-open/rosetta-code', 1),
  (4, 1, 'playground-run/manual/rosetta-code/x', 1), (5, 1, 'playground-result/compiled-ok', 1),
  (6, 1, '/repl/', 0), (7, 1, 'repl-open', 1), (8, 1, 'repl-cell/ok', 1),
  (9, 1, '/control-flow', 0), (10, 1, 'example-run/a', 1), (11, 1, 'example-result/ok', 1),
  (12, 1, 'playground-result/busy', 1), (13, 1, '/playground.ghul.dev/rosetta-code/x', 0),
  (14, 1, 'playground-time/2-10m', 1), (15, 1, 'repl-error/script', 1),
  (16, 1, 'repl-cell/compile-error', 1), (17, 1, '<script>', 0);
insert into refs (ref_id, ref, ref_scheme) values (1, '', 'o'), (2, 'rosettacode.org', 'h');
insert into hits (site_id, path_id, ref_id, session, first_visit, browser_id, system_id, width, location, created_at) values
  -- A: arrives from Rosetta Code, opens the playground and runs by hand; it works.
  (1, 1, 2, x'0a', 1, 1, 1, 1280, 'GB', datetime('now', '-1 day')),
  (1, 2, 1, x'0a', 0, 1, 1, 1280, 'GB', datetime('now', '-1 day')),
  (1, 3, 1, x'0a', 0, 1, 1, 1280, 'GB', datetime('now', '-1 day')),
  (1, 4, 1, x'0a', 0, 1, 1, 1280, 'GB', datetime('now', '-1 day')),
  (1, 5, 1, x'0a', 0, 1, 1, 1280, 'GB', datetime('now', '-1 day')),
  (1, 14, 1, x'0a', 0, 1, 1, 1280, 'GB', datetime('now', '-1 day')),
  -- B: the REPL; one cell works, one does not compile, and the page throws.
  (1, 6, 1, x'0b', 1, 1, 1, null, 'FR', datetime('now', '-2 day')),
  (1, 7, 1, x'0b', 0, 1, 1, null, 'FR', datetime('now', '-2 day')),
  (1, 8, 1, x'0b', 0, 1, 1, null, 'FR', datetime('now', '-2 day')),
  (1, 16, 1, x'0b', 0, 1, 1, null, 'FR', datetime('now', '-2 day')),
  (1, 15, 1, x'0b', 0, 1, 1, null, 'FR', datetime('now', '-2 day')),
  -- C: a docs page, an example that works, then the playground is busy.
  (1, 9, 1, x'0c', 1, 1, 1, 390, 'DE', datetime('now', '-3 day')),
  (1, 10, 1, x'0c', 0, 1, 1, 390, 'DE', datetime('now', '-3 day')),
  (1, 11, 1, x'0c', 0, 1, 1, 390, 'DE', datetime('now', '-3 day')),
  (1, 2, 1, x'0c', 0, 1, 1, 390, 'DE', datetime('now', '-3 day')),
  (1, 3, 1, x'0c', 0, 1, 1, 390, 'DE', datetime('now', '-3 day')),
  (1, 12, 1, x'0c', 0, 1, 1, 390, 'DE', datetime('now', '-3 day')),
  -- D: one page, from before the move, and nothing else.
  (1, 13, 1, x'0d', 1, 1, 1, 1280, 'US', datetime('now', '-4 day')),
  -- E: a path carrying markup, which a page must never render as markup.
  (1, 17, 1, x'0e', 1, 1, 1, 1280, 'US', datetime('now', '-4 day')),
  -- F: outside a week, so only a longer period counts it.
  (1, 1, 1, x'0f', 1, 1, 1, 1280, 'US', datetime('now', '-10 day'));
`;

const work = mkdtempSync(path.join(tmpdir(), 'ghul-insights-'));
const snapshot = path.join(work, 'analytics.sqlite3');

{
    const db = new DatabaseSync(snapshot);
    db.exec(SCHEMA);
    db.close();
}

const now = new Date(Date.now() + 60000);
const week = new Date(now.getTime() - 7 * 86400000);

// What report.js makes of them.
const visits = report.visitsOf(report.readHits(snapshot, week, now));
const byId = Object.fromEntries(visits.map(v => [v.id, v]));

check('reads the week\'s visits and not the older one', visits.length === 5, `${visits.length}`);
check('a visit is its pages in order', byId['0a']?.pages.join(' ') === '/ /playground/', byId['0a']?.pages.join(' '));
check('an old playground host path is read as today\'s', byId['0d']?.pages[0] === '/playground/rosetta-code/x', byId['0d']?.pages[0]);
check('a referrer is kept from the first hit', byId['0a']?.ref === 'rosettacode.org');
check('time in sight is read as time, not as an event',
    byId['0a']?.time[0]?.band === '2-10m' && !byId['0a'].events.some(e => e.family === 'playground-time'));

const summary = report.summary(visits);
check('counts the visits that saw a page', summary.visits === 5, `${summary.visits}`);
check('counts a one-page visit with nothing else as leaving', summary.bounced === 2, `${summary.bounced}`);
check('counts the visits that hit trouble, not a reader\'s own compile error', summary.troubled === 2, `${summary.troubled}`);

const kinds = Object.fromEntries(report.problems(visits, report.daysBetween(week, now)).map(p => [p.key, p.kind]));
check('a page error is a fault', kinds['repl-error/script'] === 'fault');
check('a busy service is trouble', kinds['mini-ide-result/unknown-host/busy'] === 'trouble');
check('a cell that does not compile is the reader\'s program', kinds['repl-cell/compile-error'] === 'program');
check('a clean result is no problem', !('mini-ide-result/unknown-host/compiled-ok' in kinds));

const [site, playground, repl, examples] = report.funnels(visits);
const counts = f => f.steps.map(s => s.count).join(',');
check('the whole-site funnel', counts(site) === '5,3,1,3,1,1,1', counts(site));
check('the playground funnel', counts(playground) === '2,1,1,1', counts(playground));
check('the REPL funnel', counts(repl) === '1,1,1', counts(repl));
check('the examples funnel', counts(examples) === '1,1,1,1', counts(examples));

const landing = report.pages(visits).find(p => p.path === '/');
check('a page counts entries and exits', landing?.entries === 1 && landing?.exits === 0, JSON.stringify(landing));

// Folding tasks and examples into one row each. Two visits touch tasks - one
// three of them, around the section's own page - and one touches two examples;
// the rows fold and every count that is not a row's stays as it was.
{
    const hit = (session, path, event = 0) => ({ session, at: '2019-04-01 10:00:00', path, event, place: 'GB', width: 1280, first: 0, ref: '' });
    const rows = [
        hit('g', '/rosetta/a'), hit('g', 'rosetta-open/a', 1), hit('g', '/rosetta'), hit('g', '/rosetta/b'),
        hit('g', 'rosetta-open/b', 1), hit('g', '/rosetta/c'), hit('g', 'mini-ide-run/rosetta-task-page/manual/rosetta-code/c', 1),
        hit('h', '/rosetta/a'), hit('h', 'rosetta-open/a', 1), hit('h', '/playground/rosetta-code/a'),
        hit('i', '/control-flow'), hit('i', 'example-edit/x', 1), hit('i', 'mini-ide-run/docs-code-example/manual/y', 1),
        hit('i', 'example-result/ok', 1), hit('i', 'code-copy/x', 1), hit('i', '/playground/ghul-examples/y'),
    ];

    const each = report.visitsOf(rows);
    const folded = report.groupVisits(each, { tasks: true, examples: true });
    const row = (list, path) => report.pages(list).find(p => p.path === path);
    const named = (list, name) => report.events(list).find(e => e.name === name);

    check('tasks fold into one row, counting a visit once however many it saw',
        row(folded, '/rosetta/*')?.visits === 2 && !row(folded, '/rosetta/a'), JSON.stringify(row(folded, '/rosetta/*')));
    check('the section\'s own page is not folded', row(folded, '/rosetta')?.visits === 1);
    check('a task in the playground folds into its own row', row(folded, '/playground/rosetta-code/*')?.visits === 1);
    check('an example in the playground folds', row(folded, '/playground/ghul-examples/*')?.visits === 1);
    check('a task event folds, counted per time and per visit',
        named(folded, 'rosetta-open/*')?.count === 3 && named(folded, 'rosetta-open/*')?.visits === 2, JSON.stringify(named(folded, 'rosetta-open/*')));
    check('a run keeps its host and mode when its task folds', Boolean(named(folded, 'mini-ide-run/rosetta-task-page/manual/rosetta-code/*')));
    check('docs code example events fold, old names and new',
        named(folded, 'mini-ide-open/docs-code-example/*')?.count === 1 && named(folded, 'mini-ide-run/docs-code-example/manual/*')?.count === 1
        && named(folded, 'code-copy/*')?.count === 1, JSON.stringify(report.events(folded).map(e => e.name)));
    check('an event naming no task or example is left as it is', named(folded, 'mini-ide-result/docs-code-example/ok')?.count === 1);
    check('folding changes no total',
        JSON.stringify(report.summary(folded)) === JSON.stringify(report.summary(each)), JSON.stringify(report.summary(folded)));
    check('folding changes no funnel',
        JSON.stringify(report.funnels(folded)) === JSON.stringify(report.funnels(each)));
    check('entries and exits add up the same either way',
        report.pages(folded).reduce((n, p) => n + p.entries + p.exits, 0) === report.pages(each).reduce((n, p) => n + p.entries + p.exits, 0));

    check('a folded row says how many different pages it holds, and how often they were seen',
        row(folded, '/rosetta/*')?.distinct === 3 && row(folded, '/rosetta/*')?.views === 4, JSON.stringify(row(folded, '/rosetta/*')));
    check('and a folded event how many different events', named(folded, 'rosetta-open/*')?.distinct === 2);
    check('a row of its own holds nothing else', row(folded, '/rosetta')?.distinct === 0);

    const [tasks, examples] = report.explored(each);
    const bins = r => r.bins.map(b => b.count).join(',');
    check('tasks per visit, by name, the same task twice counted once',
        tasks.visits === 2 && tasks.distinct === 3 && bins(tasks) === '1,0,1,0', JSON.stringify(tasks));
    check('examples per visit, across pages and events',
        examples.visits === 1 && examples.distinct === 2 && bins(examples) === '0,1,0,0', JSON.stringify(examples));

    const tasksOnly = report.groupVisits(each, { tasks: true, examples: false });
    check('each grouping is its own choice', row(tasksOnly, '/rosetta/*') && named(tasksOnly, 'mini-ide-open/docs-code-example/x') && !named(tasksOnly, 'mini-ide-open/docs-code-example/*'));
    check('with neither, every row is its own', report.groupVisits(each, { tasks: false, examples: false }) === each);
}

// The names events had before the mini-IDE vocabulary are read as the names
// they have now, and a mini-IDE event's host is split out of it.
{
    const cases = [
        ['playground-run/manual/rosetta-code/x', 'mini-ide-run/unknown-host/manual/rosetta-code/x'],
        ['playground-result/busy', 'mini-ide-result/unknown-host/busy'],
        ['playground-time/2-10m', 'mini-ide-time/unknown-host/2-10m'],
        ['playground-error/script', 'mini-ide-error/unknown-host/script'],
        ['embed-error/script', 'mini-ide-error/docs-code-example/script'],
        ['rosetta-part/next', 'mini-ide-nav/unknown-host/part-next'],
        ['rosetta-more/related/2', 'mini-ide-nav/unknown-host/more-related-2'],
        ['rosetta-more/tag/1', 'rosetta-more/tag/1'],
        ['rosetta-what-is-ghul', 'mini-ide-nav/unknown-host/what-is-ghul'],
        ['example-edit/a', 'mini-ide-open/docs-code-example/a'],
        ['example-run/a', 'mini-ide-run/docs-code-example/manual/a'],
        ['example-result/ok', 'mini-ide-result/docs-code-example/ok'],
        ['example-copy/a', 'code-copy/a'],
        ['examples-time/under-10s', 'example-page-time/under-10s'],
        ['mini-ide-run/example-page/automatic/ghul-examples/a', 'mini-ide-run/example-page/automatic/ghul-examples/a'],
        ['rosetta-open/a', 'rosetta-open/a'],
    ];
    const wrong = cases.filter(([old, now]) => report.renamed(old) !== now).map(([old]) => `${old} -> ${report.renamed(old)}`);

    check('old event names are read as their new names, and new ones are left alone', !wrong.length, wrong.join('; '));

    const e = report.splitEvent('mini-ide-result/rosetta-task-page/compiled-ok');
    check('a mini-IDE event names its host', e.host === 'rosetta-task-page' && e.what === 'compiled-ok', JSON.stringify(e));
    check('and is classified by what happened, wherever it was', report.classify('mini-ide-result', 'busy') === 'trouble');
}

// A problem is a fault or trouble. A lost analysis session that came back in
// the same visit is recovered, a slow first output is slow, and neither counts
// as a problem; one that never came back is trouble.
{
    const hit = (session, path, event = 1, at = '2026-10-20 10:00:00') => ({ session, at, path, event, place: '', width: 1280, first: 0, ref: '' });
    const rows = [
        hit('a', '/rosetta/x', 0), hit('a', 'mini-ide-analyser/rosetta-task-page/unavailable'),
        hit('a', 'mini-ide-first-output/rosetta-task-page/under-1s'), hit('a', 'mini-ide-analyser/rosetta-task-page/connected'),
        hit('b', '/rosetta/x', 0), hit('b', 'mini-ide-analyser/rosetta-task-page/connected'),
        hit('b', 'mini-ide-analyser/rosetta-task-page/dropped'), hit('b', 'mini-ide-analyser/rosetta-task-page/reconnected'),
        hit('c', '/rosetta/x', 0), hit('c', 'mini-ide-analyser/rosetta-task-page/unavailable'),
        hit('d', '/rosetta/x', 0), hit('d', 'mini-ide-first-output/rosetta-task-page/over-10s'),
        hit('e', '/rosetta/x', 0), hit('e', 'mini-ide-analyser/rosetta-task-page/refused'),
        hit('f', '/rosetta/x', 0), hit('f', 'mini-ide-result/rosetta-task-page/compile-error'),
        // The reader leaves a minute after the drop, which had time to be the
        // site's doing.
        hit('g', '/repl/', 0), hit('g', 'repl-analyser/connected'), hit('g', 'repl-analyser/dropped', 1, '2026-10-20 10:00:30'),
        hit('g', 'repl-time/10-30s', 1, '2026-10-20 10:00:59'),
        // The drop lands as the visit ends, which is the page being torn down.
        hit('h', '/repl/', 0), hit('h', 'repl-analyser/connected'),
        hit('h', 'repl-analyser/dropped', 1, '2026-10-20 10:01:01'), hit('h', 'repl-time/under-10s', 1, '2026-10-20 10:01:02'),
        // The drop lands as the reader goes to another page, and the visit goes on.
        hit('j', '/rosetta/x', 0), hit('j', 'mini-ide-analyser/rosetta-task-page/connected'),
        hit('j', 'mini-ide-analyser/rosetta-task-page/dropped', 1, '2026-10-20 10:03:01'),
        hit('j', '/syntax', 0, '2026-10-20 10:03:08'), hit('j', 'site-time/30s-2m', 1, '2026-10-20 10:03:50'),
        // The reader stays on the page for a while after the drop, then goes on.
        hit('k', '/rosetta/x', 0), hit('k', 'mini-ide-analyser/rosetta-task-page/connected'),
        hit('k', 'mini-ide-analyser/rosetta-task-page/dropped', 1, '2026-10-20 10:03:01'),
        hit('k', '/syntax', 0, '2026-10-20 10:03:31'), hit('k', 'site-time/30s-2m', 1, '2026-10-20 10:04:10'),
        hit('l', '/rosetta/x', 0), hit('l', 'mini-ide-result/rosetta-task-page/not-started/module/CompileError'),
        // The service never came up, and the reader left at once: still trouble.
        hit('i', '/repl/', 0), hit('i', 'repl-analyser/unavailable', 1, '2026-10-20 10:02:01'),
        hit('i', 'repl-time/under-10s', 1, '2026-10-20 10:02:02'),
    ];
    const split = report.visitsOf(rows);
    const kindOf = id => split.find(v => v.id === id)?.problems.map(p => p.kind).join(',');

    check('a session lost and ready again in the visit is recovered', kindOf('a') === 'recovered', kindOf('a'));
    check('a session dropped and reconnected is recovered', kindOf('b') === 'recovered', kindOf('b'));
    check('a session lost and never back is trouble', kindOf('c') === 'trouble', kindOf('c'));
    check('a first output over 10 seconds is slow', kindOf('d') === 'slow', kindOf('d'));
    check('a session turned away is trouble', kindOf('e') === 'trouble', kindOf('e'));
    check('a reader\'s own compile error is the program', kindOf('f') === 'program', kindOf('f'));
    check('a session dropped well before the visit ends is trouble', kindOf('g') === 'trouble', kindOf('g'));
    check('a session dropped as the visit ends is the reader leaving', kindOf('h') === 'recovered', kindOf('h'));
    check('a session dropped as the reader goes to another page is them leaving', kindOf('j') === 'recovered', kindOf('j'));
    check('a session dropped well before the reader goes on is trouble', kindOf('k') === 'trouble', kindOf('k'));
    check('a program that could not be started is trouble', kindOf('l') === 'trouble', kindOf('l'));
    check('a session that never came up is trouble however soon the reader left', kindOf('i') === 'trouble', kindOf('i'));

    const s = report.summary(split);
    check('only faults and trouble count as visits that hit a problem',
        s.troubled === 6 && s.recovered === 4 && s.slow === 1 && s.programFailed === 1,
        JSON.stringify({ troubled: s.troubled, recovered: s.recovered, slow: s.slow, programFailed: s.programFailed }));
}

// Which visits look like a person's, and what the toggle hides.
{
    const mk = over => ({ ref: '', events: [], time: [], ...over });
    const signs = v => report.signsOfPerson(mk(v)).join(',');

    check('a bare visit shows no sign of a person', signs({}) === '');
    check('an automatic run and a short stay are not signs',
        signs({ events: [{ family: 'mini-ide-run', what: 'automatic/rosetta-code/x' }, { family: 'mini-ide-open' }], time: [{ band: 'under-10s' }] }) === '');
    check('a search or Rosetta Code referrer is a sign', signs({ ref: 'Google' }) !== '' && signs({ ref: 'rosettacode.org' }) !== '' && signs({ ref: 'github.com' }) !== '');
    check('an internal referrer is not', signs({ ref: 'ghul.dev/rosetta/fizzbuzz' }) === '');
    check('a manual run is a sign', signs({ events: [{ family: 'mini-ide-run', what: 'manual/rosetta-code/x' }] }) !== '');
    check('copying is a sign', signs({ events: [{ family: 'code-copy', what: '' }] }) !== '');
    check('thirty seconds on the page is a sign', signs({ time: [{ band: '30s-2m' }] }) !== '' && signs({ time: [{ band: '10-30s' }] }) === '');

    const mixed = [mk({ signs: [] }), mk({ signs: ['x'] })];
    check('likelyPeople keeps only visits with a sign', report.likelyPeople(mixed).length === 1);
}

// A period runs back from now, so it touches one more calendar day than it is
// long: part of its first day, and today so far. Both are shown, marked.
{
    const to = new Date('2026-09-30T10:00:00Z');
    const days = report.daysBetween(new Date(to.getTime() - 7 * 86400000), to);

    check('a week touches eight days, ending today', days.length === 8 && days[0] === '2026-09-23' && days.at(-1) === '2026-09-30', days.join(' '));

    const today = [{ pages: ['/'], started: '2026-09-30 09:00:00' }];
    const bars = report.perDay(today, days);

    check('a visit today has a bar', bars.at(-1).visits === 1, JSON.stringify(bars.at(-1)));
    check('and the first and last bars are marked as part-days',
        bars[0].partial && bars.at(-1).partial && !bars.slice(1, -1).some(b => b.partial));
}

check('markup in a value is escaped', String(html`<td>${'<script>'}</td>`) === '<td>&lt;script&gt;</td>');
check('and so is a quote in an attribute', escape('"x\'') === '&quot;x&#39;');

// A Prometheus that answers every query with one short series. A container's
// limit is zero, as cAdvisor reports a container that has none.
const prometheus = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://x');
    const range = url.pathname.endsWith('query_range');
    const query = url.searchParams.get('query');
    const metric = query.includes('container') ? { container: 'compile' } : {};
    const limit = query.includes('container_spec_') ? '0' : '3';
    const t = Math.floor(Date.now() / 1000);

    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
        status: 'success',
        data: {
            resultType: range ? 'matrix' : 'vector',
            result: [range ? { metric, values: [[t - 60, '1'], [t, '2']] } : { metric, value: [t, limit] }],
        },
    }));
});

await new Promise(resolve => prometheus.listen(0, '127.0.0.1', resolve));

const start = (env) => {
    const child = spawn(process.execPath, ['--no-warnings', path.join(import.meta.dirname, '../insights/server.js')], {
        env: { ...process.env, PORT: '0', ...env },
        stdio: ['ignore', 'pipe', 'inherit'],
    });

    // PORT=0 has the system choose, and the service says which it got.
    return new Promise((resolve, reject) => {
        let out = '';

        child.stdout.on('data', d => {
            out += d;
            const port = /listening on [^:]+:(\d+)/.exec(out)?.[1];
            if (port) resolve({ child, base: `http://127.0.0.1:${port}` });
        });

        child.on('exit', code => reject(new Error(`the service exited with ${code}: ${out}`)));
    });
};

const get = (url, password) => fetch(url, password === undefined ? {} : {
    headers: { authorization: `Basic ${Buffer.from(`any:${password}`).toString('base64')}` },
});

const env = {
    SNAPSHOT: snapshot,
    PROMETHEUS_URL: `http://127.0.0.1:${prometheus.address().port}`,
};

const services = [];

try {
    const closed = await start({ ...env, INSIGHTS_PASSWORD: '' });
    services.push(closed.child);

    const refused = await get(`${closed.base}/`, '');
    check('with no password set, nothing is served', refused.status === 503, `${refused.status}`);

    const open = await start({ ...env, INSIGHTS_PASSWORD: 'right-password' });
    services.push(open.child);

    const none = await get(`${open.base}/`);
    check('no password is refused and asked for',
        none.status === 401 && /^Basic /.test(none.headers.get('www-authenticate') ?? ''), `${none.status}`);

    const wrong = await get(`${open.base}/`, 'wrong-password');
    check('a wrong password is refused', wrong.status === 401, `${wrong.status}`);

    for (const page of ['', 'pages', 'journeys', 'problems', 'visits', 'system']) {
        for (const days of [1, 7, 90]) {
            const response = await get(`${open.base}/${page}?days=${days}`, 'right-password');
            const text = await response.text();

            check(`/${page}?days=${days} is served with the password`, response.status === 200, `${response.status}: ${text.slice(0, 200)}`);

            if (days === 7) {
                check(`/${page} is marked not to be indexed or cached`,
                    response.headers.get('x-robots-tag')?.includes('noindex') && response.headers.get('cache-control') === 'no-store');
                check(`/${page} carries no raw markup from a path`, !text.includes('<script>'));
            }
        }
    }

    // The groupings are links rather than a form, so a page with one turned off
    // has to carry that into every other link it offers.
    const off = await (await get(`${open.base}/pages?days=30&tasks=each`, 'right-password')).text();
    check('a grouping turned off is carried by the navigation', off.includes('href="journeys?days=30&amp;tasks=each"'));
    check('and by the period links', off.includes('href="pages?days=90&amp;tasks=each"'));
    check('and can be turned back on', off.includes('href="pages?days=30"'));
    check('each grouping has its own switch', off.includes('href="pages?days=30&amp;tasks=each&amp;examples=each"'));
    check('tasks per visit is shown with folding off', off.includes('Tasks and examples per visit'));
    const likelyPage = await (await get(`${open.base}/visits?days=30&people=likely`, 'right-password')).text();
    check('the likely-people view says what it hides', likelyPage.includes('look like a person') && likelyPage.includes('others are hidden'));
    check('the toggle and the period links carry the choice', likelyPage.includes('people=likely') && likelyPage.includes('likely people'));
    check('the default view hides nothing', !(await (await get(`${open.base}/visits?days=30`, 'right-password')).text()).includes('others are hidden'));
    check('and on the overview', (await (await get(`${open.base}/?days=7`, 'right-password')).text()).includes('Tasks and examples per visit'));

    const missing = await get(`${open.base}/nothing-here`, 'right-password');
    check('an unknown page is not found', missing.status === 404, `${missing.status}`);

    const text = await (await get(`${open.base}/problems?days=7`, 'right-password')).text();
    check('the problems page names the busy service', text.includes('mini-ide-result/unknown-host/busy'));

    const systemPage = await (await get(`${open.base}/system?days=1`, 'right-password')).text();
    check('the system page draws what Prometheus answered', systemPage.includes('Processor in use') && systemPage.includes('compile'));
    check('the system page draws a service with no limit', !systemPage.includes('Could not build'), systemPage.slice(0, 400));
} catch (e) {
    check('the service ran', false, e.message);
} finally {
    for (const child of services) child.kill();
    prometheus.close();
    rmSync(work, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
