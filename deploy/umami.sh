#!/usr/bin/env bash
#
# The Umami trial on the host: turn it on, set it up, check it, take it away.
# Every step is safe to run again. Nothing secret is printed: the values it
# generates go into .env, and only their names come back.
#
#   sudo deploy/umami.sh env         add the secrets and the umami profile to .env
#   sudo deploy/umami.sh bootstrap   set the admin password and create the site
#   sudo deploy/umami.sh check       list any database column that could hold an address
#   sudo deploy/umami.sh remove      stop it, delete its data, take it out of .env
#
# The order for turning it on is env, then `docker compose up -d --build umami`,
# then bootstrap, then apply-nginx.sh. See "the Umami trial" in deploy/README.md.

set -euo pipefail

COMPOSE_DIR="${COMPOSE_DIR:-/opt/ghul-playground}"
ENV_FILE="$COMPOSE_DIR/.env"

# The site the pages report to. Fixed rather than generated, because the event
# helpers in this repository and in ghul-dev name it, and created with this id
# by bootstrap.
WEBSITE_ID="1fa964e5-1534-422e-82a7-0e2bbc33939c"

# Where the service listens on the host (compose.yaml) and the base path it is
# built with.
BASE="http://127.0.0.1:5093/umami"

KEYS=(UMAMI_DB_PASSWORD UMAMI_APP_SECRET UMAMI_ADMIN_PASSWORD)

# Compose prefixes volume names with the project, the directory's name.
VOLUME="${VOLUME:-$(basename "$COMPOSE_DIR")_umami-db-data}"

die() { echo "umami.sh: $*" >&2; exit 1; }

[ -f "$COMPOSE_DIR/compose.yaml" ] || die "no compose.yaml under $COMPOSE_DIR - set COMPOSE_DIR"

cd "$COMPOSE_DIR"

# The value of one key in .env, read without sourcing the file, which holds
# values that are not shell.
env_value() {
    grep -m1 "^$1=" "$ENV_FILE" 2>/dev/null | cut -d= -f2-
}

# Rewrite .env through a file beside it, keeping its owner and mode 600, so a
# reader never sees it half-written or readable by anyone else.
rewrite_env() {
    local tmp
    tmp=$(mktemp "$ENV_FILE.XXXXXX")
    chmod 600 "$tmp"
    cat > "$tmp"
    chown --reference="$ENV_FILE" "$tmp"
    mv "$tmp" "$ENV_FILE"
}

profiles_with_umami() {
    local current
    current=$(env_value COMPOSE_PROFILES)

    case ",$current," in
        *,umami,*) echo "$current" ;;
        ,,) echo "umami" ;;
        *) echo "$current,umami" ;;
    esac
}

