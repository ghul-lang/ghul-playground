// The libraries a program compiled with --target wasm is built against.
//
// A wasm build loads no .NET assemblies. What they supply on .NET comes from
// ghul-runtime, compiled into the module from source: its ghul-core/ tree
// gives the built-in types their members, and its ghul-runtime/ tree supplies
// the pipes and the rest of Ghul. The two trees are one library, passed to
// the compiler as `--library-source ghul-runtime@<version>=<root>` followed
// by both trees' files, which is the command line ghul-cli writes for
// `ghul run --target wasm`. The loader that runs the module ships with the
// core tree.
//
// The image checks the runtime out at the tag of the ghul.runtime package the
// .NET build references, the same in the compile and analyse images.
//
// ghul-raster, for a program that draws, and ghul-testing, for a program that
// finds and runs its tests, are optional libraries: each one's sources at the
// tag of the package the .NET build references, every .ghul file under its
// src/. ghul-net, for a program that fetches from the web, is the same but has
// no package, so a program that uses it is only for wasm. So is ghul-gui, for
// a program that opens a window: its src/, and the OpenGL library in its gl/,
// which need ghul-raster too. ghul-xml, for a program that reads or writes
// XML, is another with no package. Raster roughly doubles what a compile reads, so an optional library is
// only added for a program that names its namespace.

const { readdir } = require('fs/promises');
const { existsSync } = require('fs');
const path = require('path');

// Every .ghul file under `directory`, sorted so the command line, and the
// toolchain identity hashed from it, do not depend on directory order.
async function ghulFilesUnder(directory) {
    const found = [];

    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);

        if (entry.isDirectory()) {
            found.push(...await ghulFilesUnder(full));
        } else if (entry.name.endsWith('.ghul')) {
            found.push(full);
        }
    }

    return found.sort();
}

// The compiler arguments for a set of source libraries, in order.
function libraryArguments(libraries) {
    const args = [];

    for (const { name, version, root, files } of libraries) {
        // The loader that runs a program ships with the runtime's core tree.
        if (name === 'ghul-runtime') {
            args.push('--wasm-loader', path.join(root, 'ghul-core', 'host', 'loader.mjs'));
        }

        args.push('--library-source', `${name}@${version}=${root}`, ...files);
    }

    return args;
}

// Whether a program uses ghul.raster. Its namespace has to be named to reach
// anything in it, so a program that does not name it cannot need it.
function usesRaster(source) {
    return /\bRaster\b/.test(source);
}

// Whether a program uses ghul.testing, by the same test: the runner and the
// discovery are reached only through its namespace.
function usesTesting(source) {
    return /\bTesting\b/.test(source);
}

// Whether a program uses ghul-net: one of its namespaces, which are all inside
// the runtime's own Net, so that name alone does not say.
function usesNet(source) {
    return /\bNet\b/.test(source) && /\b(Http|Ftp|Smtp)\b/.test(source);
}

// Whether a program uses ghul-gui, or its OpenGL library, which shares its
// namespace.
function usesGui(source) {
    return /\bGui\b/.test(source);
}

// Whether a program uses ghul-xml, by the name of its namespace.
function usesXml(source) {
    return /\bXml\b/.test(source);
}

// The optional libraries: the variables naming each one's sources, where its
// root is under that directory if not at the top, and the test for whether a
// program needs it. The compiler refuses a root that is inside another, so the
// two in ghul-gui are each rooted at their own sources.
const OPTIONAL = [
    { name: 'ghul-raster', directory: 'GHUL_RASTER_SOURCE_DIR', version: 'GHUL_RASTER_SOURCE_VERSION', uses: source => usesRaster(source) || usesGui(source) },
    { name: 'ghul-testing', directory: 'GHUL_TESTING_SOURCE_DIR', version: 'GHUL_TESTING_SOURCE_VERSION', uses: usesTesting },
    { name: 'ghul-net', directory: 'GHUL_NET_SOURCE_DIR', version: 'GHUL_NET_SOURCE_VERSION', uses: usesNet },
    { name: 'ghul-gui', directory: 'GHUL_GUI_SOURCE_DIR', within: 'src', version: 'GHUL_GUI_SOURCE_VERSION', uses: usesGui },
    { name: 'ghul-gui-gl', directory: 'GHUL_GUI_SOURCE_DIR', within: 'gl/src', version: 'GHUL_GUI_SOURCE_VERSION', uses: usesGui },
    { name: 'ghul-xml', directory: 'GHUL_XML_SOURCE_DIR', version: 'GHUL_XML_SOURCE_VERSION', uses: usesXml }
];

// The runtime's sources are both trees' `src/**/*.ghul`, as its root
// ghul-project.json lists them, the file-level IF pragmas deciding what a
// wasm build compiles. Answers null where the image carries no runtime
// sources, which leaves the wasm target off.
//
// Answers the runtime alone, as `libraries` and their compiler `args`;
// `everything`, the same with every optional library the image carries after
// it; and `forSource(source)`, the same with only the optional libraries the
// program names.
async function resolveWasmLibraries(environment = process.env) {
    const runtimeRoot = environment.GHUL_RUNTIME_SOURCE_DIR;

    if (!runtimeRoot) {
        return null;
    }

    const coreSources = path.join(runtimeRoot, 'ghul-core', 'src');
    const runtimeSources = path.join(runtimeRoot, 'ghul-runtime', 'src');

    for (const required of [coreSources, path.join(runtimeRoot, 'ghul-core', 'host', 'loader.mjs'), runtimeSources]) {
        if (!existsSync(required)) {
            throw new Error(`wasm library sources not found: ${required}`);
        }
    }

    const libraries = [
        {
            name: 'ghul-runtime',
            version: environment.GHUL_RUNTIME_SOURCE_VERSION,
            root: runtimeRoot,
            files: [...await ghulFilesUnder(coreSources), ...await ghulFilesUnder(runtimeSources)]
        }
    ];

    const optional = [];

    for (const { name, directory, within = '', version, uses } of OPTIONAL) {
        if (!environment[directory]) {
            continue;
        }

        const root = path.join(environment[directory], within);

        const sources = within ? root : path.join(root, 'src');

        if (!existsSync(sources)) {
            throw new Error(`wasm library sources not found: ${sources}`);
        }

        optional.push({ library: { name, version: environment[version], root, files: await ghulFilesUnder(sources) }, uses });
    }

    const choose = wanted => {
        const all = [...libraries, ...optional.filter(wanted).map(o => o.library)];

        return { libraries: all, args: libraryArguments(all) };
    };

    const runtimeOnly = { libraries, args: libraryArguments(libraries) };
    const everything = choose(() => true);

    // A program needing no optional library gets the runtime-only arguments,
    // so most compiles share one object.
    const forSource = source =>
        optional.some(o => o.uses(source)) ? choose(o => o.uses(source)) : runtimeOnly;

    return { ...runtimeOnly, everything, forSource };
}

module.exports = { ghulFilesUnder, libraryArguments, resolveWasmLibraries, usesGui, usesNet, usesRaster, usesTesting, usesXml };
