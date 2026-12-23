// Whether an automated browser, or a visit from a junk referrer, is counted.
//
// `navigator.webdriver` is set in a browser that is being driven rather than
// used, and never in one a person is sitting at. When it is set, events.js
// counts nothing: no event, no pageview, no time on page. The counters'
// pageviews are the markup's business (test/counted-pages.mjs); this is the
// helper's.
//
// A visit whose `document.referrer` is a host on events.js's junk list, or a
// subdomain of one, is not counted either.
//
//   node test/events-suppression.mjs

let failures = 0;

function check(what, ok, detail = '') {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

// The decision is read once when the module loads, so each browser is a fresh
// import behind its own globals. The query string is what stops the second
// import from being the first module again.
async function load(webdriver, referrer = '') {
    const sent = [];
    const umami = [];

    // Node defines `navigator` of its own, so the stub replaces it rather
    // than assigning over it.
    Object.defineProperty(globalThis, 'navigator', { value: { webdriver }, configurable: true });
    globalThis.location = { search: '', pathname: '/playground/' };
    globalThis.localStorage = { getItem: () => null };
    globalThis.document = {
        referrer,
        visibilityState: 'visible',
        getElementById: () => null,
        addEventListener: () => {},
        removeEventListener: () => {},
    };
    globalThis.window = {
        goatcounter: { count: entry => sent.push(entry) },
        umami: { track: (name, data) => umami.push(typeof name === 'function' ? name({ url: '/' }) : { name, data }) },
        addEventListener: () => {},
    };
    globalThis.window.self = globalThis.window.top = globalThis.window;

    const events = await import(`../web/wwwroot/events.js?webdriver=${webdriver}&referrer=${encodeURIComponent(referrer)}`);

    events.countEvent('mini-ide-open/test', 'test opened');
    events.countPageview('editor');
    events.countTimeOnPage('mini-ide-time');

    return { sent, umami, events };
}

const automated = await load(true);
check('an automated browser sends no event', automated.sent.length === 0, `${automated.sent.length} sent`);
check('an automated browser sends the second counter nothing', automated.umami.length === 0, `${automated.umami.length} sent`);

for (const referrer of ['https://aocr.org/', 'https://www.aocr.org/', 'https://www.aocr.org/a/page?q=1']) {
    const junk = await load(false, referrer);
    check(`a visit from ${referrer} sends nothing to either counter`,
        junk.sent.length === 0 && junk.umami.length === 0, `${junk.sent.length} and ${junk.umami.length} sent`);
}

for (const referrer of ['https://notaocr.org/', 'https://aocr.org.example.com/', 'https://example.com/aocr.org',
    'https://ghul.dev/', 'aocr.org', 'https://', 'not a url']) {
    const counted = await load(false, referrer);
    check(`a visit from '${referrer}' is counted`,
        counted.sent.length === 2 && counted.umami.length > 0, `${counted.sent.length} and ${counted.umami.length} sent`);
}

const reader = await load(false);
check('a reader\'s event is counted', reader.sent.length === 2, `${reader.sent.length} sent`);
check('a reader\'s pageview is counted', reader.sent.some(entry => entry.path === 'editor'));

// The second counter gets the page's own view, which GoatCounter counts by
// itself, and then everything GoatCounter is sent.
const urls = reader.umami.filter(entry => entry.url).map(entry => entry.url);
check('the second counter gets the page view and the in-page view',
    urls.join(' ') === '/playground/ editor', urls.join(' '));

const opened = reader.umami.find(entry => entry.name === 'mini-ide-open');
check('an event reaches the second counter with its properties',
    opened?.data?.host === 'test' && Object.keys(opened.data).length === 1, JSON.stringify(opened));

const mapped = [
    ['mini-ide-run/standalone/example/rosetta-code/fizzbuzz', 'mini-ide-run', { host: 'standalone', mode: 'example', program: 'rosetta-code/fizzbuzz' }],
    ['mini-ide-error/panel/script/main.js/TypeError/run', 'mini-ide-error', { host: 'panel', class: 'script', detail: 'main.js/TypeError/run' }],
    ['repl-error/worker', 'repl-error', { class: 'worker' }],
    ['mini-ide-time/standalone/2-10m', 'mini-ide-time', { host: 'standalone', band: '2-10m' }],
    ['repl-cell/ok', 'repl-cell', { outcome: 'ok' }],
    ['repl-open', 'repl-open', {}],
    ['something-new/a/b', 'something-new', { detail: 'a/b' }],
];

for (const [path, name, data] of mapped) {
    const event = reader.events.umamiEvent(path);
    check(`${path} becomes ${name} with its properties`,
        event.name === name && JSON.stringify(event.data) === JSON.stringify(data), JSON.stringify(event));
}

console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
