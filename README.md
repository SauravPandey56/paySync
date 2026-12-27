# PaySync

**Every Payment. Always in Sync.**

PaySync sits between payment gateways and your application. It stores every webhook before answering the gateway, delivers it to your servers with retries, and compares orders, payments and settlements to explain each difference.

![Overview](apps/web/public/product/overview.png)

## The problem

- Your server is down for a minute, the gateway's webhook is lost, and a paid order stays "pending".
- Gateways send the same event twice, and an order ships twice.
- The bank payout does not equal the day's sales, and nobody can say why.
- Each gateway has its own signature, event names and amounts.

## Features

- **Ingestion** for Razorpay, Stripe, Cashfree, PayPal, PayU, PhonePe and Adyen: signature check on the raw body, storage, then acknowledgement
- **Deduplication** in PostgreSQL, by gateway event ID and by body
- **Signed delivery** to any number of destinations, with retries, a circuit breaker, a dead letter queue and audited replay
- **Reconciliation** from Excel, CSV, an orders API, or gateway sync, on a schedule or on request, with a written reason for every difference
- **Workspaces** with four roles, stores, scoped API keys and an audit log
- **Notifications** in the app, by email and to Slack, grouped by incident
- **Plans and billing** through Stripe or Razorpay subscriptions, with limits enforced on the server
- **Admin console** on a private path with its own accounts, two-factor login and audit trail

| Event timeline | Reconciliation |
|---|---|
| ![Event](apps/web/public/product/event.png) | ![Reconciliation](apps/web/public/product/reconciliation.png) |

Screenshots show the local demo workspace (`pnpm demo`), not customer data.

## Gateway support

Every adapter is implemented and tested with fixtures built from public documentation. **None has been run against a live or sandbox gateway account yet**, so treat live integration as unverified until you complete [sandbox-testing.md](docs/sandbox-testing.md) for each.

| Gateway | Payment webhooks | Refund webhooks | Settlement webhooks | Credential check | API sync |
|---|---|---|---|---|---|
| Razorpay | Yes | Yes | Yes | Yes | Payments, refunds, settlements |
| Stripe | Yes | Yes | Yes, payouts | Yes | Payments, refunds, settlements |
| Cashfree | Yes | Yes | Yes | Yes | Payments, refunds, settlements |
| PayPal | Yes | Yes | No | Yes | Payments, refunds |
| PayU | Yes | No | No | No | Refunds once settled, settlements |
| PhonePe | Yes, body not signed by PhonePe | Yes | No | No | No |
| Adyen | Yes | Yes | Report announcements | No | Settlement reports |

"No" means PaySync does not do it, not that the gateway cannot. Import what a gateway does not send or sync from Excel or CSV. The reasons are in [gateway-integrations.md](docs/gateway-integrations.md#api-sync).

## Architecture

A modular monolith: one API process, one worker process, one web app. PostgreSQL is the source of truth; Redis only schedules work.

```mermaid
flowchart LR
  G[Payment gateways] -->|webhook| A[API]
  A -->|event and job in one transaction| P[(PostgreSQL)]
  P -->|outbox relay| W[Worker]
  W <-->|BullMQ| R[(Redis)]
  W -->|signed delivery| M[Your servers]
  W -->|payments, refunds, settlements| P
  F[Excel, CSV, orders API] --> A
  B[Dashboard] --> A
```

**Stack:** TypeScript, Next.js 16, Tailwind 4, Express 5, Zod, Prisma 7, PostgreSQL 16, BullMQ, Redis 7, Vitest, Playwright, k6.

**Webhook lifecycle.** Verify, store, acknowledge, normalize, update the ledger, deliver. See [webhook-lifecycle.md](docs/webhook-lifecycle.md).

**Retries and dead letters.** Up to 8 attempts by default, from 30 seconds, doubling, capped at 6 hours. Failures that a retry cannot fix go straight to the dead letter queue, where someone replays or discards them with a reason.

**Reconciliation.** Records are linked by identifiers, never by amount. See [reconciliation.md](docs/reconciliation.md).

**Database.** Every tenant-owned row carries its tenant, amounts are integers in minor units, and financial and audit history is append-only. See [database-schema.md](docs/database-schema.md).

**Security.** Gateway credentials are encrypted with AES-256-GCM, deliveries are protected against SSRF, and permissions are checked in the API. See [security.md](docs/security.md) and [threat-model.md](docs/threat-model.md). Usability and accessibility: [accessibility-audit.md](docs/accessibility-audit.md). Colours, type and components: [design-system.md](docs/design-system.md).

## Setup

You need Node 22.12 or newer (24 recommended), pnpm 12 and Docker.

```sh
pnpm install
cp .env.example .env        # then set ENCRYPTION_KEY, PASSWORD_PEPPER and ADMIN_PANEL_PATH as described there
docker compose up -d
pnpm --filter "./packages/*" build
pnpm db:deploy
pnpm dev
```

- Dashboard: http://localhost:3100
- API: http://localhost:4100/api/v1, with its OpenAPI document at `/api/v1/openapi.json`
- Emails sent locally: http://localhost:8035

Create the first administrator with `pnpm admin:create --username <name>`. It asks for a password and prints an authenticator link once. The console is at the `ADMIN_PANEL_PATH` you chose.

`pnpm demo` fills a demo workspace on a local database.

## Environment variables

[.env.example](.env.example) lists every variable with a safe placeholder. The API and worker validate them at startup, name anything missing and refuse unsafe production settings. Merchant gateway credentials are not environment variables: each workspace enters its own, and they are stored encrypted.

## Testing

```sh
pnpm typecheck && pnpm lint
pnpm test               # unit
pnpm test:integration   # needs docker compose up
pnpm test:e2e           # builds, then runs Playwright on a throwaway database
pnpm test:sandbox       # real test accounts, with keys in .env.sandbox; skipped without them
pnpm test:load 40 15    # 40 webhooks a second for 15 seconds; needs k6
```

## Deployment

One server with Docker Compose, or managed services. See [deployment.md](docs/deployment.md) and [disaster-recovery.md](docs/disaster-recovery.md).

## Known limitations

- No gateway integration has been tested against a real provider account.
- Delivery is at least once. Your endpoint must ignore an event ID it has already handled.
- PhonePe does not sign the webhook body, and PayU does not sign its refund callback, so PaySync does not accept it.
- Settlements for PayPal and PhonePe come from files.
- Keys can be wrapped by AWS KMS or Vault. The AWS adapter has only been run against an emulator.
- Backups stay on the server until you copy them elsewhere.
- Files are limited to 5,000 rows and 5 MB, and only the first Excel sheet is read.
- Measured only on one development machine: 40 webhooks a second with a 40 ms p95. See [architecture.md](docs/architecture.md#measured-load).

## Roadmap

- Sandbox verification of each gateway, then live verification
- An independent security assessment
- A second factor for dashboard users
- Column mappings remembered per store

---

Designed & Engineered by Saurav Pandey
