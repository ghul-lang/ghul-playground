#!/bin/bash
# Whether the nginx configuration the host is running is the one in this
# checkout. Run by the deploy workflow on the host, after it has pulled.
#
# The deploy updates the checkout but cannot install nginx files: that needs
# root, and the deploy user has none. So a change to deploy/nginx/ reaches
# production only when somebody runs apply-nginx.sh on the host. This exits
# non-zero, naming each file that differs and that command, until they have.
# It also requests Umami's dashboard through nginx, and fails on a redirect
# loop there. It only reads.
#
# NGINX_ROOT stands in for /etc/nginx, for testing.

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="${NGINX_ROOT:-/etc/nginx}"

. "$here/nginx-files.sh"

differs=0

for pair in "${nginx_files[@]}"; do
    live="$root/${pair#*:}"

    if ! cmp -s "$here/${pair%%:*}" "$live"; then
        echo "differs from the repository: $live"
        differs=1
    fi
done

# What a reader gets, through the running nginx on this host: Umami's
# dashboard address with and without the slash ends on a page, rather than
# the two redirecting to each other.
if [ -z "${NGINX_ROOT:-}" ]; then
    for path in /umami /umami/; do
        if ! code=$(curl -s -o /dev/null -w '%{http_code}' -L --max-redirs 5 \
                --resolve ghul.dev:443:127.0.0.1 "https://ghul.dev$path"); then
            echo "https://ghul.dev$path doesn't end on a page: a redirect loop, or no answer"
            differs=1
        elif [ "$code" != 200 ]; then
            echo "https://ghul.dev$path ends with HTTP $code"
            differs=1
        fi
    done
fi

if [ "$differs" -eq 0 ]; then
    echo "nginx configuration matches the repository"
    exit 0
fi

echo
echo "Apply on the host with:"
echo "    sudo $here/apply-nginx.sh"

exit 1
