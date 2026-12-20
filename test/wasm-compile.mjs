// The compile service's --target wasm path, end to end: a program compiles to
// a module and the loader beside it, and the module runs under Node and prints
// what it should; source that does not compile reports its errors; a target
// the service does not know is refused; a .NET compile of the same source is
// still an assembly; a repeat is answered from the cache; a program that
// draws with ghul.raster writes its picture; a program that runs its tests
// with ghul.testing finds and runs them; a program that uses ghul-net fetches
// from a server here; a program that uses ghul-xml reads and selects from a
// document; and the assembly view of a wasm
// build is the program's WAT, marked with its source lines.
//
// Needs the compiler (GHUL_COMPILER_DLL, or the newest in the NuGet cache) and
// the library sources: GHUL_RUNTIME_SOURCE_DIR and GHUL_RUNTIME_SOURCE_VERSION. The drawing is checked where
// GHUL_RASTER_SOURCE_DIR and GHUL_RASTER_SOURCE_VERSION name raster's sources,
// and the tests where GHUL_TESTING_SOURCE_DIR and GHUL_TESTING_SOURCE_VERSION
// name testing's, the fetch where GHUL_NET_SOURCE_DIR and
// GHUL_NET_SOURCE_VERSION name ghul-net's, and the window where
// GHUL_GUI_SOURCE_DIR and GHUL_GUI_SOURCE_VERSION name ghul-gui's, and the
// document where GHUL_XML_SOURCE_DIR and GHUL_XML_SOURCE_VERSION name ghul-xml's.
//
//   node test/wasm-compile.mjs

const { spawn, execFile, execFileSync } = await import('child_process');
const { promisify } = await import('util');
const http = await import('http');
const { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } = await import('fs');
const { tmpdir } = await import('os');
const path = await import('path');
const { fileURLToPath } = await import('url');

const { libraryArguments, usesGui, usesNet, usesRaster, usesTesting, usesXml } = await import('../shared/wasm-libraries.js');
const { gl_worker } = await import('../web/wwwroot/gl-window.js');

let failures = 0;
const check = (what, ok, detail = '') => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || !detail ? '' : ' - ' + detail}`);
    if (!ok) failures++;
};

// The pieces that need no compiler.
check('library arguments put each library\'s files after its declaration',
    JSON.stringify(libraryArguments([
        { name: 'core', version: '1.0.0', root: '/c', files: ['/c/a.ghul'] },
        { name: 'runtime', version: '2.0.0', root: '/r', files: ['/r/b.ghul', '/r/c.ghul'] }
    ])) === JSON.stringify([
        '--library-source', 'core@1.0.0=/c', '/c/a.ghul',
        '--library-source', 'runtime@2.0.0=/r', '/r/b.ghul', '/r/c.ghul'
    ]));

check('the runtime\'s loader is named before its declaration',
    JSON.stringify(libraryArguments([
        { name: 'ghul-runtime', version: '1.0.0', root: '/r', files: ['/r/ghul-core/src/a.ghul'] }
    ])) === JSON.stringify([
        '--wasm-loader', '/r/ghul-core/host/loader.mjs',
        '--library-source', 'ghul-runtime@1.0.0=/r', '/r/ghul-core/src/a.ghul'
    ]));

check('a program naming Raster uses it', usesRaster('use Raster.IMAGE\n') && usesRaster('let i = Raster.IMAGE(1, 1)'));
check('a program that does not name it does not',
    !usesRaster('use IO.Std.write_line\n') && !usesRaster('let rasterise = 1\nlet Rasters = 2'));

check('a program naming Testing uses it', usesTesting('use Testing\n') && usesTesting('Testing.RUNNER.run(tests, args)'));
check('a program that does not name it does not',
    !usesTesting('use IO.Std.write_line\n') && !usesTesting('let testing = 1\nlet Testings = 2'));

check('a program naming one of ghul-net\'s namespaces uses it',
    usesNet('use Net.Http\n') && usesNet('use Net\nlet r = Http.get(url)'));
check('a program that only names the runtime\'s Net does not', !usesNet('use Net\nlet l = Tcp.listen(0)'));

check('a program naming Gui uses ghul-gui, and one that does not name it does not',
    usesGui('use Gui\n') && !usesGui('use IO.Std.write_line\nlet Guide = 1'));

check('a program naming Xml uses ghul-xml, and one that does not name it does not',
    usesXml('use Xml\n') && usesXml('let d = Xml.parse(text)') && !usesXml('let XmlText = 1\nlet xml = 2'));

const PORT = 5096;
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = mkdtempSync(path.join(tmpdir(), 'wasm-compile-test-'));

const service = spawn('node', ['compile-service/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), RESULT_CACHE_DIR: cacheDir },
    stdio: ['ignore', 'inherit', 'inherit']
});

async function post(body, route = '/compile') {
    const response = await fetch(`http://127.0.0.1:${PORT}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
    });

    return { status: response.status, result: await response.json() };
}

