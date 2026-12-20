// Loading the .NET runtime: one load shared by every caller, another after one
// that failed, and a load that stops part way through given up on. The
// runtime's own loader is a stand-in, which like the real one can't be used
// again once it has failed.
//
//   node test/runtime-loader.mjs

import { runtimeLoader } from '../web/wwwroot/runtime-loader.js';

let failures = 0;

const check = (what, ok, detail = '') => {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${ok || !detail ? '' : `: ${detail}`}`);
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const outcome = promise => promise.then(value => `loaded ${value}`, e => `failed ${e.message}`);

// `behave` answers each copy's create(), given how to say a file arrived.
function harness(behave, options = {}) {
    const asked = [];
    let failed = 0;
    let lose = null;

    const runtime = runtimeLoader(dotnet => dotnet.create(), () => { failed++; }, {
        load: async attempt => {
            asked.push(attempt);

            let progress;
            const dotnet = {
                withModuleConfig: config => { progress = config.onDownloadResourceProgress; return dotnet; },
                create: () => behave(attempt, () => progress())
            };

            return { dotnet };
        },
        watch: lost => { lose = lost; return () => { lose = null; }; },
        ...options
    });

    return { runtime, asked, failed: () => failed, lose: () => lose(), watching: () => lose !== null };
}

{
    const { runtime, asked, failed } = harness(async attempt => `copy ${attempt}`);
    const both = await Promise.all([outcome(runtime()), outcome(runtime())]);

    check('two callers share one load', both.join() === 'loaded copy 1,loaded copy 1' && asked.join() === '1', `${both}; ${asked}`);
    check('a later call gets the same runtime', await outcome(runtime()) === 'loaded copy 1' && asked.join() === '1', asked.join());
    check('no failure is reported', failed() === 0, String(failed()));
}

{
    const { runtime, asked, failed } = harness(async attempt => {
        if (attempt < 3) throw new Error(`offline ${attempt}`);
        return `copy ${attempt}`;
    });

    const seen = [await outcome(runtime()), await outcome(runtime()), await outcome(runtime()), await outcome(runtime())];

    check('a failed load is tried again with a fresh copy, and a good one is kept',
        seen.join() === 'failed offline 1,failed offline 2,loaded copy 3,loaded copy 3' && asked.join() === '1,2,3', `${seen}; ${asked}`);
    check('each failure is reported once', failed() === 2, String(failed()));
}

{
    const { runtime, asked } = harness(attempt => attempt === 1 ? new Promise(() => { }) : Promise.resolve(`copy ${attempt}`), { stalledMs: 50 });

    check('a load that never finishes is given up on', await outcome(runtime()) === 'failed the .NET runtime could not be downloaded');
    check('and tried again', await outcome(runtime()) === 'loaded copy 2' && asked.join() === '1,2', asked.join());
}

{
    const { runtime } = harness(async (attempt, arrived) => {
        for (let i = 0; i < 6; i++) {
            await sleep(60);
            arrived();
        }

        return 'slowly';
    }, { stalledMs: 200 });

    check('a slow load whose files keep arriving is left to finish', await outcome(runtime()) === 'loaded slowly');
}

{
    const { runtime, lose, watching } = harness(() => new Promise(() => { }), { stalledMs: 5000, lostMs: 50 });
    const started = Date.now();
    const load = outcome(runtime());

    lose();

    check('a load that has lost a file is given up on sooner', (await load).startsWith('failed') && Date.now() - started < 2000);
    check('and no longer listened to', !watching());
}

{
    const { runtime, lose } = harness(async (attempt, arrived) => {
        lose();

        for (let i = 0; i < 4; i++) {
            await sleep(60);
            arrived();
        }

        return 'after all';
    }, { stalledMs: 5000, lostMs: 200 });

    check('a load that recovers a lost file is left to finish', await outcome(runtime()) === 'loaded after all');
}

process.exit(failures ? 1 : 0);
