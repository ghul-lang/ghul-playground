// The playground page works out the directory it is served from, so the same
// build runs at the root of its own host and under /playground/ on ghul.dev.
// This runs index.html's own base script against the paths it has to handle,
// and checks its list of collections is collections.js's. It also checks which
// files are fetched for a program opened by path: those the collection's index
// says the program has, and all of them where the index can't say.
//
//   node test/base-path.mjs

import { readFileSync } from 'fs';
import { COLLECTION_NAMES, pathBelowBase, requestedProgram } from '../web/wwwroot/collections.js';

let failures = 0;

const check = (what, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${ok ? '' : `: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`}`);
};

const html = readFileSync(new URL('../web/wwwroot/index.html', import.meta.url), 'utf8');
const script = /<script>\s*(\(function \(\) \{[\s\S]*?\}\)\(\);)\s*<\/script>/.exec(html)?.[1];

check('index.html has a base script', typeof script, 'string');

// The base the script sets for a page served at `pathname`.
function baseFor(pathname) {
    let base = null;

    const document = {
        querySelector: () => ({ setAttribute: (name, value) => { if (name === 'href') base = value; } })
    };

    new Function('location', 'document', script)({ pathname }, document);

    return base;
}

// The base written in the page, before any script runs, is ghul.dev's, and it
// comes ahead of everything that resolves against it: the browser's preload
// scanner reads ahead of the script and fetches those files from wherever the
// written base says.
const head = html.slice(0, html.indexOf('</head>'));
const written = /<base href="([^"]*)">/.exec(head);

check('the page writes the base ghul.dev serves it from', written?.[1], '/playground/');
check('ahead of the first file it names',
    written !== null && written.index < head.search(/(?:href|src)="(?!\/|https?:)/), true);

const listed = JSON.parse(/var collections = (\[[^\]]*\])/.exec(script)[1].replaceAll("'", '"'));

check('the base script lists the collections collections.js has', listed, COLLECTION_NAMES);

check('the root of its own host', baseFor('/'), '/');
check('index.html by name', baseFor('/index.html'), '/');
check('a program by path', baseFor('/rosetta-code/100-doors'), '/');
check('a program with a part', baseFor('/rosetta-code/fizzbuzz/02-pipes'), '/');
check('under ghul.dev', baseFor('/playground/'), '/playground/');
check('a program by path under ghul.dev', baseFor('/playground/rosetta-code/100-doors'), '/playground/');
check('a program with a part under ghul.dev', baseFor('/playground/rosetta-code/fizzbuzz/02-pipes'), '/playground/');
check('an example under ghul.dev', baseFor('/playground/ghul-examples/functional/02-map-filter-reduce'), '/playground/');

check('a program path below the root', pathBelowBase('/rosetta-code/100-doors', '/'), '/rosetta-code/100-doors');
check('a program path below /playground/', pathBelowBase('/playground/rosetta-code/100-doors', '/playground/'), '/rosetta-code/100-doors');
check('the base itself', pathBelowBase('/playground/', '/playground/'), '/');

// Where an example's source is read from, and the ghul.dev page it links back to.
const whole = requestedProgram('/ghul-examples/generics');
const first = requestedProgram('/ghul-examples/functional/01-first-class-functions');
const later = requestedProgram('/ghul-examples/functional/02-map-filter-reduce');

check("a whole example's source", whole.source.endsWith('/examples/generics/generics.ghul'), true);
check("a whole example's page", whole.page, 'https://ghul.dev/examples/generics');
check("a topic's first program is on the topic's page", first.page, 'https://ghul.dev/examples/functional');
check("a later program's source", later.source.endsWith('/examples/functional/02-map-filter-reduce/02-map-filter-reduce.ghul'), true);
check("a later program's page", later.page, 'https://ghul.dev/examples/functional-02-map-filter-reduce');
check("a whole example's title", whole.title, 'generics');
check("a later program's title", later.title, 'functional: map filter reduce');
check('a name that is not an example', requestedProgram('/ghul-examples/Not An Example').error, 'ghul-examples/Not An Example is not the name of a program');

// A task whose slug has a letter outside ASCII: the browser hands the path
// over percent-encoded, and the corpus's directory name is what the source,
// the task.json and the ghul.dev page links are built from.
const erdos = requestedProgram('/rosetta-code/erd%C5%91s-woods-numbers');

check('a percent-encoded slug names the task', erdos.name, 'rosetta-code/erdős-woods-numbers');
check("a percent-encoded slug reads the task's source", erdos.source,
    'https://raw.githubusercontent.com/ghul-lang/ghul-rosetta-code/main/tasks/erdős-woods-numbers/erdős-woods-numbers.ghul');
check("a percent-encoded slug reads the task's task.json", erdos.about,
    'https://raw.githubusercontent.com/ghul-lang/ghul-rosetta-code/main/tasks/erdős-woods-numbers/task.json');
check("a percent-encoded slug links to the task's page", erdos.page, 'https://ghul.dev/rosetta/erdős-woods-numbers');

// A name a suggestion carries has already been decoded, and reads as itself.
check('a decoded slug reads the same task',
    requestedProgram('/rosetta-code/erdős-woods-numbers').source, erdos.source);

// So does the same name spelled with a combining mark, as another writer of
// the address could have handed it over.
check('a combining-mark spelling reads the same task',
    requestedProgram('/rosetta-code/erdo%CC%8Bs-woods-numbers').source, erdos.source);

// A % that opens no escape is refused where the output is shown, not thrown
// while the page loads.
check('a stray % is refused, not thrown',
    requestedProgram('/rosetta-code/100%').error, 'rosetta-code/100% is not the name of a program');

// Loads a program from `files`, a map of address to content, and answers it
// with the names of the files that were asked for and weren't there. An index
// is read once per page, so each load has a copy of the module to itself.
let copies = 0;

async function load(path, files) {
    const { loadProgram, requestedProgram } = await import(`../web/wwwroot/collections.js?copy=${++copies}`);
    const missing = [];

    const program = await loadProgram(requestedProgram(path), async url => {
        if (!(url in files)) missing.push(url.slice(url.lastIndexOf('/') + 1));

        return new Response(files[url] ?? '', { status: url in files ? 200 : 404 });
    });

    return { program, missing: missing.sort() };
}

const OPTIONAL = ['playground-files', 'playground-unsupported', 'run.args'];

const ROSETTA = 'https://raw.githubusercontent.com/ghul-lang/ghul-rosetta-code/';
const EXAMPLES = 'https://raw.githubusercontent.com/ghul-lang/ghul-examples/';

const rosetta = {
    [`${ROSETTA}main/tasks/plain/plain.ghul`]: 'plain source',
    [`${ROSETTA}main/tasks/plain/task.json`]: '{ "task": "Plain" }',
    [`${ROSETTA}main/tasks/full/01-all/01-all.ghul`]: 'full source',
    [`${ROSETTA}main/tasks/full/task.json`]: '{ "task": "Full" }',
    [`${ROSETTA}main/tasks/full/01-all/playground-unsupported`]: 'it needs a socket\n',
    [`${ROSETTA}main/tasks/full/01-all/playground-files`]: 'notes/one.txt\n',
    [`${ROSETTA}main/tasks/full/01-all/notes/one.txt`]: 'one',
    [`${ROSETTA}main/tasks/full/01-all/run.args`]: '-c\nalpha beta\n'
};

const rosettaIndex = {
    [`${ROSETTA}index/index.json`]: JSON.stringify({
        tasks: [
            { slug: 'plain', parts: [{ id: 'plain', playground: true, files: [], args: [], wasm: true }] },
            { slug: 'full', parts: [{
                id: 'full/01-all', playground: false, args: ['-c', 'alpha beta'],
                files: [{ name: 'one.txt', path: 'tasks/full/01-all/notes/one.txt' }]
            }] }
        ]
    })
};

const contents = ({ source, unsupported, files, arguments: args }) =>
    ({ source, unsupported, files: files.map(f => f.name), arguments: args });

const FULL = { source: 'full source', unsupported: 'it needs a socket', files: ['notes/one.txt'], arguments: ['-c', 'alpha beta'] };
const PLAIN = { source: 'plain source', unsupported: null, files: [], arguments: [] };

{
    const { program, missing } = await load('/rosetta-code/plain', { ...rosetta, ...rosettaIndex });

    check('a task with no optional files asks for none of them', missing, []);
    check('and loads', contents(program), PLAIN);
    check('and runs on wasm, as the index says', program.wasm, true);
}

{
    const { program, missing } = await load('/rosetta-code/full/01-all', { ...rosetta, ...rosettaIndex });

    check('a task with all of them loads each', contents(program), FULL);
    check('and asks for nothing that is not there', missing, []);
}

{
    const { program, missing } = await load('/rosetta-code/plain', rosetta);

    check('without the index, every optional file is asked for', missing, ['index.json', ...OPTIONAL]);
    check('and the task still loads', contents(program), PLAIN);
    check('as does one that has them', contents((await load('/rosetta-code/full/01-all', rosetta)).program), FULL);
}

{
    const other = { [`${ROSETTA}index/index.json`]: '{ "tasks": [] }' };

    check('so is every one of a task the index does not hold yet',
        (await load('/rosetta-code/plain', { ...rosetta, ...other })).missing, OPTIONAL);
}

const examples = {
    [`${EXAMPLES}main/examples/literals/literals.ghul`]: 'plain source',
    [`${EXAMPLES}main/examples/functional/01-map/01-map.ghul`]: 'full source',
    [`${EXAMPLES}main/examples/functional/01-map/run.args`]: 'one\n'
};

const examplesIndex = withNames => ({
    [`${EXAMPLES}index/index.json`]: JSON.stringify({
        topics: [
            { slug: 'literals', pieces: [{ id: 'literals', ...(withNames ? { optional_files: [] } : {}) }] },
            { slug: 'functional', pieces: [{ id: 'functional/01-map', ...(withNames ? { optional_files: ['run.args'] } : {}) }] }
        ]
    })
});

{
    const { program, missing } = await load('/ghul-examples/literals', { ...examples, ...examplesIndex(true) });

    check('an example with no optional files asks for none of them', missing, []);
    check('and is not taken for one built for the other targets', program.indexed, false);
}

{
    const { program, missing } = await load('/ghul-examples/functional/01-map', { ...examples, ...examplesIndex(true) });

    check('an example with arguments loads them', program.arguments, ['one']);
    check('and asks for nothing else', missing, []);
}

check('an examples index that does not list the files has them asked for',
    (await load('/ghul-examples/literals', { ...examples, ...examplesIndex(false) })).missing, OPTIONAL);

console.log(failures ? `${failures} failure(s)` : 'all checks passed');
process.exit(failures ? 1 : 0);
