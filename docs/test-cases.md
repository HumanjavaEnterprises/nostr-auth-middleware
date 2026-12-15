# Nostr Auth Middleware Test Cases

## Prerequisites

### Development Environment
```bash
# Set environment
export NODE_ENV=development

# Start the server in development mode
npm run dev
```

### Production Environment
```bash
# Set environment
export NODE_ENV=production

# Start the server in production mode
npm run start
```

## Test Categories

### 1. Environment Configuration Tests

#### Development Mode
```bash
# Test development directory structure
./scripts/tests/test-auth.sh --env development --test directories

# Test development permissions
./scripts/tests/test-auth.sh --env development --test permissions

# Test configuration loading
./scripts/tests/test-auth.sh --env development --test config
```

#### Production Mode
```bash
# Test production directory structure
sudo ./scripts/tests/test-auth.sh --env production --test directories

# Test production permissions
sudo ./scripts/tests/test-auth.sh --env production --test permissions

# Test configuration loading
sudo ./scripts/tests/test-auth.sh --env production --test config
```

### 2. Authentication Flow Tests

The standalone server (`node dist/esm/start.js`) needs `JWT_SECRET`, `AUTH_ORIGINS` and
`API_KEYS`, and every `/auth/nostr` request must send `X-API-Key` with one of the `API_KEYS`
values. Without `API_KEYS` every `/auth/nostr` request returns 401.

#### Request Challenge
```bash
curl http://localhost:3002/auth/nostr/challenge/<64-hex-pubkey> \
  -H "X-API-Key: <one of API_KEYS>"

# Expected Response:
# { "challenge": "nostr-auth: <payload>.<mac>" }
```

#### Verify Challenge Response
Sign a kind 22242 event with the user's key, with tags `["challenge", <challenge>]` and
`["relay", <one of AUTH_ORIGINS>]`, then post it:

```bash
curl -X POST http://localhost:3002/auth/nostr/verify \
  -H "Content-Type: application/json" \
  -H "X-API-Key: <one of API_KEYS>" \
  -d '{ "event": { "kind": 22242, "created_at": 1234567890, "content": "", "tags": [["challenge", "nostr-auth: ..."], ["relay", "http://localhost:3000"]], "pubkey": "<64-hex-pubkey>", "id": "...", "sig": "..." } }'

# Expected Response:
# { "success": true, "pubkey": "<64-hex-pubkey>", "token": "<jwt>" }
# A reused challenge, a wrong origin or a bad signature returns 401 with { "success": false, "error": "..." }.
```

### 3. Key Management Tests

```bash
./scripts/tests/test-auth.sh --env development --test keys
```

### 4. Logging Tests

The library logs nothing by default and never writes log files; the standalone server logs
to the console. The script still checks that `LOG_DIR` is writable for deployments that
redirect output there:

```bash
./scripts/tests/test-auth.sh --env development --test logging
```

## Automated Test Suite

Run the complete test suite:

```bash
npm test
```

## Test Coverage

Generate and view test coverage report:

```bash
# Generate coverage report
npm run test:coverage

# View coverage report
open coverage/index.html
```
