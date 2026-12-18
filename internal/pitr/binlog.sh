#!/bin/bash
# Replay the complete instance in a private server and export one schema.
set -euo pipefail
export TZ=UTC LC_ALL=C
umask 077
cd /tmp
mkdir data
if [[ $1 == mysql ]]; then
    server=mysqld client=mysql admin=mysqladmin dump=mysqldump log=mysqlbinlog
    mysqld --no-defaults --initialize-insecure --datadir=/tmp/data --secure-file-priv=NULL >init.log 2>&1
    extra=(--mysqlx=OFF --secure-file-priv=NULL)
    dumpOptions=(--set-gtid-purged=OFF)
else
    server=mariadbd client=mariadb admin=mariadb-admin dump=mariadb-dump log=mariadb-binlog
    mariadb-install-db --no-defaults --auth-root-authentication-method=normal --datadir=/tmp/data >init.log 2>&1
    extra=(--secure-file-priv=/tmp/data)
    dumpOptions=()
fi
conn=(--no-defaults --socket=/tmp/target.sock -uroot)
"$server" --no-defaults --datadir=/tmp/data --skip-networking --socket=/tmp/target.sock \
    --pid-file=/tmp/target.pid --skip-log-bin --local-infile=OFF --event-scheduler=OFF \
    --innodb-buffer-pool-size=64M "${extra[@]}" >target.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
sql() { "$client" "${conn[@]}" --binary-mode --local-infile=0 "$@"; }
for i in {1..120}; do
    sql -e 'SELECT 1' >/dev/null 2>&1 && break
    kill -0 "$pid"
    sleep 0.25
done
sql </bundle/base.sql
schema=$2 start=$3 stop=$4
shift 4
"$log" --no-defaults --verify-binlog-checksum --start-position="$start" --stop-position="$stop" "$@" | sql
printf 'replayed_position=%s:%s\n' "${!#}" "$stop" >&2
"$dump" "${conn[@]}" --single-transaction --hex-blob --routines --events --triggers "${dumpOptions[@]}" "$schema"
