#!/usr/bin/env bash
# Create the Tab Relay root CA. It signs only the server cert and the client CA.
# Keep root/ca.key offline (or in an encrypted vault) once those two are issued.
#
#   pki/01-make-root-ca.sh                 # writes $TAB_RELAY_PKI_DIR (default ~/.tab-relay-pki)/root/
#   ROOT_DAYS=3650 FORCE=1 pki/01-make-root-ca.sh
source "$(dirname "$0")/common.sh"

DAYS="${ROOT_DAYS:-3650}"
dir="$PKI_DIR/root"; mkdir -p "$dir"
guard_new "$dir/ca.key" "$dir/ca.crt"   # ca.crt too: the key may be kept offline

conf=$(mktemp)
cat > "$conf" <<EOF
[req]
distinguished_name = dn
prompt = no
x509_extensions = ext
[dn]
O = $ORG
CN = $ORG Root CA
[ext]
basicConstraints = critical, CA:TRUE, pathlen:1
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
EOF

new_key "$dir/ca.key"
"$OPENSSL" req -x509 -new -config "$conf" -key "$dir/ca.key" -out "$dir/ca.crt" -days "$DAYS" -sha256 \
  -set_serial "$(rand_serial)"
rm -f "$conf"
chmod 644 "$dir/ca.crt"
bundle

say "Root CA:  $dir/ca.crt  (valid until $(enddate_of "$dir/ca.crt"))"
say "Key:      $dir/ca.key  (keep it secret; move it offline after issuing the server cert and client CA)"
say "Fingerprint: $("$OPENSSL" x509 -in "$dir/ca.crt" -noout -fingerprint -sha256 | cut -d= -f2)"
say
say "Trust it in this Mac's login keychain (Chrome uses the system trust store):"
say "  security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db \"$dir/ca.crt\""
