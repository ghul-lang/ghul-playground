// The browser side of the wasm target, as far as Node can run it: the worker
// script with the loader the compiler writes, standard input through the
// shared buffer, a file the program writes shown as a picture, an unhandled
// exception shown as the .NET runner shows one, and the helpers the page
// decides with.
//
// The worker script is run in a Node worker thread with the few browser
// globals it uses supplied, so it is the page's own code that is tested rather
// than a copy of it.
//
// Needs the compiler and the library sources, as test/wasm-compile.mjs does.
//
//   node test/wasm-worker.mjs

const { Worker } = await import('worker_threads');
const { execFileSync } = await import('child_process');
const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('fs');
const { tmpdir } = await import('os');
const path = await import('path');
const { fileURLToPath, pathToFileURL } = await import('url');

const { resolveCompiler } = await import('../shared/toolchain.js');
const { resolveWasmLibraries } = await import('../shared/wasm-libraries.js');
const { unhandledException, needsDotnet, wasmSupported } = await import('../web/wwwroot/wasm-support.js');
const { inputBuffer, supplyInput } = await import('../web/wwwroot/wasm-input.js');
const { startFailure } = await import('../web/wwwroot/wasm-run.js');
const { gl_page } = await import('../web/wwwroot/gl-window.js');
const { LiveOutput } = await import('../web/wwwroot/live-output.js');
const { wasmFlag, dataFilePaths } = await import('../web/wwwroot/collections.js').catch(() => ({}));

let failures = 0;
const check = (what, ok, detail = '') => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || !detail ? '' : ' - ' + detail}`);
    if (!ok) failures++;
};

check('an unhandled exception reads as the .NET runner shows one',
    unhandledException('Unhandled exception. Ghul.InvalidOperationException: boom\n')
        === '[unhandled: InvalidOperationException: boom]');
check('ordinary standard error is not an exception', unhandledException('warning: careful\n') === null);

check('a construct wasm cannot compile falls back to .NET',
    needsDotnet([{ severity: 'error', message: 'code generation for a decimal literal is not supported on the wasm target' }]));
check('a .NET API the core library lacks falls back to .NET',
    needsDotnet([{ severity: 'error', message: "member 'File' not found in 'IO'" }]));
check('a feature the wasm target lacks falls back to .NET',
    needsDotnet([{ severity: 'error', message: "pointer types not supported on the 'wasm' target" }]));
check('a type error does not fall back',
    !needsDotnet([{ severity: 'error', message: 'cannot assign string to int' }]));
check('warnings alone do not fall back',
    !needsDotnet([{ severity: 'warn', message: 'not supported on the wasm target' }]));

check('a program that could not be started says what failed and how',
    startFailure('module', 'CompileError') === 'module/CompileError');
check('and nothing that is not on its lists',
    startFailure('a step', 'a name the program chose') === 'worker/other' && startFailure('worker', undefined) === 'worker/other');

check('this Node can run a wasm build', await wasmSupported());

if (wasmFlag) {
    const index = { tasks: [{ slug: 'a', parts: [{ id: 'a', wasm: true }] },
        { slug: 'b', parts: [{ id: 'b/01-x', wasm: false }, { id: 'b/02-y', wasm: true }] }] };

    check('a flagged program runs on wasm', wasmFlag(index, 'a') && wasmFlag(index, 'b/02-y'));
    check('an unflagged or unknown program does not',
        !wasmFlag(index, 'b/01-x') && !wasmFlag(index, 'c') && !wasmFlag(null, 'a'));
}

if (dataFilePaths) {
    const root = 'https://example.org/repo/';
    const named = dataFilePaths('../../data/words.txt\nnotes.txt\nmaths/square.ghi\n# a comment\n',
        `${root}tasks/t/playground-files`, root).map(f => f.name);

    check('a shared file is named by its last segment, and a task\'s own by its path there',
        JSON.stringify(named) === JSON.stringify(['words.txt', 'notes.txt', 'maths/square.ghi']), JSON.stringify(named));

    const fixture = dataFilePaths('fixture/input.txt\nfixture/docs/.keep\n',
        `${root}tasks/t/playground-files`, root).map(f => f.name);

    check('a file in the task\'s fixture is named as if the fixture were the working directory',
        JSON.stringify(fixture) === JSON.stringify(['input.txt', 'docs/.keep']), JSON.stringify(fixture));

    let refused = false;

    try {
        dataFilePaths('../../../elsewhere.txt', `${root}tasks/t/playground-files`, root);
    } catch {
        refused = true;
    }

    check('a file outside the repository is refused', refused);
}

// A program that reads two lines, echoes them, and then throws.
const SOURCE = `use IO.Std.write_line

entry() is
    let first = IO.Std.read_line()
    let second = IO.Std.read_line()

    write_line("got {first} and {second}")
    write_line("then {IO.Std.read_line() ?? "the end"}")

    throw Ghul.InvalidOperationException("boom")
