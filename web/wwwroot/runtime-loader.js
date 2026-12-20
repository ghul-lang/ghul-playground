// Loading the .NET runtime, once for a page, and again after a load that
// failed.
//
// The runtime's own loader can't be used twice: once it has failed, every
// later attempt fails too, with its files no longer asked for. A fresh copy of
// its module has none of that state, and asking for the same file with a
// different query string is what makes the browser load one.

const LOADER = './_framework/dotnet.js';

// A file that never arrives usually leaves the runtime's loader waiting for
// ever rather than failing, so a load with no file finishing for this long has
// failed. Generous, since the largest file can take a slow phone a minute.
const STALLED_MS = 120_000;

// The same once a request has been lost, which the loader leaves as a promise
// rejected with nobody to handle it. It asks for the file again, so one loss
// is not yet a failure.
const LOST_MS = 20_000;

// Calls `lost` for each such rejection, until the function it answers is
// called.
function watchRejections(lost) {
    window.addEventListener('unhandledrejection', lost);

    return () => window.removeEventListener('unhandledrejection', lost);
}

// The address is resolved through the page's import map, which is what gives
// the loader its published name, before the query is added to it.
const loaderFor = attempt => import(attempt === 1 ? LOADER : `${import.meta.resolve(LOADER)}?attempt=${attempt}`);

// Answers a function giving a promise of the runtime. `start` is handed the
// loader's `dotnet` and answers what the page wants of it. Calls share one
// load, finished or not, until it fails: the next call after that tries again.
// `failed` is called once for each load that fails.
export function runtimeLoader(start, failed = () => { }, { load = loaderFor, watch = watchRejections, stalledMs = STALLED_MS, lostMs = LOST_MS } = {}) {
    let attempts = 0;
    let current = null;

    async function attempt(number) {
        let timer = null;
        let stalled;

        const stall = new Promise((_, reject) => { stalled = reject; });

        let patience = stalledMs;

        const progressed = () => {
            clearTimeout(timer);
            timer = setTimeout(() => stalled(new Error('the .NET runtime could not be downloaded')), patience);
        };

        progressed();

        // Only the first loss starts the shorter wait: a file arriving is what
        // starts it again.
        const unwatch = watch(() => {
            if (patience === lostMs) return;

            patience = lostMs;
            progressed();
        });

        try {
            return await Promise.race([stall, (async () => {
                const { dotnet } = await load(number);

                dotnet.withModuleConfig({ onDownloadResourceProgress: progressed });

                return await start(dotnet);
            })()]);
        } finally {
            // A file can still finish after a load has failed, which starts
            // the timer again, but by then nothing is waiting on it.
            clearTimeout(timer);
            unwatch();
        }
    }

    return () => {
        if (!current) {
            const mine = attempt(++attempts);

            current = mine;

            mine.catch(() => {
                current = null;
                failed();
            });
        }

        return current;
    };
}
