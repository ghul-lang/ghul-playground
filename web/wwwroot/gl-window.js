// Runs a ghul-gui-gl program's window in a web page.
//
// The program runs in a worker, because it waits without giving the page a
// turn. Its window is a canvas on the page, and the page makes the drawing
// calls. `gl_worker` is the worker's half, and gives the functions that the
// program declares extern. `gl_page` is the page's half.
//
// The page has to be cross-origin isolated, since the two halves share memory.

// The worker's half: the functions to pass to the wasm loader as
// `options.externs`.
//
// - post: sends a message to the page, which passes it to `gl_page`'s `receive`
//
// It names nothing outside itself but the worker's globals, so a page can
// start its worker from this function's source.
export function gl_worker(post) {
    // The slots of the memory shared with the page, which `gl_page` has to
    // agree with.
    const SHOWN = 0;
    const CLOSE = 1;
    const ANSWERED = 2;
    const LENGTH = 3;
    const SLOTS = 4;
    const ANSWER_CHARS = 32 * 1024;

    let control = null;
    let text = null;

    // The calls made since the page was last sent any.
    let calls = [];

    // How many pictures the page has been sent.
    let sent = 0;

    // The numbers for the next call that takes an array of them, which can't
    // cross from the program.
    let staged = [];

    let problem = "";

    const call = (name, ...values) => {
        calls.push([name, ...values]);
    };

    // Makes a call that has an answer, after the calls that came before it.
    const ask = (name, ...values) => {
        Atomics.store(control, ANSWERED, 0);
        post({ type: "gl-ask", calls, name, values });
        calls = [];
        Atomics.wait(control, ANSWERED, 0);

        let answer = "";
        const length = control[LENGTH];

        for (let at = 0; at < length; at += 8192) {
            answer += String.fromCharCode.apply(null, text.subarray(at, Math.min(at + 8192, length)));
        }

        return JSON.parse(answer);
    };

    const numbers = (count) => {
        const taken = Float32Array.from(staged.slice(0, count));

        staged = [];

        return taken;
    };

    return {
        // A program has one window at a time here.
        gui_gl_open(title, width, height) {
            if (control) {
                return 0;
            }

            const shared = new SharedArrayBuffer(SLOTS * 4 + ANSWER_CHARS * 2);

            control = new Int32Array(shared, 0, SLOTS);
            text = new Uint16Array(shared, SLOTS * 4);
            calls = [];
            sent = 0;

            post({ type: "gl-open", shared, title, width, height });
            Atomics.wait(control, ANSWERED, 0);

            if (control[LENGTH] === 0) {
                control = null;
            }

            return control ? 1 : 0;
        },

        // Waits while the page still has the picture before the last one to
        // show, so that a program can't draw faster than the page does. A page
        // that isn't visible doesn't show any, so the program waits there.
        gui_gl_show() {
            if (!control) {
                return;
            }

            for (;;) {
                const shown = Atomics.load(control, SHOWN);

                if (sent - shown < 2) {
                    break;
                }

                Atomics.wait(control, SHOWN, shown);
            }

            post({ type: "gl-show", calls });
            calls = [];
            sent += 1;
        },

        // Answers 1 if the user has asked for the window to close. A negative
        // wait is one without end.
        gui_gl_wait_for_close(wait_ms) {
            if (!control) {
                return 0;
            }

            Atomics.wait(control, CLOSE, 0, wait_ms < 0 ? Infinity : wait_ms);

            return Atomics.exchange(control, CLOSE, 0);
        },

        gui_gl_close() {
            if (control) {
                post({ type: "gl-close" });
                control = null;
                calls = [];
            }
        },

        gui_gl_version: () => ask("version"),
        gui_gl_shading_language_version: () => ask("shading_language_version"),

        gui_gl_create_program(vertex, fragment) {
            const answer = ask("create_program", vertex, fragment);

            problem = answer.problem ?? "";

            return answer.program ?? 0;
        },

        gui_gl_problem: () => problem,

        gui_gl_stage(a, b, c, d, e, f, g, h) {
            staged.push(a, b, c, d, e, f, g, h);
        },

        gui_gl_create_buffer: (count) => ask("create_buffer", numbers(count)),
        gui_gl_attribute_location: (program, name) => ask("attribute_location", program, name),
        gui_gl_uniform_location: (program, name) => ask("uniform_location", program, name),

        gui_gl_use_program: (program) => call("use_program", program),
        gui_gl_vertex_attribute: (...values) => call("vertex_attribute", ...values),
        gui_gl_uniform: (location, count, x, y, z, w) => call("uniform", location, [x, y, z, w].slice(0, count)),
        gui_gl_uniform_matrix: (location) => call("uniform_matrix", location, numbers(16)),
        gui_gl_enable: (feature) => call("enable", feature),
        gui_gl_disable: (feature) => call("disable", feature),
        gui_gl_clear_color: (red, green, blue) => call("clear_color", red, green, blue),
        gui_gl_clear: () => call("clear"),
        gui_gl_draw: (mode, first, count) => call("draw", mode, first, count)
    };
}