cmd_env() {
    [ -f "$ENV_FILE" ] || die "$ENV_FILE does not exist; write it first (see deploy/README.md)"

    local added=()
    local content
    content=$(cat "$ENV_FILE")

    for key in "${KEYS[@]}"; do
        if ! grep -q "^$key=" <<< "$content"; then
            content+=$'\n'"$key=$(openssl rand -hex 32)"
            added+=("$key")
        fi
    done

    local profiles
    profiles=$(profiles_with_umami)

    if grep -q '^COMPOSE_PROFILES=' <<< "$content"; then
        content=$(sed "s/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=$profiles/" <<< "$content")
    else
        content+=$'\n'"COMPOSE_PROFILES=$profiles"
    fi

    printf '%s\n' "$content" | rewrite_env

    if [ ${#added[@]} -gt 0 ]; then
        echo "added to .env: ${added[*]}"
    else
        echo "the secrets were already in .env"
    fi
    echo "COMPOSE_PROFILES=$profiles"
}

# One API call, with the bearer token from a file rather than the command line,
# and the JSON body on standard input. Answers the body; fails on an HTTP error.
api() {
    local method="$1" path="$2" header="$3"
    curl -fsS -X "$method" -H 'Content-Type: application/json' \
        ${header:+-H "@$header"} --data @- "$BASE$path"
}

# The session token for the admin account, or nothing if the password is wrong.
login() {
    jq -n --arg p "$1" '{username: "admin", password: $p}' \
        | api POST /api/auth/login "" 2>/dev/null \
        | jq -r '.token // empty' || true
}

cmd_bootstrap() {
    local password
    password=$(env_value UMAMI_ADMIN_PASSWORD)
    [ -n "$password" ] || die "no UMAMI_ADMIN_PASSWORD in .env; run 'umami.sh env' first"

    echo "waiting for the service..."
    for _ in $(seq 60); do
        curl -fsS -o /dev/null "$BASE/api/heartbeat" 2>/dev/null && break
        sleep 2
    done
    curl -fsS -o /dev/null "$BASE/api/heartbeat" || die "the service is not answering at $BASE"

    local header
    header=$(mktemp)
    chmod 600 "$header"
    trap 'rm -f "$header"' RETURN

    local token
    token=$(login "$password")

    if [ -z "$token" ]; then
        # A new database has the admin account upstream creates, with
        # upstream's published password. It is changed before anything
        # outside this host can reach the service: nginx does not proxy it
        # until apply-nginx.sh runs, after this.
        token=$(login umami)
        [ -n "$token" ] || die "cannot log in as admin with either password"

        printf 'Authorization: Bearer %s\n' "$token" > "$header"

        jq -n --arg p "$password" '{currentPassword: "umami", newPassword: $p}' \
            | api POST /api/me/password "$header" > /dev/null

        echo "admin password set from UMAMI_ADMIN_PASSWORD"

        # Changing the password ends every session, this one included.
        token=$(login "$password")
        [ -n "$token" ] || die "cannot log in with the new password"
        printf 'Authorization: Bearer %s\n' "$token" > "$header"
    else
        printf 'Authorization: Bearer %s\n' "$token" > "$header"
        echo "admin password already set"
    fi

    # A site that doesn't exist answers 200 with a body of null.
    if [ "$(curl -fsS -H "@$header" "$BASE/api/websites/$WEBSITE_ID" | jq -r '.id // empty')" = "$WEBSITE_ID" ]; then
        echo "site $WEBSITE_ID already exists"
    else
        jq -n --arg id "$WEBSITE_ID" '{id: $id, name: "ghul.dev", domain: "ghul.dev"}' \
            | api POST /api/websites "$header" > /dev/null
        echo "created site $WEBSITE_ID"
    fi
}

cmd_check() {
    # Any column whose name suggests an address. Umami's schema has none; this
    # is the check that an upgrade has not added one.
    local columns
    columns=$(docker compose exec -T umami-db psql -U umami -d umami -At -c "
        select table_name || '.' || column_name
        from information_schema.columns
        where table_schema = 'public'
          and (column_name ~* '(^|_)ip($|_)' or column_name ~* 'addr')
        order by 1")

    if [ -n "$columns" ]; then
        echo "columns that may hold an address:"
        echo "$columns"
        exit 1
    fi

    echo "no column in Umami's database is named for an address"

    docker compose exec -T umami-db psql -U umami -d umami -At -c "
        select 'session columns: ' || string_agg(column_name, ', ' order by ordinal_position)
        from information_schema.columns
        where table_schema = 'public' and table_name = 'session'"

    # And the data itself: anything in it shaped like an IPv4 address, or like
    # a full IPv6 one, wherever it is stored.
    local found
    found=$(docker compose exec -T umami-db pg_dump -U umami --data-only umami \
        | grep -cE '(^|[^0-9.])([0-9]{1,3}\.){3}[0-9]{1,3}([^0-9.]|$)|([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}' || true)

    if [ "$found" != 0 ]; then
        echo "$found line(s) of the stored data contain something shaped like an address;"
        echo "read them with: docker compose exec -T umami-db pg_dump -U umami --data-only umami"
        exit 1
    fi

    echo "nothing in the stored data is shaped like an address"
}

cmd_remove() {
    local yes=0
    [ "${1:-}" = "--yes" ] && yes=1

    if [ "$yes" != 1 ]; then
        echo "This stops Umami, deletes its database ($VOLUME) and removes its"
        echo "settings from .env. Its history cannot be recovered afterwards."
        read -r -p "Type 'remove' to go on: " answer
        [ "$answer" = remove ] || die "not removed"
    fi

    docker compose --profile umami stop umami umami-db 2>/dev/null || true
    docker compose --profile umami rm -f umami umami-db 2>/dev/null || true

    if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
        docker volume rm "$VOLUME" > /dev/null
        echo "deleted $VOLUME"
    fi

    if [ -f "$ENV_FILE" ]; then
        local profiles
        profiles=$(env_value COMPOSE_PROFILES | tr ',' '\n' | grep -vx umami | paste -sd, -)

        {
            grep -v -E "^($(IFS='|'; echo "${KEYS[*]}"))=" "$ENV_FILE" | grep -v '^COMPOSE_PROFILES=' || true
            if [ -n "$profiles" ]; then echo "COMPOSE_PROFILES=$profiles"; fi
        } | rewrite_env

        echo "removed the Umami settings from .env"
    fi

    echo "Umami is off. The /umami/ locations in nginx answer 502 until a change"
    echo "to this repository removes them."
}

case "${1:-}" in
    env) cmd_env ;;
    bootstrap) cmd_bootstrap ;;
    check) cmd_check ;;
    remove) shift; cmd_remove "$@" ;;
    *) sed -n '3,13p' "$0" >&2; exit 2 ;;
esac
