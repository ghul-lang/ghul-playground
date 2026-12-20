// The page's side of running a program compiled for the wasm target: a worker
// per run (see wasm-worker.js), what it prints gathered for the page, standard
// input handed to it a line at a time, and stopping it by terminating the
// worker, which works whatever the program is doing.

import { gl_page, gl_worker } from './gl-window.js';
import { HTTP_ORIGINS } from './http-origins.js';
import { inputBuffer, supplyInput } from './wasm-input.js';
import { unhandledException } from './wasm-support.js';
import { wasmWorker } from './wasm-worker.js';

// The worker's script, made once from the functions' own source. See
// wasm-worker.js for why it is a blob rather than the file.
let workerUrl = null;

function workerScript() {
    workerUrl ??= URL.createObjectURL(new Blob([`(${wasmWorker.toString()})(${gl_worker.toString()});\n`], { type: 'text/javascript' }));

    return workerUrl;
}

// As much output as the .NET runner keeps, so a program that prints without
// end is cut off at the same point on either target.
export const OUTPUT_CHARS = 512 * 1024;

const base64Bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

// A file is kept under the path the program named, less any leading `./`,
// so a marker naming `./fern.png` finds the file written as `fern.png`.
const filePath = path => path.replace(/^(\.\/)+/, '');

// Why a program could not be started, in words that are safe to count: what
// was being started, which the worker names, and the error's name where it is
// one a browser gives. The error's message is shown to the reader and never
// counted, since a browser can quote the program in it, as one refusing a
// module names the function it stopped at.
const STEPS = ['loader', 'module'];
const ERROR_NAMES = ['CompileError', 'LinkError', 'RuntimeError', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'DOMException', 'Error'];

export const startFailure = (step, name) =>
    `${STEPS.includes(step) ? step : 'worker'}/${ERROR_NAMES.includes(name) ? name : 'other'}`;

// Starts the program. `files` are the files it starts with, each a name and
// its bytes, which it opens by that name. `onOutput` is called with everything
// printed so far each time more arrives, and `onInput` with true when the
// program waits for a line and false once it has one.
//
// Answers the run: `done` settles with { text, error, truncated, code } when
// the program ends or is stopped, and with `notStarted` as well when the
// program never ran at all, saying why as `startFailure` does. `send(line)`
// and `end()` answer a program waiting for input, `stop()` ends it, and
// `readFile(path)` answers the bytes the program last wrote to a file, or null
// when it wrote none there.
//
// `terminalInput` says whether standard input is a terminal to the program:
// true where the page has a box to type into, false for a page that supplies
// input another way. Standard output and error always are, since the output
// pane is a display, as a terminal would be.
//
// `openWindow(title, width, height, askToClose)` is called when the program
// opens an OpenGL window, and answers the canvas to draw it on.
// `askToClose()` asks the program to close it. Without `openWindow` the
// program is told there is no display. `onWindowClosed` is called when the
// program closes its window or ends.
export function runWasm({ module, loader, args = [], files: inputFiles = [], terminalInput = true, onOutput = () => { }, onInput = () => { }, openWindow = null, onWindowClosed = () => { } }) {
    const worker = new Worker(workerScript());
    const input = inputBuffer();

    const files = new Map();

    let text = '';
    let truncated = false;
    let error = null;

    // Whether the worker has sent anything, which it can't until it is running.
    let heard = false;

    let waiting = false;
    let settle;

    const done = new Promise(resolve => { settle = resolve; });

    const glWindow = gl_page({
        open: (title, width, height) =>
            openWindow?.(title, width, height, () => glWindow.ask_to_close()) ?? null,
        closed: () => onWindowClosed()
    });

    const finish = result => {
        worker.terminate();
        glWindow.stop();
        onWindowClosed();

        if (waiting) {
            waiting = false;
            onInput(false);
        }

        settle({ text, error, truncated, ...result });
    };

    const append = piece => {
        if (truncated) return;

        if (text.length + piece.length > OUTPUT_CHARS) {
            text += piece.slice(0, OUTPUT_CHARS - text.length);
            truncated = true;
        } else {
            text += piece;
        }

        onOutput(text);
    };

    // The worker or the program could not be started, which is the browser's
    // failure or the page's rather than the program's.
    const notStarted = (message, reason) => {
        error = `[the program could not be started: ${message}]`;
        append(`${error}\n`);
        finish({ code: null, notStarted: reason });
    };

    worker.onmessage = ({ data }) => {
        heard = true;

        if (glWindow.receive(data)) return;

        switch (data.type) {
            case 'output': {
                const unhandled = data.stream === 'stderr' ? unhandledException(data.text) : null;

                if (unhandled) {
                    error = unhandled;
                    append(`${unhandled}\n`);
                } else {
                    append(data.text);
                }

                break;
            }

            case 'file':
                files.set(filePath(data.path), data.bytes);
                break;

            case 'input':
                waiting = true;
                onInput(true);
                break;

            case 'exit':
                finish({ code: data.code });
                break;

            case 'failed':
                // The loader reports what a program throws as output, so the
                // only failures it leaves are in starting one.
                notStarted(data.message, startFailure(data.step, data.name));
                break;
        }
    };

    worker.onerror = event => {
        if (!heard) {
            notStarted(event.message || 'its worker did not load', startFailure('worker', event.error?.name));
            return;
        }

        error = `[unhandled: ${event.message || 'its worker failed'}]`;
        append(`${error}\n`);
        finish({ code: null });
    };

    worker.postMessage({
        module: base64Bytes(module),
        loader,
        args,
        files: Object.fromEntries(inputFiles.map(({ name, bytes }) => [name, bytes])),
        httpOrigins: HTTP_ORIGINS,
        input,
        terminal: { stdin: terminalInput, stdout: true, stderr: true }
    });

    const answer = line => {
        if (!waiting) return;

        waiting = false;
        onInput(false);
        supplyInput(input, line);
    };

    return {
        done,
        // What was typed is echoed into the transcript, where a terminal
        // would have shown it, as the .NET runner does.
        send: line => {
            if (!waiting) return;

            append(`${line}\n`);
            answer(`${line}\n`);
        },
        end: () => answer(null),
        stop: () => finish({ code: null, stopped: true }),
        readFile: path => files.get(filePath(path)) ?? null,
        get waiting() { return waiting; }
    };
}
