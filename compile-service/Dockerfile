# The compile service, and the compiler it drives.
#
# The compiler is the component that parses hostile input, so it is the
# component this image exists to contain. It is managed code, so the realistic
# failure modes are hangs, stack overflow, unbounded memory and unbounded
# output rather than memory-safety exploits. The controls that matter are
# therefore resource limits and a small blast radius, not exploit hardening.
#
# Build context is the repository root, because the service shares the
# reference-set resolution in shared/ with the analyse service. The two must
# agree, or the editor would report errors the build does not.
#
# Run limits are applied at run time, not here: see compose.yaml.

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS base

# Node runs the service; the SDK supplies dotnet, the reference pack the
# compiler compiles against, and a place to install the compiler tool.
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs \
 && rm -rf /var/lib/apt/lists/*

ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1

RUN useradd --create-home --shell /usr/sbin/nologin playground

USER playground
WORKDIR /home/playground

# Mount points for the named volumes in compose.yaml. A new volume takes the
# ownership of the directory it is first mounted over, so these have to exist,
# owned by this user, before the volume does.
RUN mkdir -p /home/playground/results /home/playground/cells

ARG GHUL_COMPILER_VERSION=97.14.1
ARG GHUL_RUNTIME_VERSION=63.18.1
ARG GHUL_RASTER_VERSION=1.2.2
ARG GHUL_TESTING_VERSION=0.7.0
ARG GHUL_NET_VERSION=0.4.0
ARG GHUL_GUI_VERSION=1.1.0
ARG GHUL_XML_VERSION=0.1.0

RUN dotnet tool install --tool-path /home/playground/tools \
        ghul.compiler --version "${GHUL_COMPILER_VERSION}" \
 && dotnet new classlib -o /tmp/runtime-probe \
 && dotnet add /tmp/runtime-probe package ghul.runtime --version "${GHUL_RUNTIME_VERSION}" \
 && dotnet add /tmp/runtime-probe package ghul.raster --version "${GHUL_RASTER_VERSION}" \
 && dotnet add /tmp/runtime-probe package ghul.testing --version "${GHUL_TESTING_VERSION}" \
 && rm -rf /tmp/runtime-probe

# The disassembler the assembly view runs over a compiled program, pinned like
# the compiler: a new version can change the listing a reader is shown.
ARG ILSPYCMD_VERSION=11.3.0.10298

RUN dotnet tool install --tool-path /home/playground/tools \
        ilspycmd --version "${ILSPYCMD_VERSION}"

# The library sources a --target wasm compile builds against: ghul-runtime at
# the tag of the runtime package above, both its trees. The tag is not
# otherwise checked.
# ghul.raster's and ghul.testing's sources at the tags of the packages above,
# for a wasm program that draws or runs its tests. Fetched with retries, where
# ADD gives up on the first error.
RUN curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/ghul-runtime.tar.gz \
        https://github.com/ghul-lang/ghul-runtime/archive/refs/tags/v${GHUL_RUNTIME_VERSION}.tar.gz \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/ghul-raster.tar.gz \
        https://github.com/ghul-lang/ghul-raster/archive/refs/tags/v${GHUL_RASTER_VERSION}.tar.gz \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/ghul-testing.tar.gz \
        https://github.com/ghul-lang/ghul-testing/archive/refs/tags/v${GHUL_TESTING_VERSION}.tar.gz \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/ghul-net.tar.gz \
        https://github.com/ghul-lang/ghul-net/archive/refs/tags/v${GHUL_NET_VERSION}.tar.gz \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/ghul-gui.tar.gz \
        https://github.com/ghul-lang/ghul-gui/archive/refs/tags/v${GHUL_GUI_VERSION}.tar.gz \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/ghul-xml.tar.gz \
        https://github.com/ghul-lang/ghul-xml/archive/refs/tags/v${GHUL_XML_VERSION}.tar.gz

RUN mkdir -p /home/playground/libraries/ghul-runtime /home/playground/libraries/ghul-raster /home/playground/libraries/ghul-testing /home/playground/libraries/ghul-net /home/playground/libraries/ghul-gui /home/playground/libraries/ghul-xml \
 && tar -xzf /tmp/ghul-runtime.tar.gz --strip-components=1 -C /home/playground/libraries/ghul-runtime \
 && tar -xzf /tmp/ghul-raster.tar.gz --strip-components=1 -C /home/playground/libraries/ghul-raster \
 && tar -xzf /tmp/ghul-testing.tar.gz --strip-components=1 -C /home/playground/libraries/ghul-testing \
 && tar -xzf /tmp/ghul-net.tar.gz --strip-components=1 -C /home/playground/libraries/ghul-net \
 && tar -xzf /tmp/ghul-gui.tar.gz --strip-components=1 -C /home/playground/libraries/ghul-gui \
 && tar -xzf /tmp/ghul-xml.tar.gz --strip-components=1 -C /home/playground/libraries/ghul-xml \
 && rm /tmp/ghul-runtime.tar.gz /tmp/ghul-raster.tar.gz /tmp/ghul-testing.tar.gz /tmp/ghul-net.tar.gz /tmp/ghul-gui.tar.gz /tmp/ghul-xml.tar.gz \
 && test -f /home/playground/libraries/ghul-runtime/ghul-project.json \
 && test -f /home/playground/libraries/ghul-runtime/ghul-core/host/loader.mjs \
 && test -d /home/playground/libraries/ghul-raster/src \
 && test -d /home/playground/libraries/ghul-testing/src \
 && test -d /home/playground/libraries/ghul-net/src \
 && test -d /home/playground/libraries/ghul-gui/gl/src \
 && test -d /home/playground/libraries/ghul-xml/src

# The optimiser, assembler and linker an llvm build hands its module to,
# which writes the native views' optimised IR and assembly: a release pinned
# here by hand, with nothing else checking it, and verified against the sha256
# published beside it.
ARG GHUL_LLVM_VERSION=1.24.1
ARG GHUL_LLVM_TRIPLE=x86_64-unknown-linux-musl

RUN mkdir -p /tmp/ghul-llvm \
 && cd /tmp/ghul-llvm \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -O \
        https://github.com/ghul-lang/ghul-llvm/releases/download/v${GHUL_LLVM_VERSION}/ghul-llvm-${GHUL_LLVM_TRIPLE}.tar.gz \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -O \
        https://github.com/ghul-lang/ghul-llvm/releases/download/v${GHUL_LLVM_VERSION}/ghul-llvm-${GHUL_LLVM_TRIPLE}.tar.gz.sha256 \
 && sha256sum --check --quiet ghul-llvm-${GHUL_LLVM_TRIPLE}.tar.gz.sha256 \
 && mkdir -p /home/playground/tools/ghul-llvm \
 && tar -xzf ghul-llvm-${GHUL_LLVM_TRIPLE}.tar.gz -C /home/playground/tools/ghul-llvm \
 && rm -rf /tmp/ghul-llvm \
 && test -x /home/playground/tools/ghul-llvm/ghul-llvm-${GHUL_LLVM_TRIPLE}/bin/ghul-llvm

# The llvm-built compiler a wasm or llvm compile runs, from the ghul release
# of the .NET compiler above, so the two are the same version. It starts in
# milliseconds, where the .NET compiler pays for start-up and JIT on every
# compile. It has no .NET target, so .NET compiles still run the tool above.
# Verified against the sha256 published beside it.
ARG GHUL_COMPILER_TRIPLE=x86_64-unknown-linux-musl

RUN mkdir -p /tmp/ghul-compiler \
 && cd /tmp/ghul-compiler \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -O \
        https://github.com/ghul-lang/ghul/releases/download/v${GHUL_COMPILER_VERSION}/ghul-compiler-llvm-${GHUL_COMPILER_TRIPLE}.tar.gz \
 && curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -O \
        https://github.com/ghul-lang/ghul/releases/download/v${GHUL_COMPILER_VERSION}/ghul-compiler-llvm-${GHUL_COMPILER_TRIPLE}.tar.gz.sha256 \
 && sha256sum --check --quiet ghul-compiler-llvm-${GHUL_COMPILER_TRIPLE}.tar.gz.sha256 \
 && mkdir -p /home/playground/tools/ghul-compiler-native \
 && tar -xzf ghul-compiler-llvm-${GHUL_COMPILER_TRIPLE}.tar.gz -C /home/playground/tools/ghul-compiler-native \
 && rm -rf /tmp/ghul-compiler \
 && test -x /home/playground/tools/ghul-compiler-native/ghul-compiler/ghul-compiler

# Resolved once here rather than discovered per request, so a missing piece
# fails the build rather than the first user request.
ENV ILSPYCMD=/home/playground/tools/ilspycmd \
    GHUL_LLVM=/home/playground/tools/ghul-llvm/ghul-llvm-${GHUL_LLVM_TRIPLE}/bin/ghul-llvm \
    GHUL_LLVM_VERSION=${GHUL_LLVM_VERSION} \
    GHUL_NATIVE_COMPILER=/home/playground/tools/ghul-compiler-native/ghul-compiler/ghul-compiler

ENV GHUL_COMPILER_DLL=/home/playground/tools/.store/ghul.compiler/${GHUL_COMPILER_VERSION}/ghul.compiler/${GHUL_COMPILER_VERSION}/tools/net10.0/any/ghul.dll \
    GHUL_RUNTIME_DLL=/home/playground/.nuget/packages/ghul.runtime/${GHUL_RUNTIME_VERSION}/lib/net10.0/ghul-runtime.dll \
    GHUL_RASTER_DLL=/home/playground/.nuget/packages/ghul.raster/${GHUL_RASTER_VERSION}/lib/net10.0/ghul-raster.dll \
    GHUL_TESTING_DLL=/home/playground/.nuget/packages/ghul.testing/${GHUL_TESTING_VERSION}/lib/net10.0/ghul-testing.dll \
    GHUL_RUNTIME_SOURCE_DIR=/home/playground/libraries/ghul-runtime \
    GHUL_RUNTIME_SOURCE_VERSION=${GHUL_RUNTIME_VERSION} \
    GHUL_RASTER_SOURCE_DIR=/home/playground/libraries/ghul-raster \
    GHUL_RASTER_SOURCE_VERSION=${GHUL_RASTER_VERSION} \
    GHUL_TESTING_SOURCE_DIR=/home/playground/libraries/ghul-testing \
    GHUL_TESTING_SOURCE_VERSION=${GHUL_TESTING_VERSION} \
    GHUL_NET_SOURCE_DIR=/home/playground/libraries/ghul-net \
    GHUL_NET_SOURCE_VERSION=${GHUL_NET_VERSION} \
    GHUL_GUI_SOURCE_DIR=/home/playground/libraries/ghul-gui \
    GHUL_GUI_SOURCE_VERSION=${GHUL_GUI_VERSION} \
    GHUL_XML_SOURCE_DIR=/home/playground/libraries/ghul-xml \
    GHUL_XML_SOURCE_VERSION=${GHUL_XML_VERSION}

COPY --chown=playground:playground shared /home/playground/service/shared
COPY --chown=playground:playground compile-service/*.js /home/playground/service/compile-service/

# The compiler writes its output next to the source, so the service needs a
# writable scratch directory. compose.yaml mounts a tmpfs there, which is why
# the root filesystem can stay read-only.
ENV TMPDIR=/tmp \
    HOST=0.0.0.0 \
    PORT=5090

EXPOSE 5090

# Hits the service's own health endpoint, which compiles a fixed program and
# caches the result. It must not need a token: the check has none to present,
# and gating it behind one reports a working service as permanently unhealthy.
HEALTHCHECK --interval=30s --timeout=20s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5090/health') \
      .then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

WORKDIR /home/playground/service
ENTRYPOINT ["node", "compile-service/server.js"]
