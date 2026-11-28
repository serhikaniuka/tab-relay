#!/usr/bin/env bash
# Issue a client certificate for one browser/machine, signed by the client CA. The server identifies the
# browser by the certificate's name (CN) and binds each extension client id to it.
#
#   pki/04-make-client-cert.sh serhiis-macbook-air
#       → new key + cert + clients/<name>/client.p12 (password in p12-password.txt) to import into the
#         browser's certificate store
#   pki/04-make-client-cert.sh devbox --csr devbox.csr
#       → approve a CSR made on the other machine (its key never leaves it); writes clients/<name>/client.crt
#         and client-chain.pem. Only the CSR's public key is used: the subject becomes CN=<name> and the
#         requested extensions are ignored.
#   CLIENT_DAYS=730 FORCE=1 pki/04-make-client-cert.sh <name>     # re-issue
#
# A CSR can be made on the other machine with:
#   openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout client.key -out client.csr -subj /CN=<name>
source "$(dirname "$0")/common.sh"

name="${1:-}"; [ $# -gt 0 ] && shift
csr_in=""
while [ $# -gt 0 ]; do
  case "$1" in
    --csr) [ $# -ge 2 ] || die "--csr needs a file"; csr_in="$2"; shift 2 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || die "usage: $0 <name> [--csr file.csr]  (name: letters, digits, . _ -)"

DAYS="${CLIENT_DAYS:-730}"
ca="$PKI_DIR/client-ca"; dir="$PKI_DIR/clients/$name"
need_ca_key "$ca/ca.key" client-ca 03-make-client-ca.sh
mkdir -p "$dir"
guard_new "$dir/client.crt"

csr="$dir/client.csr"
if [ -n "$csr_in" ]; then
  [ -f "$csr_in" ] || die "no such CSR: $csr_in"
  "$OPENSSL" req -in "$csr_in" -noout -verify >/dev/null 2>&1 || die "the CSR's signature does not verify"
  cp "$csr_in" "$csr"
else
  guard_new "$dir/client.key"
  new_key "$dir/client.key"
  "$OPENSSL" req -new -key "$dir/client.key" -out "$csr" -subj "/O=$ORG/CN=$name"
fi

ext=$(mktemp)
cat > "$ext" <<EOF
[ext]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = clientAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
EOF
"$OPENSSL" x509 -req -in "$csr" -out "$dir/client.crt" -CA "$ca/ca.crt" -CAkey "$ca/ca.key" \
  -set_serial "$(rand_serial)" -days "$DAYS" -sha256 -extfile "$ext" -extensions ext \
  -set_subject "/O=$ORG/CN=$name"
rm -f "$ext"
chmod 644 "$dir/client.crt"
cat "$dir/client.crt" "$ca/ca.crt" > "$dir/client-chain.pem"

"$OPENSSL" verify -CAfile "$PKI_DIR/root/ca.crt" -untrusted "$ca/ca.crt" "$dir/client.crt" >/dev/null || die "verification failed"

serial=$(serial_of "$dir/client.crt")
printf '%s\t%s\t%s\n' "$serial" "$name" "$(enddate_of "$dir/client.crt")" >> "$PKI_DIR/issued.txt"

say "Client cert '$name': $dir/client.crt  (serial $serial, valid until $(enddate_of "$dir/client.crt"))"
if [ -z "$csr_in" ]; then
  # PKCS#12 with the chain, using algorithms that macOS Keychain and Windows can import.
  pass=$("$OPENSSL" rand -base64 18)
  printf '%s\n' "$pass" > "$dir/p12-password.txt"; chmod 600 "$dir/p12-password.txt"
  "$OPENSSL" pkcs12 -export -inkey "$dir/client.key" -in "$dir/client.crt" -certfile "$ca/ca.crt" \
    -name "Tab Relay: $name" -out "$dir/client.p12" -passout "pass:$pass" \
    -certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg sha1
  chmod 600 "$dir/client.p12"
  say "Import into the browser's certificate store (password in $dir/p12-password.txt):"
  say "  macOS:  security import \"$dir/client.p12\" -k ~/Library/Keychains/login.keychain-db -P \"\$(cat '$dir/p12-password.txt')\" -T '/Applications/Google Chrome.app'"
  say "  Linux:  pk12util -d sql:\$HOME/.pki/nssdb -i client.p12 -W \"\$(cat p12-password.txt)\""
else
  say "Send back to the requester: $dir/client-chain.pem (cert + client CA)"
fi
