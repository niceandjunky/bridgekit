#!/bin/bash

# sample-webhooks.sh - Curl command examples for testing webhook ingestion
# 
# This script demonstrates how to test HR webhooks with curl.
# Supports both unsigned (HMAC_VERIFY=false) and signed (HMAC_VERIFY=true) requests.
#
# Prerequisites:
#   - Bridgekit server running on http://localhost:3000
#   - docs/examples/sample-payload.json file exists in the repository root
#
# Usage:
#   ./docs/examples/sample-webhooks.sh [unsigned|signed]
#
#   unsigned  - Send webhook without HMAC signature (requires HMAC_VERIFY=false)
#   signed    - Send webhook with HMAC signature (requires HMAC_VERIFY=true)
#   (default) - If no argument provided, displays this help message

set -e

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
SERVER_URL="http://localhost:3000"
WEBHOOK_SYSTEM="hr"
WEBHOOK_EVENT="new-employee-joins"
WEBHOOK_ENDPOINT="/webhooks/$WEBHOOK_SYSTEM/$WEBHOOK_EVENT"
PAYLOAD_FILE="docs/examples/sample-payload.json"
WEBHOOK_SECRET="test-webhook-secret-12345"

# Helper function to print colored output
print_info() {
    echo -e "${BLUE}ℹ ${1}${NC}"
}

print_success() {
    echo -e "${GREEN}✓ ${1}${NC}"
}

print_error() {
    echo -e "${RED}✗ ${1}${NC}"
}

# Validate prerequisites
validate_prerequisites() {
    print_info "Validating prerequisites..."
    
    if [ ! -f "$PAYLOAD_FILE" ]; then
        print_error "Payload file not found: $PAYLOAD_FILE"
        echo "Make sure you're running this script from the repository root directory."
        exit 1
    fi
    
    # Check if server is running
    if ! curl -s "$SERVER_URL/health" > /dev/null 2>&1; then
        print_error "Server not running at $SERVER_URL"
        echo "Please start the server with: npm run dev"
        exit 1
    fi
    
    print_success "Prerequisites validated"
}

# Version 1: Send webhook without HMAC signature
# Requires: HMAC_VERIFY=false in .env
webhook_unsigned() {
    print_info "Sending unsigned webhook (requires HMAC_VERIFY=false in .env)..."
    echo ""
    
    echo "Command:"
    echo "--------"
    echo "curl -X POST $SERVER_URL$WEBHOOK_ENDPOINT \\"
    echo "  -H \"Content-Type: application/json\" \\"
    echo "  -d @$PAYLOAD_FILE"
    echo ""
    
    print_info "Executing request..."
    curl -X POST "$SERVER_URL$WEBHOOK_ENDPOINT" \
        -H "Content-Type: application/json" \
        -d @"$PAYLOAD_FILE" \
        -w "\nHTTP Status: %{http_code}\n"
    
    echo ""
    print_success "Unsigned webhook sent"
}

# Version 2: Send webhook with HMAC-SHA256 signature
# Requires: HMAC_VERIFY=true in .env
# Uses: HR_WEBHOOK_SECRET environment variable or $WEBHOOK_SECRET as fallback
webhook_signed() {
    print_info "Sending signed webhook with HMAC-SHA256 (requires HMAC_VERIFY=true in .env)..."
    echo ""
    
    # Read the payload file content
    PAYLOAD=$(cat "$PAYLOAD_FILE")
    
    # Generate HMAC-SHA256 signature
    # The signature is computed as: HMAC-SHA256(payload, secret) in hexadecimal format
    SIGNATURE=$(echo -n "$PAYLOAD" | openssl dgst -sha256 -hex -mac HMAC -macopt key:"$WEBHOOK_SECRET" | cut -d' ' -f2)
    
    echo "Configuration:"
    echo "--------------"
    echo "Secret: $WEBHOOK_SECRET"
    echo "Payload file: $PAYLOAD_FILE"
    echo "Signature: $SIGNATURE"
    echo ""
    
    echo "Command:"
    echo "--------"
    echo "PAYLOAD=\$(cat $PAYLOAD_FILE)"
    echo "SIGNATURE=\$(echo -n \"\$PAYLOAD\" | openssl dgst -sha256 -hex -mac HMAC -macopt key:\"$WEBHOOK_SECRET\" | cut -d' ' -f2)"
    echo "curl -X POST $SERVER_URL$WEBHOOK_ENDPOINT \\"
    echo "  -H \"Content-Type: application/json\" \\"
    echo "  -H \"x-zip-signature: \$SIGNATURE\" \\"
    echo "  -d \"\$PAYLOAD\""
    echo ""
    
    print_info "Executing request..."
    curl -X POST "$SERVER_URL$WEBHOOK_ENDPOINT" \
        -H "Content-Type: application/json" \
        -H "x-zip-signature: $SIGNATURE" \
        -d "$PAYLOAD" \
        -w "\nHTTP Status: %{http_code}\n"
    
    echo ""
    print_success "Signed webhook sent"
}

# Display help message
show_help() {
    cat << EOF
usage: $0 [unsigned|signed]

Test webhook ingestion with curl commands.

Arguments:
  unsigned    Send unsigned webhook (requires HMAC_VERIFY=false in .env)
  signed      Send signed webhook with HMAC (requires HMAC_VERIFY=true in .env)
  (no args)   Display this help message

Environment Variables:
  SERVER_URL            Webhook server URL (default: http://localhost:3000)
  WEBHOOK_SYSTEM        Webhook system name (default: hr)
  WEBHOOK_EVENT         Webhook event name (default: new-employee-joins)
  PAYLOAD_FILE          Path to payload JSON file (default: docs/examples/sample-payload.json)
  WEBHOOK_SECRET        Secret for HMAC signing (default: test-webhook-secret-12345)

Examples:
  # Test unsigned webhook (local development)
  $0 unsigned

  # Test signed webhook
  HMAC_VERIFY=true $0 signed

  # Use custom server URL
  SERVER_URL=http://localhost:5000 $0 unsigned

  # Test a different system/event
  WEBHOOK_SYSTEM=recruitment WEBHOOK_EVENT=candidate-applied $0 unsigned

EOF
}

# Main script logic
main() {
    case "${1:-}" in
        unsigned)
            validate_prerequisites
            webhook_unsigned
            ;;
        signed)
            validate_prerequisites
            webhook_signed
            ;;
        *)
            show_help
            exit 0
            ;;
    esac
}

# Run main function with all arguments
main "$@"
