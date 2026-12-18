# The stock Oracle Linux image has mysqldump but lacks mysqlbinlog.
FROM mysql:8.4
USER root
RUN set -eu; \
    version="$(rpm -q --queryformat '%{VERSION}-%{RELEASE}.%{ARCH}' mysql-community-server-minimal)"; \
    arch="$(uname -m)"; \
    curl -fsSL "https://repo.mysql.com/yum/mysql-8.4-community/el/9/$arch/mysql-community-client-$version.rpm" -o /tmp/client.rpm; \
    rpm --import /etc/pki/rpm-gpg/RPM-GPG-KEY-mysql; \
    rpm --checksig /tmp/client.rpm; \
    rpm2archive /tmp/client.rpm; \
    tar -C / -xzf /tmp/client.rpm.tgz ./usr/bin/mysqlbinlog; \
    rm /tmp/client.rpm /tmp/client.rpm.tgz; \
    mysqlbinlog --version
USER mysql
