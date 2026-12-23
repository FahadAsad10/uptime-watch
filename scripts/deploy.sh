#!/usr/bin/env bash
# Deploy Uptime Watch to your AWS account. Made to be pasted into AWS CloudShell,
# which already has git, Python and the SAM CLI.
#
#   git clone https://github.com/FahadAsad10/uptime-watch && cd uptime-watch
#   bash scripts/deploy.sh you@example.com
#
# The email is the sender of the alerts and gets an alarm if the checker breaks. SES mails it a link; click it once.
set -euo pipefail

SENDER="${1:-}"
STACK="${STACK:-uptime-watch}"
REGION="${AWS_REGION:-$(aws configure get region || true)}"
REGION="${REGION:-eu-central-1}"

if [[ -n "$SENDER" ]]; then
  if ! aws sesv2 get-email-identity --email-identity "$SENDER" --region "$REGION" >/dev/null 2>&1; then
    aws sesv2 create-email-identity --email-identity "$SENDER" --region "$REGION" >/dev/null
    echo "SES sent a verification link to $SENDER. Click it, or reminders can't be sent."
  fi
fi

sam deploy \
  --stack-name "$STACK" \
  --region "$REGION" \
  --resolve-s3 \
  --capabilities CAPABILITY_IAM \
  --no-confirm-changeset \
  --no-fail-on-empty-changeset \
  --parameter-overrides "SenderEmail=$SENDER" "AlertEmail=$SENDER"

URL=$(aws cloudformation describe-stacks --stack-name "$STACK" --region "$REGION" \
  --query "Stacks[0].Outputs[?OutputKey=='AppUrl'].OutputValue" --output text)
echo
echo "Live at: $URL"
curl -fsS "${URL}" >/dev/null && echo "Health check passed."
