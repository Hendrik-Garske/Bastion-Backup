#!/bin/bash
# Arguments are validated by the Go runner. The bundle is mounted read-only.
set -euo pipefail
umask 077
export PGHOST=/tmp PGUSER=postgres TZ=UTC LC_ALL=C
cd /tmp
mkdir data
tar -xzf /bundle/base.tgz -C data --no-same-owner
[[ $(cat data/PG_VERSION) == 17 ]]
[[ ! -e data/standby.signal && ! -L data/pg_wal && -z $(ls -A data/pg_tblspc) ]]
pg_verifybackup --wal-directory=/bundle data >&2
# Do not reuse the original server's config, credentials or archive commands.
rm -f data/postgresql.auto.conf
printf 'local all all trust\n' > hba.conf
cat >recovery.conf <<EOF
data_directory='/tmp/data'
hba_file='/tmp/hba.conf'
ident_file='/tmp/ident.conf'
listen_addresses=''
unix_socket_directories='/tmp'
archive_mode=off
hot_standby=on
restore_command='install -m 600 /bundle/%f %p'
recovery_target_timeline='current'
recovery_target_action='pause'
recovery_target_time='$2'
recovery_target_inclusive=on
EOF
touch ident.conf data/recovery.signal
pg_ctl -D data -l recovery.log -o '-c config_file=/tmp/recovery.conf' -w start >&2
trap 'pg_ctl -D data -m immediate -w stop >/dev/null 2>&1 || true' EXIT
sql() { psql -X -qAt -v ON_ERROR_STOP=1 -d postgres -c "$1"; }
# pg_ctl can return when the cluster first accepts read-only queries,
# before replay has reached the requested transaction.
until [[ $(sql 'SELECT pg_get_wal_replay_pause_state()') == paused ]]; do
    pg_ctl -D data status >/dev/null || exit 1
    sleep 0.25
done
sql "SELECT 'replayed_lsn=' || pg_last_wal_replay_lsn() || ' last_commit=' || COALESCE(pg_last_xact_replay_timestamp()::text,'-')" >&2
pg_dump --format=custom --no-owner --no-acl --dbname="$1"
