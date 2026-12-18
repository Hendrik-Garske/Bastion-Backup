#!/bin/bash
# Test data only. A dedicated instance produces a consistent single-schema
# dump, followed by two commits in different binlog files.
set -euo pipefail
export TZ=UTC LC_ALL=C
umask 077
cd /tmp
mkdir source bundle
if [[ $1 == mysql ]]; then
    server=mysqld client=mysql admin=mysqladmin dump=mysqldump status='SHOW BINARY LOG STATUS'
    mysqld --no-defaults --initialize-insecure --datadir=/tmp/source --secure-file-priv=NULL >init.log 2>&1
    extra=(--mysqlx=OFF --secure-file-priv=NULL)
    dumpOptions=(--set-gtid-purged=OFF)
else
    server=mariadbd client=mariadb admin=mariadb-admin dump=mariadb-dump status='SHOW MASTER STATUS'
    mariadb-install-db --no-defaults --auth-root-authentication-method=normal --datadir=/tmp/source >init.log 2>&1
    extra=(--secure-file-priv=/tmp/source)
    dumpOptions=()
fi
conn=(--no-defaults --socket=/tmp/source.sock -uroot)
"$server" --no-defaults --datadir=/tmp/source --skip-networking --socket=/tmp/source.sock \
    --pid-file=/tmp/source.pid --log-bin=binlog --server-id=1 --binlog-format=ROW \
    --innodb-buffer-pool-size=64M "${extra[@]}" >source.log 2>&1 &
pid=$!
sql() { "$client" "${conn[@]}" -N -B -e "$1"; }
for i in {1..120}; do
    sql 'SELECT 1' >/dev/null 2>&1 && break
    kill -0 "$pid"
    sleep 0.25
done
sql 'CREATE DATABASE inventory;CREATE TABLE inventory.events(id int primary key);INSERT INTO inventory.events VALUES(11)'
"$dump" "${conn[@]}" --single-transaction --hex-blob "${dumpOptions[@]}" --databases inventory >bundle/base.sql
read -r first start rest < <(sql "$status")
base_time=$(sql "SELECT DATE_FORMAT(UTC_TIMESTAMP(6),'%Y-%m-%dT%H:%i:%s.%fZ')")
sql 'INSERT INTO inventory.events VALUES(22);FLUSH BINARY LOGS'
sql 'INSERT INTO inventory.events VALUES(23)'
read -r last stop rest < <(sql "$status")
target=$(sql "SELECT DATE_FORMAT(UTC_TIMESTAMP(6),'%Y-%m-%dT%H:%i:%s.%fZ')")
sql 'INSERT INTO inventory.events VALUES(33);FLUSH BINARY LOGS'
test "$(sql 'SELECT count(*) FROM inventory.events')" = 4
"$admin" "${conn[@]}" shutdown
wait "$pid"
cp "source/$first" "source/$last" bundle/
printf '%s %s %s %s %s %s\n' "$target" "$base_time" "$first" "$start" "$last" "$stop" >bundle/point
printf '%s before=11 desired=11,22,23 later=33 at=%s position=%s:%s\n' "$1" "$target" "$last" "$stop"
