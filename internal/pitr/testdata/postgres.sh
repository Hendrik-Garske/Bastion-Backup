#!/bin/bash
# Test data only. Runs as postgres in a new container without a network.
set -euo pipefail
export TZ=UTC PGHOST=/tmp PGUSER=postgres LC_ALL=C
umask 077
cd /tmp
mkdir archive
initdb -D source --auth=trust --encoding=UTF8 >/dev/null
cat >>source/postgresql.conf <<'EOF'
listen_addresses=''
unix_socket_directories='/tmp'
wal_level=replica
archive_mode=on
archive_command='cp "%p" "/tmp/archive/%f"'
EOF
pg_ctl -D source -l source.log -w start >/dev/null
sql() { psql -X -v ON_ERROR_STOP=1 -Atq -d "$1" -c "$2"; }
sql postgres 'CREATE DATABASE inventory'
sql inventory "CREATE TABLE events(id integer primary key);INSERT INTO events VALUES(11)"
pg_basebackup -D base -X none --checkpoint=fast --no-sync
base_time=$(sql inventory "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')")
sql inventory 'INSERT INTO events VALUES(22)'
target=$(sql inventory "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')")
sql inventory 'INSERT INTO events VALUES(33)'
wal=$(sql inventory "SELECT pg_walfile_name(pg_current_wal_insert_lsn())")
sql inventory 'SELECT pg_switch_wal()' >/dev/null
for i in {1..120}; do
    [[ -f source/pg_wal/archive_status/$wal.done ]] && break
    sleep 0.25
done
test -f source/pg_wal/archive_status/$wal.done
test "$(sql inventory 'SELECT count(*) FROM events')" = 3
pg_ctl -D source -m fast -w stop >/dev/null
mkdir /tmp/bundle
cd /tmp/bundle
tar -C ../base -czf base.tgz .
cp ../archive/00000001???????????????? .
printf '%s %s\n' "$target" "$base_time" > point
printf 'postgresql before=11 desired=11,22 later=33 at=%s\n' "$target"
