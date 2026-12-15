#!/usr/bin/env bash
# Copy FAA registry files into the private Cloudflare R2 bucket
# faa-registry-archive. Daily runs store the Document Index. Sunday runs
# also store that day's full releasable-aircraft ZIP.
#
# DOCINDEX.txt is published as plain text inside ReleasableAircraft.zip
# (the same file the weekly importer downloads). The archive stores a gzip
# of that text. The Sunday object is the ZIP itself, unchanged.
#
# Credentials are GitHub Actions secrets R2_ACCESS_KEY_ID,
# R2_SECRET_ACCESS_KEY, and R2_ACCOUNT_ID. This script never prints them.

set +x
set -euo pipefail

BUCKET="faa-registry-archive"
FAA_ZIP_URL="https://registry.faa.gov/database/ReleasableAircraft.zip"
FAA_WARMUP_URL="https://registry.faa.gov/aircraftinquiry/"
USER_AGENT="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36"

require_secret() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    echo "GitHub Actions secret ${name} is not set." >&2
    exit 1
  fi
}

require_tool() {
  local name="$1"
  if ! command -v "$name" >/dev/null 2>&1; then
    echo "Required command not found: ${name}" >&2
    exit 1
  fi
}

require_secret R2_ACCESS_KEY_ID
require_secret R2_SECRET_ACCESS_KEY
require_secret R2_ACCOUNT_ID

require_tool aws
require_tool curl
require_tool gzip
require_tool sha256sum
require_tool unzip

export AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-auto}"
export AWS_PAGER=""
# Newer AWS CLI builds attach extra checksum headers that R2 rejects.
export AWS_REQUEST_CHECKSUM_CALCULATION="${AWS_REQUEST_CHECKSUM_CALCULATION:-when_required}"
export AWS_RESPONSE_CHECKSUM_VALIDATION="${AWS_RESPONSE_CHECKSUM_VALIDATION:-when_required}"

endpoint="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
date_stamp="$(date -u +%Y-%m-%d)"
# GNU date: 1 = Monday ... 7 = Sunday. GitHub's Sunday cron is also UTC.
day_of_week="$(date -u +%u)"

doc_key="daily-docindex/DOCINDEX-${date_stamp}.txt.gz"
zip_key="weekly-registry/FAA-Registry-${date_stamp}.zip"

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT

r2() {
  aws \
    --endpoint-url "$endpoint" \
    --cli-connect-timeout 60 \
    --cli-read-timeout 300 \
    "$@"
}

object_exists() {
  local key="$1"
  local err_file
  err_file="$(mktemp)"
  if r2 s3api head-object \
      --bucket "$BUCKET" \
      --key "$key" \
      >/dev/null 2>"$err_file"; then
    rm -f "$err_file"
    return 0
  fi
  if grep -Eq 'Not Found|NoSuchKey|NotFound|\(404\)' "$err_file"; then
    rm -f "$err_file"
    return 1
  fi
  rm -f "$err_file"
  echo "Could not check ${key}." >&2
  return 2
}

# Sets UPLOAD_STATUS to "uploaded" or "skipped". Never replaces an existing key.
put_new_object() {
  local key="$1"
  local file="$2"
  local content_type="$3"
  local err_file
  local exists_rc

  exists_rc=0
  object_exists "$key" || exists_rc=$?
  if [[ "$exists_rc" -eq 0 ]]; then
    UPLOAD_STATUS="skipped"
    return 0
  fi
  if [[ "$exists_rc" -ne 1 ]]; then
    exit 1
  fi

  err_file="$(mktemp)"
  if r2 s3api put-object \
      --bucket "$BUCKET" \
      --key "$key" \
      --body "$file" \
      --content-type "$content_type" \
      --if-none-match '*' \
      >/dev/null 2>"$err_file"; then
    rm -f "$err_file"
    UPLOAD_STATUS="uploaded"
    return 0
  fi
  if grep -Eq 'PreconditionFailed|Precondition Failed|\(412\)' "$err_file"; then
    rm -f "$err_file"
    UPLOAD_STATUS="skipped"
    return 0
  fi
  rm -f "$err_file"
  echo "Upload failed for ${key}." >&2
  exit 1
}

download_object() {
  local key="$1"
  local dest="$2"
  local err_file
  err_file="$(mktemp)"
  if r2 s3api get-object \
      --bucket "$BUCKET" \
      --key "$key" \
      "$dest" \
      >/dev/null 2>"$err_file"; then
    rm -f "$err_file"
    return 0
  fi
  rm -f "$err_file"
  echo "Could not read ${key} to record its checksum." >&2
  exit 1
}