const HELLO = 'use IO.Std.write_line\n\nentry() is\n    write_line("hello {6 * 7}")\nsi\n';
const BROKEN = 'use IO.Std.write_line\n\nentry() is\n    write_line(no_such_thing)\nsi\n';
const DRAWING = 'use Raster.IMAGE\n\nentry() is\n    let image = IMAGE(40, 30)\n\n' +
    '    image.color(200ub, 40ub, 40ub)\n    image.stroke(3.0D)\n    image.line(0.0D, 0.0D, 40.0D, 30.0D)\n\n' +
    '    image.write("dot.png")\n    image.show("dot.png")\nsi\n';
// A test class outside any namespace, as a program here writes one: the
// runner has to find it through reflection on wasm as it does on .NET.
const TESTED = '@@rtti()\nuse Testing\n\nclass Checks is\n    init() is si\n\n' +
    '    @test()\n    adds() is\n        assert 1 + 1 == 2\n    si\nsi\n\n' +
    'entry(arguments: string[]) -> int => RUNNER.run(DISCOVERY.tests(), arguments)\n';
const WINDOWED = 'use default\nuse Gui\n\nlet window = use open_gl_window("Window", 100, 100)!\n' +
    'window.gl.clear()\nwindow.show()\n';

const READING = 'use default\n\nlet document = Xml.parse("<a><b n=\\"1\\"/><b n=\\"2\\"/></a>")!\n' +
    'for b in document.select("//b[@n > 1]")! do\n    write_line(b.to_string())\nod\n';

const FETCHING = 'use default\nuse Net.Http\n\nentry(args: string[]) -> Concurrency.Future is\n' +
    '    let response = (await get(args[0]))!\n    write_line("{response.status} {response.text}")\nsi\n';

