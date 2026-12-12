#!/usr/bin/env bash
# `transpo`: day-to-day commands for the API server (installed by deploy/setup-server.sh).
#   transpo edit | cert | check | start | update | restart | status | logs [service] | add-staff ... | backup
set -euo pipefail

DIR="${TRANSPO_DIR:-/opt/transpo}"
cd "$DIR"
ENV=deploy/.env.production
C=(docker compose -f deploy/docker-compose.prod.yml --env-file "$ENV")

val() { grep -E "^$1=" "$ENV" 2>/dev/null | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }

# Lists settings that are empty or still hold the template's example value. Exit 1 if any.
check() {
  local missing=() k v
  for k in API_DOMAIN ACME_EMAIL CORS_ORIGIN DATABASE_URL AUTH_SECRET SENDGRID_API_KEY EMAIL_FROM \
           S3_BUCKET AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY \
           STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_CONNECT_WEBHOOK_SECRET OPS_TOKEN; do
    v="$(val "$k")"
    case "$v" in
      ""|sk_test_|pk_test_|whsec_|*example.ca*|*PASSWORD@*|*db-host*|*PROJECT_REF*) missing+=("$k") ;;
    esac
  done
  if [ -z "$(val TWILIO_AUTH_TOKEN)" ] && [ -z "$(val AUTH_TEST_PHONES)" ]; then missing+=("TWILIO_* (or AUTH_TEST_PHONES for the closed pilot)"); fi
  if [ -z "$(val GOOGLE_ROUTES_API_KEY)" ] && [ "$(val ROUTING_PROVIDER)" != "rough" ]; then missing+=("GOOGLE_ROUTES_API_KEY (or ROUTING_PROVIDER=rough for a first test)"); fi
  if val DATABASE_URL | grep -q 'sslrootcert=/certs/db-ca.crt' && ! grep -q 'BEGIN CERTIFICATE' deploy/certs/db-ca.crt 2>/dev/null; then
    missing+=("database CA certificate (transpo cert)")
  fi
  if [ ${#missing[@]} -eq 0 ]; then echo "All required settings are filled in."; return 0; fi
  echo "Still to fill in ($ENV, see docs/SERVER.md):"
  printf '  - %s\n' "${missing[@]}"
  return 1
}

# Waits until the API answers through HTTPS (the first certificate can take a minute).
wait_ready() {
  local domain; domain="$(val API_DOMAIN)"
  echo "Waiting for https://$domain/health/ready ..."
  for _ in $(seq 1 40); do
    if curl -fsS --max-time 5 "https://$domain/health/ready" 2>/dev/null; then echo; echo "API is up: https://$domain"; return 0; fi
    sleep 5
  done
  echo "Not answering yet. Look at: transpo logs api   and   transpo logs caddy"
  return 1
}

start() {
  check || { echo "Fill these in first: transpo edit"; exit 1; }
  "${C[@]}" build api
  "${C[@]}" run --rm migrate
  "${C[@]}" up -d --remove-orphans
  wait_ready
}

case "${1:-help}" in
  edit)    nano "$ENV" ;;
  cert)    mkdir -p deploy/certs && nano deploy/certs/db-ca.crt && chmod 644 deploy/certs/db-ca.crt ;;
  check)   check ;;
  start)   start ;;
  update)  git pull --ff-only && install -m 755 deploy/transpo.sh /usr/local/bin/transpo && start ;;
  restart) "${C[@]}" up -d --force-recreate api caddy && wait_ready ;;
  status)  "${C[@]}" ps; curl -fsS --max-time 5 "https://$(val API_DOMAIN)/health/ready" && echo ;;
  logs)    "${C[@]}" logs -f --tail=200 "${2:-api}" ;;
  stop)    "${C[@]}" down ;;
  add-staff) shift; "${C[@]}" run --rm --entrypoint node api /app/scripts/add-staff.mjs "$@" ;;
  backup)  "${C[@]}" --profile tools run --rm backup ;;
  *)
    cat <<'EOF'
transpo edit         open the settings file (Ctrl+O Enter to save, Ctrl+X to quit)
transpo cert         paste the database's CA certificate
transpo check        list settings still missing
transpo start        build, update the database, start the API with HTTPS
transpo update       get the latest code from GitHub and restart
transpo restart      restart after changing settings
transpo status       is it running?
transpo logs [api]   live logs (Ctrl+C to stop); also: caddy, redis
transpo add-staff    give someone access to the admin portal (see docs/SERVER.md)
transpo backup       copy the database and check the copy
transpo stop         stop everything
EOF
    ;;
esac