si
`;

// A program that writes a picture and names it, as ghul.raster's `show`
// does. The host import is declared here, as the core library declares it,
// so the test does not wait on a core library that writes files itself.
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const PICTURE_SOURCE = `use IO.Std.write_line

@intrinsic("host.file_written")
written(path: string, content: string)

entry() is
    write_line("drawing")
    written("dot.png", "${PICTURE}")
    write_line("<<image ./dot.png>>")
    write_line("done")
si
`;

// A program that reads the files it starts with, one of them as bytes, and
// writes one of its own.
const FILES_SOURCE = `use IO.Std.write_line

entry() is
    for line in IO.File.read_all_lines("words.txt") do
        write_line("read {line}")
    od

    write_line(IO.File.read_all_text("notes.txt"))
    write_line("{IO.File.read_all_bytes("data.bin").count} {IO.File.exists("missing.txt")}")

    IO.File.write_all_text("notes.txt", "changed")
    write_line(IO.File.read_all_text("notes.txt"))
si
`;

// A program that writes a file in the temporary directory and reads it back.
const TEMP_SOURCE = `use IO.Std.write_line

entry() is
    let file = IO.Path.combine(IO.Path.get_temp_path(), "scratch.txt")

    IO.File.write_all_text(file, "kept")
    write_line("{IO.Directory.exists(IO.Path.get_temp_path())} {IO.File.read_all_text(file)}")
si
`;

// A program that opens an OpenGL window.
const WINDOW_SOURCE = `use default
use Gui

case open_gl_window("Window", 100, 100)
when failed: Ghul.Result.ERROR[GLWindow, IO.Error] then write_line("refused: {failed.error}")
else write_line("opened")
esac
`;

const work = mkdtempSync(path.join(tmpdir(), 'wasm-worker-test-'));

const workerScript = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)),
    '../web/wwwroot/wasm-worker.js')).href;

const glScript = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)),
    '../web/wwwroot/gl-window.js')).href;

// The browser globals the worker script uses, then the script itself.
const shim = `
    const { parentPort } = await import('worker_threads');
    globalThis.self = globalThis;
    globalThis.postMessage = message => parentPort.postMessage(message);
    parentPort.on('message', data => self.onmessage({ data }));
    const { wasmWorker } = await import(${JSON.stringify(workerScript)});
    const { gl_worker } = await import(${JSON.stringify(glScript)});
    wasmWorker(gl_worker);
    parentPort.postMessage({ type: 'loaded' });
`;

// What the worker says when `loader` is what it is given to start.
async function failureOf(loader) {
    const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(shim)}`));

    try {
        return await new Promise((resolve, reject) => {
            worker.on('error', reject);
            worker.on('message', message => {
                if (message.type === 'loaded') {
                    worker.postMessage({ module: new Uint8Array([1, 2, 3]), loader, args: [], files: {}, input: inputBuffer() });
                } else {
                    resolve(message.type === 'failed' ? startFailure(message.step, message.name) : message.type);
                }
            });
        });
    } finally {
        await worker.terminate();
    }
}

{
    const refused = await failureOf('export const run = async ({ module }) => { await WebAssembly.compile(module); }');
    const unparsed = await failureOf('export const run = (');

    check('a module the engine refuses is a failure of the module', refused === 'module/CompileError', refused);
    check('a loader that does not parse is a failure of the loader', unparsed === 'loader/SyntaxError', unparsed);
}