try {
    for (let i = 0; ; i++) {
        try {
            await fetch(`http://127.0.0.1:${PORT}/health`);
            break;
        } catch (e) {
            if (i > 60) throw new Error('the service did not start');
            await new Promise(r => setTimeout(r, 500));
        }
    }

    const health = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
    check('health lists the wasm target', health.targets?.includes('wasm'),
        JSON.stringify(health.targets));

    // What the page asks, on the path it compiles through.
    const offered = await (await fetch(`http://127.0.0.1:${PORT}/compile`)).json();
    check('a GET of the compile path lists the wasm target', offered.targets?.includes('wasm'),
        JSON.stringify(offered));

    const wasm = await post({ source: HELLO, target: 'wasm' });
    const module = Buffer.from(wasm.result.module ?? '', 'base64');

    check('a wasm compile succeeds', wasm.status === 200 && wasm.result.ok,
        JSON.stringify(wasm.result.diagnostics));
    check('it returns a WebAssembly module', module.subarray(0, 4).equals(Buffer.from([0, 0x61, 0x73, 0x6d])));
    check('it returns the loader', /export\s+async\s+function\s+run/.test(wasm.result.loader ?? ''));
    check('it returns no assembly', wasm.result.assembly === undefined);

    if (wasm.result.ok) {
        const run = mkdtempSync(path.join(tmpdir(), 'wasm-compile-run-'));

        try {
            writeFileSync(path.join(run, 'main.wasm'), module);
            writeFileSync(path.join(run, 'main.mjs'), wasm.result.loader);

            const output = execFileSync('node', ['main.mjs'], { cwd: run, encoding: 'utf8' });

            check('the module runs and prints what it should', output === 'hello 42\n',
                JSON.stringify(output));
        } finally {
            rmSync(run, { recursive: true, force: true });
        }
    }

    const again = await post({ source: HELLO, target: 'wasm' });
    check('a repeat is answered from the cache', again.result.cached === true && again.result.module);

    const dotnet = await post({ source: HELLO });
    check('the same source without a target is still an assembly',
        dotnet.result.ok && dotnet.result.assembly && dotnet.result.module === undefined);

    const broken = await post({ source: BROKEN, target: 'wasm' });
    check('source that does not compile reports its errors',
        !broken.result.ok && broken.result.module === null &&
        broken.result.diagnostics.some(d => d.severity === 'error'));

    if (process.env.GHUL_RASTER_SOURCE_DIR) {
        const drawn = await post({ source: DRAWING, target: 'wasm' });

        check('a program that draws compiles for wasm', drawn.status === 200 && drawn.result.ok,
            JSON.stringify(drawn.result.diagnostics));

        if (drawn.result.ok) {
            const run = mkdtempSync(path.join(tmpdir(), 'wasm-compile-run-'));

            try {
                writeFileSync(path.join(run, 'main.wasm'), Buffer.from(drawn.result.module, 'base64'));
                writeFileSync(path.join(run, 'main.mjs'), drawn.result.loader);

                const output = execFileSync('node', ['main.mjs'], { cwd: run, encoding: 'utf8' });
                const picture = path.join(run, 'dot.png');

                check('it names its picture', output === '<<image dot.png>>\n', JSON.stringify(output));
                check('and writes it as a PNG', existsSync(picture)
                    && readFileSync(picture).subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
            } finally {
                rmSync(run, { recursive: true, force: true });
            }
        }
    }

    // .NET compiles against the ghul.testing assembly the browser loads.
    const testedForDotnet = await post({ source: TESTED });
    check('a program that runs its tests compiles for .NET', testedForDotnet.result.ok && testedForDotnet.result.assembly,
        JSON.stringify(testedForDotnet.result.diagnostics));

    if (process.env.GHUL_TESTING_SOURCE_DIR) {
        const tested = await post({ source: TESTED, target: 'wasm' });

        check('a program that runs its tests compiles for wasm', tested.status === 200 && tested.result.ok,
            JSON.stringify(tested.result.diagnostics));

        if (tested.result.ok) {
            const run = mkdtempSync(path.join(tmpdir(), 'wasm-compile-run-'));

            try {
                writeFileSync(path.join(run, 'main.wasm'), Buffer.from(tested.result.module, 'base64'));
                writeFileSync(path.join(run, 'main.mjs'), tested.result.loader);

                const output = execFileSync('node', ['main.mjs'], { cwd: run, encoding: 'utf8' });

                check('it finds its test and runs it', output === 'TAP version 14\n1..1\nok 1 - Checks.adds\n',
                    JSON.stringify(output));
            } finally {
                rmSync(run, { recursive: true, force: true });
            }
        }
    }

    if (process.env.GHUL_NET_SOURCE_DIR) {
        const fetching = await post({ source: FETCHING, target: 'wasm' });

        check('a program that fetches compiles for wasm', fetching.status === 200 && fetching.result.ok,
            JSON.stringify(fetching.result.diagnostics));

        if (fetching.result.ok) {
            const run = mkdtempSync(path.join(tmpdir(), 'wasm-compile-run-'));
            const server = http.createServer((request, response) => response.end(`you asked for ${request.url}`));

            try {
                await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
                writeFileSync(path.join(run, 'main.wasm'), Buffer.from(fetching.result.module, 'base64'));
                writeFileSync(path.join(run, 'main.mjs'), fetching.result.loader);

                // Not the synchronous call: the server answers from this process.
                const { stdout } = await promisify(execFile)('node',
                    ['main.mjs', `http://127.0.0.1:${server.address().port}/page`], { cwd: run, encoding: 'utf8' });

                check('it prints what the server sent', stdout === '200 you asked for /page\n', JSON.stringify(stdout));
            } finally {
                server.close();
                rmSync(run, { recursive: true, force: true });
            }
        }

        if (process.env.GHUL_LLVM) {
            const native = await post({ source: FETCHING, target: 'llvm' }, '/compile/view');

            check('its native listing does not need libcurl', native.status === 200 && native.result.ok
                && native.result.text?.length > 0, JSON.stringify({ ...native.result, text: undefined }));
        }
    }

    if (process.env.GHUL_GUI_SOURCE_DIR) {
        const drawing = await post({ source: WINDOWED, target: 'wasm' });

        check('a program that opens an OpenGL window compiles for wasm', drawing.status === 200 && drawing.result.ok,
            JSON.stringify(drawing.result.diagnostics));

        if (drawing.result.ok) {
            const imports = WebAssembly.Module.imports(await WebAssembly.compile(
                Buffer.from(drawing.result.module, 'base64'), { builtins: ['js-string'] }));

            const called = imports.filter(i => i.module === 'ghul:extern').map(i => i.name);
            const supplied = gl_worker(() => { });
            const missing = called.filter(name => typeof supplied[name] !== 'function');

            check('the page supplies every function the window calls', called.length > 0 && missing.length === 0,
                JSON.stringify({ called: called.length, missing }));
        }

        if (process.env.GHUL_LLVM) {
            const native = await post({ source: WINDOWED, target: 'llvm' }, '/compile/view');

            check('its native listing does not need OpenGL', native.status === 200 && native.result.ok
                && native.result.text?.length > 0, JSON.stringify({ ...native.result, text: undefined }));
        }
    }

    if (process.env.GHUL_XML_SOURCE_DIR) {
        const reading = await post({ source: READING, target: 'wasm' });

        check('a program that reads XML compiles for wasm', reading.status === 200 && reading.result.ok,
            JSON.stringify(reading.result.diagnostics));

        if (reading.result.ok) {
            const run = mkdtempSync(path.join(tmpdir(), 'wasm-compile-run-'));

            try {
                writeFileSync(path.join(run, 'main.wasm'), Buffer.from(reading.result.module, 'base64'));
                writeFileSync(path.join(run, 'main.mjs'), reading.result.loader);

                const output = execFileSync('node', ['main.mjs'], { cwd: run, encoding: 'utf8' });

                check('it prints the element it selected', output === '<b n="2"/>\n', JSON.stringify(output));
            } finally {
                rmSync(run, { recursive: true, force: true });
            }
        }
    }

    const viewed = await post({ source: HELLO, target: 'wasm' }, '/compile/view');

    check('the view of a wasm build is WAT', viewed.status === 200 && viewed.result.ok
        && viewed.result.language === 'wat' && viewed.result.text.startsWith('(module'),
        JSON.stringify({ status: viewed.status, ...viewed.result, text: viewed.result.text?.slice(0, 80) }));
    check('it is the program\'s own functions, with the rest counted',
        viewed.result.omitted > 0 && viewed.result.text.includes('$entry'), String(viewed.result.omitted));
    check('its instructions carry the line they came from',
        viewed.result.lines?.includes(4) && viewed.result.text.includes(';; main.ghul:4'), JSON.stringify(viewed.result.lines));

    const whole = await post({ source: HELLO, target: 'wasm', scope: 'all' }, '/compile/view');

    check('the whole module is there when asked for', whole.result.ok && whole.result.omitted === 0
        && whole.result.text.length > viewed.result.text.length, String(whole.result.text?.length));

    const unknown = await post({ source: HELLO, target: 'jvm' });
    check('an unknown target is refused', unknown.status === 400, String(unknown.status));
} finally {
    service.kill();
    rmSync(cacheDir, { recursive: true, force: true });
}

console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