write_checksum_file() {
  local source_file="$1"
  local object_key="$2"
  local dest="$3"
  local hash
  hash="$(sha256sum "$source_file" | awk 'NR==1 { print $1 }')"
  printf '%s  %s\n' "$hash" "$(basename "$object_key")" >"$dest"
  CHECKSUM_HEX="$hash"
}

archive_one() {
  local key="$1"
  local file="$2"
  local content_type="$3"
  local sum_key="${key}.sha256"
  local sum_file="${workdir}/checksum-body.txt"
  local stored="${workdir}/stored-object"
  local exists_rc

  put_new_object "$key" "$file" "$content_type"
  if [[ "$UPLOAD_STATUS" == "skipped" ]]; then
    echo "Leaving ${key} unchanged; an object is already stored there."
    exists_rc=0
    object_exists "$sum_key" || exists_rc=$?
    if [[ "$exists_rc" -eq 0 ]]; then
      echo "Leaving ${sum_key} unchanged; an object is already stored there."
      return 0
    fi
    if [[ "$exists_rc" -ne 1 ]]; then
      exit 1
    fi
    download_object "$key" "$stored"
    file="$stored"
    echo "Stored object ${key} has no checksum yet; recording one from the stored bytes."
  else
    echo "Uploaded ${key}"
  fi

  write_checksum_file "$file" "$key" "$sum_file"
  put_new_object "$sum_key" "$sum_file" "text/plain; charset=utf-8"
  if [[ "$UPLOAD_STATUS" == "skipped" ]]; then
    echo "Leaving ${sum_key} unchanged; an object is already stored there."
    return 0
  fi
  echo "Recorded ${sum_key}"
  echo "sha256 ${CHECKSUM_HEX} ${key}"
}

download_faa_zip() {
  local dest="$1"
  local cookie_jar="${workdir}/cookies.txt"
  local bytes

  curl --silent --show-error --location --max-time 60 \
    --retry 3 --retry-delay 5 \
    -A "$USER_AGENT" \
    -c "$cookie_jar" -b "$cookie_jar" \
    -o /dev/null \
    "$FAA_WARMUP_URL" || true

  curl --fail --silent --show-error --location \
    --retry 5 --retry-delay 10 --retry-all-errors \
    --max-time 300 \
    -A "$USER_AGENT" \
    -H "Accept: application/zip,application/octet-stream,*/*" \
    -H "Accept-Language: en-US,en;q=0.9" \
    -c "$cookie_jar" -b "$cookie_jar" \
    -o "$dest" \
    "$FAA_ZIP_URL"

  bytes="$(wc -c <"$dest" | tr -d ' ')"
  if [[ "$bytes" -lt 1000000 ]]; then
    echo "FAA registry download is unexpectedly small (${bytes} bytes)." >&2
    exit 1
  fi
  if ! unzip -t -qq "$dest" >/dev/null; then
    echo "FAA registry download is not a valid zip." >&2
    exit 1
  fi
  echo "Downloaded FAA registry zip (${bytes} bytes)."
}

extract_docindex() {
  local zip_path="$1"
  local dest="$2"
  local member=""
  local name
  local bytes

  while IFS= read -r name; do
    case "$name" in
      DOCINDEX.txt | */DOCINDEX.txt)
        member="$name"
        break
        ;;
    esac
  done < <(unzip -Z1 "$zip_path")

  if [[ -z "$member" ]]; then
    echo "DOCINDEX.txt was not in the FAA registry zip." >&2
    exit 1
  fi

  unzip -p "$zip_path" "$member" >"$dest"
  bytes="$(wc -c <"$dest" | tr -d ' ')"
  if [[ "$bytes" -lt 1000 ]]; then
    echo "Extracted DOCINDEX.txt is unexpectedly small (${bytes} bytes)." >&2
    exit 1
  fi
  echo "Extracted ${member} (${bytes} bytes)."
}

UPLOAD_STATUS=""
CHECKSUM_HEX=""

zip_path="${workdir}/ReleasableAircraft.zip"
doc_raw="${workdir}/DOCINDEX.txt"
doc_gz="${workdir}/DOCINDEX.txt.gz"

echo "FAA archive date (UTC): ${date_stamp}"
download_faa_zip "$zip_path"
extract_docindex "$zip_path" "$doc_raw"
gzip -n -c "$doc_raw" >"$doc_gz"
gzip -t "$doc_gz"

archive_one "$doc_key" "$doc_gz" "application/gzip"

if [[ "$day_of_week" == "7" ]]; then
  echo "Sunday (UTC): archiving the full FAA registry zip."
  archive_one "$zip_key" "$zip_path" "application/zip"
else
  echo "Not Sunday (UTC); skipping the weekly registry zip."
fi

echo "FAA archive finished."
