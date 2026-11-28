#!/usr/bin/env bash
# Create the client CA: an intermediate CA, signed by the root, that signs browser client certificates
# (pki/04-make-client-cert.sh) and approves client CSRs. The server accepts only client certs issued by it.
#
#   pki/03-make-client-ca.sh
#   CLIENT_CA_DAYS=1825 FORCE=1 pki/03-make-client-ca.sh
source "$(dirname "$0")/common.sh"

DAYS="${CLIENT_CA_DAYS:-1825}"
root="$PKI_DIR/root"; dir="$PKI_DIR/client-ca"; mkdir -p "$dir"
need_ca_key "$root/ca.key" root-ca 01-make-root-ca.sh
guard_new "$dir/ca.key" "$dir/ca.crt"

new_key "$dir/ca.key"
"$OPENSSL" req -new -key "$dir/ca.key" -out "$dir/ca.csr" -subj "/O=$ORG/CN=$ORG Client CA"
sign_csr "$dir/ca.csr" "$dir/ca.crt" "$root/ca.crt" "$root/ca.key" "$DAYS" "basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, keyCertSign, cRLSign
extendedKeyUsage = clientAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid"
rm -f "$dir/ca.csr"
"$OPENSSL" verify -CAfile "$root/ca.crt" "$dir/ca.crt" >/dev/null || die "verification failed"
bundle

say "Client CA: $dir/ca.crt  (valid until $(enddate_of "$dir/ca.crt"))"
say "Key:       $dir/ca.key  (needed to issue client certs; keep it secret)"
say "Deploy bundle for the server (TAB_RELAY_TLS_DIR): $PKI_DIR/deploy/"
