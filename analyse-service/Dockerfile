# The analyse service, the ghūl language server, and the compiler it drives.
#
# Build context is the repository root, because the service shares the
# reference-set resolution in shared/ with the compile service. The two must
# agree, or the editor would report errors the build does not.
#
# Run limits are applied at run time, not here: see compose.yaml.

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS base

RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs npm curl \
 && rm -rf /var/lib/apt/lists/*

ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1

ARG GHUL_LANGUAGE_SERVER_VERSION=2.0.9

# Not published to npm; it ships as an asset on the extension's releases.
# Downloaded with retries, then installed from the file, since npm fetching
# the asset itself gives up on the first error.
RUN curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/ghul-language-server.tgz \
        "https://github.com/ghul-lang/ghul-vsce/releases/download/v${GHUL_LANGUAGE_SERVER_VERSION}/ghul-language-server-${GHUL_LANGUAGE_SERVER_VERSION}.tgz" \
 && npm install -g --no-audit --no-fund /tmp/ghul-language-server.tgz \
 && rm /tmp/ghul-language-server.tgz

RUN useradd --create-home --shell /usr/sbin/nologin playground

USER playground
WORKDIR /home/playground

# Mount point for the compile service's cell cache, which this service reads.
# A new volume takes the ownership of the directory it is first mounted over,
# and either service may be the first to mount it.
RUN mkdir -p /home/playground/cells

ARG GHUL_COMPILER_VERSION=97.10.1
ARG GHUL_RUNTIME_VERSION=63.17.1
ARG GHUL_RASTER_VERSION=1.2.1
ARG GHUL_TESTING_VERSION=0.7.0
ARG GHUL_NET_VERSION=0.4.0
ARG GHUL_GUI_VERSION=1.1.0
ARG GHUL_XML_VERSION=0.1.0

# Installing as a tool seeds the package cache, which is where the service
# finds the compiler dll; it does not need to be on PATH, because each
# analyser names the compiler to the language server when it starts it.
RUN dotnet tool install --tool-path /home/playground/tools \
        ghul.compiler --version "${GHUL_COMPILER_VERSION}" \
 && dotnet new classlib -o /tmp/runtime-probe \
 && dotnet add /tmp/runtime-probe package ghul.runtime --version "${GHUL_RUNTIME_VERSION}" \
 && dotnet add /tmp/runtime-probe package ghul.raster --version "${GHUL_RASTER_VERSION}" \
 && dotnet add /tmp/runtime-probe package ghul.testing --version "${GHUL_TESTING_VERSION}" \
 && rm -rf /tmp/runtime-probe

# The library sources an analyser for the wasm target reads in place of the
# reference assemblies: ghul-runtime at the tag of the runtime package above,
# the same the compile service builds wasm against.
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
COPY --chown=playground:playground analyse-service/*.js /home/playground/service/analyse-service/
COPY --chown=playground:playground package.json /home/playground/service/package.json

# `ws` is the only runtime dependency; monaco is a front-end asset and has no
# business in this image.
RUN cd /home/playground/service && npm install --omit=dev --no-audit --no-fund ws --ignore-scripts

ENV TMPDIR=/tmp \
    HOST=0.0.0.0 \
    PORT=5091

EXPOSE 5091

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:5091/health || exit 1

WORKDIR /home/playground/service
ENTRYPOINT ["node", "analyse-service/server.js"]
