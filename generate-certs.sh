#!/usr/bin/env bash
set -euo pipefail

# Resolve directory of this script so it works from any working path
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CERTS_DIR="${SCRIPT_DIR}/certs"
PUBLIC_DIR="${SCRIPT_DIR}/public"

CERT_FILE="${CERTS_DIR}/cert.pem"
KEY_FILE="${CERTS_DIR}/key.pem"
ROOT_CA_PEM="${PUBLIC_DIR}/rootCA.pem"
ROOT_CA_KEY="${CERTS_DIR}/rootCA.key"

FORCE=0
EXTRA_SANS=()

for arg in "$@"; do
  if [[ "$arg" == "--force" || "$arg" == "-f" ]]; then
    FORCE=1
  elif [[ "$arg" == "--help" || "$arg" == "-h" ]]; then
    echo "Usage: ./generate-certs.sh [--force] [custom1.local custom2.local ...]"
    exit 0
  else
    EXTRA_SANS+=("$arg")
  fi
done

# Detect current hostname (strip trailing .local if present)
RAW_HOST="$(hostname -s 2>/dev/null || hostname)"
HOST="${RAW_HOST%.local}"

mkdir -p "${CERTS_DIR}" "${PUBLIC_DIR}"

if [[ -f "${CERT_FILE}" && -f "${KEY_FILE}" && "${FORCE}" -eq 0 ]]; then
  echo "Certificates already exist in ${CERTS_DIR}."
  echo "Run './generate-certs.sh --force' to overwrite them."
  exit 0
fi

# Collect unique DNS and IP entries
DNS_LIST=("${HOST}.local" "localhost")
IP_LIST=("127.0.0.1" "10.42.0.1")

add_unique() {
  local val="$1"
  shift
  for item in "$@"; do
    [[ "$item" == "$val" ]] && return 1
  done
  return 0
}

for entry in "${EXTRA_SANS[@]}"; do
  if [[ "$entry" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    if add_unique "$entry" "${IP_LIST[@]}"; then
      IP_LIST+=("$entry")
    fi
  else
    if add_unique "$entry" "${DNS_LIST[@]}"; then
      DNS_LIST+=("$entry")
    fi
  fi
done

echo "Generating 10-year offline Root CA and HTTPS certificate..."
echo "  DNS SANs : ${DNS_LIST[*]}"
echo "  IP SANs  : ${IP_LIST[*]}"

# 1. Generate 10-year (3650 days) Root CA if missing or forced
if [[ ! -f "${ROOT_CA_PEM}" || ! -f "${ROOT_CA_KEY}" || "${FORCE}" -eq 1 ]]; then
  openssl genrsa -out "${ROOT_CA_KEY}" 2048 2>/dev/null
  openssl req -x509 -new -nodes -key "${ROOT_CA_KEY}" -sha256 -days 3650 \
    -subj "/CN=Three-Day Pi Local Root CA (${HOST})" \
    -out "${ROOT_CA_PEM}"
  chmod 600 "${ROOT_CA_KEY}"
fi

# 2. Build Subject Alternative Name (SAN) config dynamically
SAN_CONF="$(mktemp)"
CSR_FILE="$(mktemp)"
trap 'rm -f "${SAN_CONF}" "${CSR_FILE}"' EXIT

{
  echo "[req]"
  echo "distinguished_name = req_distinguished_name"
  echo "req_extensions = v3_req"
  echo "prompt = no"
  echo ""
  echo "[req_distinguished_name]"
  echo "CN = ${HOST}.local"
  echo ""
  echo "[v3_req]"
  echo "basicConstraints = CA:FALSE"
  echo "keyUsage = critical, digitalSignature, keyEncipherment"
  echo "extendedKeyUsage = serverAuth"
  echo "subjectAltName = @alt_names"
  echo ""
  echo "[alt_names]"

  dns_idx=1
  for dns in "${DNS_LIST[@]}"; do
    echo "DNS.${dns_idx} = ${dns}"
    dns_idx=$((dns_idx + 1))
  done

  ip_idx=1
  for ip in "${IP_LIST[@]}"; do
    echo "IP.${ip_idx} = ${ip}"
    ip_idx=$((ip_idx + 1))
  done
} > "${SAN_CONF}"

# 3. Generate Server Key & Sign 10-Year Server Certificate with the Root CA
openssl genrsa -out "${KEY_FILE}" 2048 2>/dev/null
openssl req -new -key "${KEY_FILE}" -config "${SAN_CONF}" -out "${CSR_FILE}"
openssl x509 -req -in "${CSR_FILE}" -CA "${ROOT_CA_PEM}" -CAkey "${ROOT_CA_KEY}" \
  -CAcreateserial -out "${CERT_FILE}" -days 3650 -sha256 \
  -extfile "${SAN_CONF}" -extensions v3_req 2>/dev/null

chmod 600 "${KEY_FILE}"
rm -f "${PUBLIC_DIR}/rootCA.srl"

echo "Done!"
echo "  Server Cert : ${CERT_FILE}"
echo "  Server Key  : ${KEY_FILE}"
echo "  Public CA   : ${ROOT_CA_PEM}"