// Compiles `source` for the wasm target and runs it in the worker script,
// answering each request for input with the next of `lines`. Answers what it
// printed, the files it wrote, how often it asked for input, and its exit
// status. `files` are the files the program starts with, as the page hands
// them to the run. Answers null, without running it, where the loader the
// compiler wrote has no `needs` among its host functions.
async function compileAndRun(name, source, lines = [], needs = null, startFiles = {}) {
    const [compiler, wasm] = await Promise.all([resolveCompiler(), resolveWasmLibraries()]);

    if (!wasm) throw new Error('set GHUL_RUNTIME_SOURCE_DIR');

    writeFileSync(path.join(work, `${name}.ghul`), source);

    execFileSync('dotnet', [compiler, '--target', 'wasm', ...wasm.forSource(source).args,
        '-o', path.join(work, `${name}.wasm`), path.join(work, `${name}.ghul`)], { stdio: 'inherit' });

    const loader = readFileSync(path.join(work, `${name}.mjs`), 'utf8');

    if (needs && !loader.includes(needs)) return null;
    const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(shim)}`));
    const input = inputBuffer();
    const files = new Map();

    let output = '';
    let asked = 0;

    // A page that doesn't show windows.
    const glWindow = gl_page({ open: () => null });

    const code = await new Promise((resolve, reject) => {
        worker.on('error', reject);
        worker.on('message', message => {
            if (glWindow.receive(message)) return;

            switch (message.type) {
                case 'loaded':
                    worker.postMessage({
                        module: readFileSync(path.join(work, `${name}.wasm`)),
                        loader,
                        args: [],
                        files: startFiles,
                        input
                    });
                    break;

                case 'output':
                    output += message.stream === 'stderr'
                        ? (unhandledException(message.text) ?? message.text)
                        : message.text;
                    break;

                case 'file':
                    // Recorded with what had been printed by then, to show
                    // the file arrives ahead of the marker naming it.
                    files.set(message.path, { bytes: message.bytes, before: output });
                    break;

                case 'input':
                    asked++;
                    supplyInput(input, lines.length ? `${lines.shift()}\n` : null);
                    break;

                case 'exit':
                    resolve(message.code);
                    break;

                case 'failed':
                    reject(new Error(message.message));
                    break;
            }
        });
    });

    await worker.terminate();

    return { output, files, asked, code };
}

try {
    const { output, asked, code } = await compileAndRun('main', SOURCE, ['alpha', 'beta']);

    check('the program read its input a line at a time', asked >= 3, `asked ${asked} times`);
    check('what it printed reached the page', output.startsWith('got alpha and beta\nthen the end\n'),
        JSON.stringify(output));
    check('its unhandled exception is shown as .NET shows one',
        output.includes('[unhandled: InvalidOperationException: boom]'), JSON.stringify(output));
    check('it ended with .NET\'s status for an unhandled exception', code === 134, String(code));

    // A loader that predates the host import cannot instantiate a module
    // that declares it, so there is nothing to run until the compiler the
    // playground pins writes one that has it.
    const drawn = await compileAndRun('picture', PICTURE_SOURCE, [], 'file_written');

    if (!drawn) {
        console.log('skip  pictures: this compiler\'s loader does not hand written files to the page');
    } else {
        const file = drawn.files.get('dot.png');

        check('the file the program wrote reached the page', file !== undefined, [...drawn.files.keys()].join(', '));
        check('it arrived before the marker naming it', file?.before === 'drawing\n', JSON.stringify(file?.before));
        check('its bytes are the ones the program wrote',
            Buffer.from(file?.bytes ?? []).toString('base64') === PICTURE);

        // What the page does with the run: the marker shown as the picture.
        const live = new LiveOutput({ readFile: p => drawn.files.get(p.replace(/^(\.\/)+/, ''))?.bytes ?? null });

        live.feed(drawn.output);
        live.finish();

        check('the marker is shown as the picture', live.images.length === 1 && live.images[0].name === 'dot.png'
            && live.images[0].url === `data:image/png;base64,${PICTURE}`, JSON.stringify(live.images.map(i => i.name)));
        check('and is taken out of the text', live.text === 'drawing\ndone\n', JSON.stringify(live.text));
    }

    // A program starts with the files it is given, which it reads by name,
    // and what it writes over one is its own. Needs a loader that hands the
    // files to the program and a core library that takes them.
    const runtime = (await resolveWasmLibraries()).libraries.find(l => l.name === 'ghul-runtime');
    const coreTakesFiles = readFileSync(path.join(runtime.root, 'ghul-core/src/file_system.ghul'), 'utf8').includes('input_file_count');

    const read = coreTakesFiles
        ? await compileAndRun('files', FILES_SOURCE, [], 'input_file_count', {
            'words.txt': 'alpha\nbeta\n',
            'notes.txt': 'from the notes \u20ac',
            'data.bin': new Uint8Array(256)
        })
        : null;

    if (!read) {
        console.log('skip  files: this compiler\'s loader or core library does not hand files to the program');
    } else {
        check('the program read the files it was given', read.output.startsWith('read alpha\nread beta\nfrom the notes \u20ac\n256 false\n'),
            JSON.stringify(read.output));
        check('what it wrote over one replaced it', read.output.endsWith('changed\n'), JSON.stringify(read.output));
        check('and reached the page', Buffer.from(read.files.get('notes.txt')?.bytes ?? []).toString() === 'changed');
        check('it ended normally', read.code === 0, String(read.code));

        // The temporary directory exists from the start, so a program can
        // write there as it does under Node.
        const temp = await compileAndRun('temp', TEMP_SOURCE, [], 'input_file_count', {});
        check('the temporary directory exists and holds what is written there', temp.output === 'true kept\n', JSON.stringify(temp.output));
        check('it ended normally', temp.code === 0, String(temp.code));
    }

    if (process.env.GHUL_GUI_SOURCE_DIR) {
        const refused = await compileAndRun('window', WINDOW_SOURCE);

        check('a program opening a window on a page without one is told so',
            refused.output.startsWith('refused: ') && refused.output.includes('there is no display') && refused.code === 0,
            JSON.stringify(refused));
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}

console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
