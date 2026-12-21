#!/bin/sh
# Initialises the directory on first start, then runs slapd in the foreground.
# Initialisation is staged in a temporary marker so a half-finished run is retried, never reused.
set -eu

: "${LDAP_BASE_DN:?}" "${LDAP_ORGANIZATION:?}"
CONFIG=/srv/ldap/config DATA=/srv/ldap/data TLS=/srv/ldap/tls CA=/srv/ca
MARKER=/srv/ldap/.initialised

log() { echo "openldap: $*"; }
secret() { cat "/run/secrets/$1"; }
hash_secret() {
  cp "/run/secrets/$1" /tmp/secret && chmod 0600 /tmp/secret
  slappasswd -o module-path=/usr/lib/ldap -o module-load=argon2 -h '{ARGON2}' -T /tmp/secret
  rm -f /tmp/secret
}

ensure_ca() {
  [ -s "$TLS/ca.key" ] && [ -s "$CA/ca.crt" ] && return
  log "creating the directory certificate authority"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
    -keyout "$TLS/ca.key" -out "$CA/ca.crt" -subj "/CN=${LDAP_ORGANIZATION} Directory CA" \
    -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign' 2>/dev/null
  rm -f "$TLS/server.crt"
}

# The server certificate is reissued automatically when it has less than 30 days left.
ensure_server_certificate() {
  if [ -s "$TLS/server.crt" ] && openssl x509 -checkend 2592000 -noout -in "$TLS/server.crt" >/dev/null; then return; fi
  log "issuing the server certificate"
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$TLS/server.key" \
    -out /tmp/server.csr -subj '/CN=openldap' 2>/dev/null
  printf 'subjectAltName=DNS:openldap,DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' > /tmp/server.ext
  openssl x509 -req -in /tmp/server.csr -CA "$CA/ca.crt" -CAkey "$TLS/ca.key" -set_serial "0x$(openssl rand -hex 16)" \
    -days 397 -extfile /tmp/server.ext -out "$TLS/server.crt" 2>/dev/null
}

render() { envsubst '$LDAP_BASE_DN $LDAP_ORGANIZATION $LDAP_DC $ADMIN_HASH $KEYCLOAK_HASH $CONSOLE_HASH $DEMO_HASH' < "$1"; }

initialise() {
  log "initialising ${LDAP_BASE_DN}"
  find "$CONFIG" "$DATA" -mindepth 1 -delete
  LDAP_DC=$(printf '%s' "$LDAP_BASE_DN" | sed -n 's/^dc=\([^,]*\).*/\1/p')
  ADMIN_HASH=$(hash_secret ldap_admin_password)
  KEYCLOAK_HASH=$(hash_secret ldap_keycloak_password)
  CONSOLE_HASH=$(hash_secret ldap_console_password)
  export LDAP_BASE_DN LDAP_ORGANIZATION LDAP_DC ADMIN_HASH KEYCLOAK_HASH CONSOLE_HASH

  render /opt/ldap/ldif/config.ldif > /tmp/config.ldif
  slapadd -n 0 -F "$CONFIG" -l /tmp/config.ldif
  render /opt/ldap/ldif/tree.ldif > /tmp/tree.ldif
  slapadd -n 1 -F "$CONFIG" -l /tmp/tree.ldif
  if [ "${LDAP_SEED_DEMO:-false}" = true ]; then
    log "adding the demo organisation"
    DEMO_HASH=$(hash_secret demo_user_password)
    export DEMO_HASH
    render /opt/ldap/ldif/demo.ldif > /tmp/demo.ldif
    slapadd -n 1 -F "$CONFIG" -l /tmp/demo.ldif
  fi
  rm -f /tmp/*.ldif
  touch "$MARKER"
}

umask 077
mkdir -p "$CONFIG" "$DATA" "$TLS"
ensure_ca
chmod 0644 "$CA/ca.crt"
ensure_server_certificate
[ -e "$MARKER" ] || initialise

log "starting slapd"
exec slapd -d "${LDAP_LOG_LEVEL:-stats}" -F "$CONFIG" -h 'ldaps://0.0.0.0:1636 ldapi://%2Frun%2Fslapd%2Fldapi'