// The drawing calls, made on a WebGL context. Programs, buffers and uniforms
// are numbers to the program, each the place of WebGL's own object in a list.
function gl_calls(gl) {
    const programs = [null];
    const buffers = [null];
    const uniforms = [null];

    const compile = (kind, name, source) => {
        const shader = gl.createShader(kind);

        gl.shaderSource(shader, source);
        gl.compileShader(shader);

        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            throw new Error(`the ${name} shader doesn't compile: ${gl.getShaderInfoLog(shader) ?? ""}`);
        }

        return shader;
    };

    return {
        version: () => gl.getParameter(gl.VERSION) ?? "",
        shading_language_version: () => gl.getParameter(gl.SHADING_LANGUAGE_VERSION) ?? "",

        create_program(vertex, fragment) {
            try {
                const shaders = [
                    compile(gl.VERTEX_SHADER, "vertex", vertex),
                    compile(gl.FRAGMENT_SHADER, "fragment", fragment)
                ];

                const program = gl.createProgram();

                for (const shader of shaders) {
                    gl.attachShader(program, shader);
                    gl.deleteShader(shader);
                }

                gl.linkProgram(program);

                if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
                    throw new Error(`the shaders don't link: ${gl.getProgramInfoLog(program) ?? ""}`);
                }

                return { program: programs.push(program) - 1 };
            } catch (problem) {
                // Nothing compiles once the context is lost, which isn't the
                // shaders' fault, and the program has been asked to close.
                return gl.isContextLost()
                    ? { program: programs.push(null) - 1 }
                    : { problem: problem.message };
            }
        },

        create_buffer(values) {
            const buffer = gl.createBuffer();

            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);

            return buffers.push(buffer) - 1;
        },

        attribute_location: (program, name) => programs[program] ? gl.getAttribLocation(programs[program], name) : -1,

        uniform_location(program, name) {
            const uniform = programs[program] ? gl.getUniformLocation(programs[program], name) : null;

            return uniform ? uniforms.push(uniform) - 1 : -1;
        },

        use_program: (program) => gl.useProgram(programs[program] ?? null),

        vertex_attribute(location, buffer, size, stride, offset) {
            gl.bindBuffer(gl.ARRAY_BUFFER, buffers[buffer] ?? null);
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride * 4, offset * 4);
        },

        uniform: (location, values) => gl[`uniform${values.length}fv`](uniforms[location] ?? null, values),
        uniform_matrix: (location, values) => gl.uniformMatrix4fv(uniforms[location] ?? null, false, values),
        enable: (feature) => gl.enable(feature),
        disable: (feature) => gl.disable(feature),
        clear_color: (red, green, blue) => gl.clearColor(red, green, blue, 1),
        clear: () => gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT),
        draw: (mode, first, count) => gl.drawArrays(mode, first, count)
    };
}

