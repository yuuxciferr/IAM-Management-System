# Built from the Ubuntu LTS packages because the widely used Bitnami image is no longer
# published for free and this keeps slapd on a distribution security-update stream.
FROM ubuntu:26.04

RUN apt-get update \
  && echo 'slapd slapd/no_configuration boolean true' | debconf-set-selections \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       slapd slapd-contrib ldap-utils openssl gettext-base \
  && rm -rf /var/lib/apt/lists/* /etc/ldap/slapd.d /var/lib/ldap \
  && install -d -o openldap -g openldap -m 0700 /srv/ldap /srv/ldap/config /srv/ldap/data /srv/ldap/tls \
  && install -d -o openldap -g openldap -m 0755 /srv/ca /run/slapd

COPY ldif/ /opt/ldap/ldif/
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh

USER openldap
VOLUME ["/srv/ldap", "/srv/ca"]
EXPOSE 1636
HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD LDAPTLS_CACERT=/srv/ca/ca.crt ldapsearch -x -H ldaps://openldap:1636 -b '' -s base namingContexts >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