// The page's half, for one run of a program.
//
// - options.open: called with the title, the width and the height when the
//   program opens its window. Answers the canvas to draw on, one that hasn't
//   been drawn on before, or null to refuse
// - options.closed: called when the program closes its window
//
// Answers `receive(message)`, which takes a message that `gl_worker` posted
// and answers whether it was one; `ask_to_close()`, which gives the program a
// `CLOSE` event; and `stop()`, for when the program has ended or been
// stopped. The canvas keeps the last picture until the page removes it.
export function gl_page({ open, closed = () => { } }) {
    const SHOWN = 0;
    const CLOSE = 1;
    const ANSWERED = 2;
    const LENGTH = 3;
    const SLOTS = 4;

    let control = null;
    let text = null;
    let gl = null;

    // The calls for a picture the page hasn't shown yet.
    let picture = null;

    let frame = 0;

    const make = (calls) => {
        for (const [name, ...values] of calls) {
            gl[name](...values);
        }
    };

    const show = () => {
        if (picture) {
            const calls = picture;

            picture = null;
            make(calls);

            Atomics.add(control, SHOWN, 1);
            Atomics.notify(control, SHOWN);
        }
    };

    const each_frame = () => {
        show();
        frame = requestAnimationFrame(each_frame);
    };

    const ask_to_close = () => {
        if (control) {
            Atomics.store(control, CLOSE, 1);
            Atomics.notify(control, CLOSE);
        }
    };

    const stop = () => {
        cancelAnimationFrame(frame);

        // What was drawn last, where the page hasn't come to it yet.
        if (picture) {
            make(picture);
        }

        picture = null;
        control = null;
        text = null;
        gl = null;
    };

    const answer = (slots, length) => {
        slots[LENGTH] = length;
        Atomics.store(slots, ANSWERED, 1);
        Atomics.notify(slots, ANSWERED);
    };

    const receive = (message) => {
        switch (message?.type) {
            case "gl-open": {
                const slots = new Int32Array(message.shared, 0, SLOTS);
                const canvas = open(message.title, message.width, message.height);

                if (canvas) {
                    canvas.width = message.width;
                    canvas.height = message.height;
                }

                // Keeping the buffer lets a picture that the program asks a
                // question in the middle of be drawn in two parts.
                const context = canvas?.getContext("webgl", { alpha: false, antialias: true, preserveDrawingBuffer: true });

                if (context) {
                    control = slots;
                    text = new Uint16Array(message.shared, SLOTS * 4);
                    gl = gl_calls(context);

                    // A browser can take a context back, after which nothing
                    // more is drawn. The page can also give up the context of
                    // a window that has closed, which mustn't close the next.
                    canvas.addEventListener("webglcontextlost", () => {
                        if (control === slots) {
                            ask_to_close();
                        }
                    });
                    frame = requestAnimationFrame(each_frame);
                }

                answer(slots, context ? 1 : 0);

                return true;
            }

            case "gl-ask": {
                if (!gl) {
                    return true;
                }

                show();
                make(message.calls);

                const reply = gl[message.name](...message.values);
                let json = JSON.stringify(reply);

                // Only a shader's problem can be this long.
                if (json.length > text.length) {
                    json = JSON.stringify({ problem: reply.problem.slice(0, Math.floor(text.length / 8)) });
                }

                for (let at = 0; at < json.length; at++) {
                    text[at] = json.charCodeAt(at);
                }

                answer(control, json.length);

                return true;
            }

            case "gl-show":
                if (gl) {
                    show();
                    picture = message.calls;
                }

                return true;

            case "gl-close":
                stop();
                closed();

                return true;

            default:
                return false;
        }
    };

    return { receive, ask_to_close, stop };
}
