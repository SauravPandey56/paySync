# PaySync

**Every Payment. Always in Sync.**

PaySync is a payment operations and reconciliation platform for businesses that process payments through one or more payment gateways. It helps engineering, finance and operations teams receive gateway events reliably, deliver normalized payment updates to their own systems, and reconcile orders, payments, refunds and settlement records.

> **PaySync is not a payment gateway, payment processor, wallet or bank.** It does not collect or move customer funds. It connects to payment gateways a business already uses and helps keep payment data and internal records consistent.

<p align="center">
  <img src="screenshots/homepage.jpeg" alt="PaySync workspace overview dashboard" width="100%" />
</p>

<p align="center"><strong>Webhook reliability · Payment visibility · Financial reconciliation</strong></p>

---

## Contents

- [Why PaySync exists](#why-paysync-exists)
- [What PaySync does](#what-paysync-does)
- [Core concepts](#core-concepts)
- [How PaySync works](#how-paysync-works)
- [Gateway support and verification status](#gateway-support-and-verification-status)
- [Product capabilities](#product-capabilities)
- [Architecture](#architecture)
- [Repository structure](#repository-structure)
- [Technology stack](#technology-stack)
- [Getting started](#getting-started)
- [Environment configuration](#environment-configuration)
- [Database and migrations](#database-and-migrations)
- [API reference](#api-reference)
- [Testing and quality checks](#testing-and-quality-checks)
- [Security and operational considerations](#security-and-operational-considerations)
- [Deployment](#deployment)
- [Known limitations and verification status](#known-limitations-and-verification-status)
- [Contributing](#contributing)
- [License](#license)

## Why PaySync exists

A payment can succeed at a gateway while the merchant's application still has an incomplete or incorrect view of that payment. Payment gateways and merchant systems are separate services communicating over networks that can fail.

Common situations include:

1. **Missed webhook:** A customer is charged, but the merchant's server is unavailable when the gateway sends its notification. The merchant's order can remain pending even though the payment succeeded.
2. **Duplicate webhook:** A gateway retries an event or delivers it more than once. If the merchant processes every delivery as a new event, it may create duplicate orders, invoices, fulfilment actions or notifications.
3. **Refund mismatch:** A refund is partial, delayed or represented differently in the gateway and merchant systems. The records no longer agree.
4. **Settlement mismatch:** The amount paid into the merchant's bank account can differ from gross sales because of refunds, gateway fees, taxes, chargebacks, adjustments or settlement timing.
5. **Multiple-gateway complexity:** Each provider uses its own event format, authentication mechanism, API conventions and settlement-report structure.

PaySync provides a shared operational layer for these workflows. It does not replace a gateway or the merchant's order-management system; it connects their records and makes failures and differences easier to investigate.

## What PaySync does

PaySync has two connected responsibilities.

### 1. Webhook operations

PaySync receives a gateway webhook, verifies it through the provider adapter where supported, durably records the event and schedules asynchronous processing. It then delivers a normalized event to configured merchant endpoints with a PaySync signature, attempt history and retry handling.

### 2. Payment reconciliation

PaySync brings together merchant orders, gateway payments, refunds and settlement data. Reconciliation runs compare records using available identifiers and report conditions such as missing records, amount or currency differences, refund differences, fee differences and settlement mismatches.

## Core concepts

| Term | Meaning in PaySync |
|---|---|
| **Gateway** | The payment provider that processed a customer's payment, such as Razorpay or Stripe. |
| **Workspace / tenant** | An isolated business account in PaySync. Workspace data and permissions are scoped to that tenant. |
| **Store** | A business store or application context inside a workspace. Orders are associated with a store. |
| **Gateway connection** | A configured connection between a workspace/store and a payment gateway, including its mode and encrypted credentials. |
| **Webhook event** | A notification sent by a gateway about a payment, refund, settlement or another event. |
| **Webhook endpoint** | A merchant-owned URL to which PaySync sends normalized events. |
| **Delivery attempt** | One outbound HTTP attempt made by PaySync to deliver an event to a merchant endpoint. |
| **Dead letter** | An event or delivery that has reached a terminal failure state and needs investigation or an explicit replay/discard decision. |
| **Order** | The merchant's own record of what a customer was expected to pay for. |
| **Settlement** | A gateway payout record describing funds settled or expected to be settled to the merchant. |
| **Reconciliation** | A comparison of merchant records with gateway payment, refund and settlement records. |

## How PaySync works

### A. Gateway webhook ingestion

1. A workspace configures a gateway connection and uses its generated PaySync ingest URL in the gateway dashboard.
2. The gateway sends an event to PaySync.
3. PaySync reads the raw request body and verifies the event using that provider's adapter and configured credentials.
4. PaySync normalizes the provider-specific payload into its internal event model.
5. The event and its processing-job record are committed to PostgreSQL in a database transaction.
6. Only after the durable write succeeds does PaySync acknowledge the gateway.
7. The worker processes the event asynchronously, updates payment/refund/settlement records and creates outbound deliveries for matching endpoints.

The durable database write matters: PaySync should not acknowledge an event that it has not safely recorded.

### B. Merchant webhook delivery

1. The worker finds pending deliveries through the PostgreSQL outbox and BullMQ.
2. It sends the normalized event to the merchant's configured endpoint.
3. The request includes PaySync delivery metadata and a signature the merchant can verify.
4. The response, duration and failure classification are recorded.
5. Retryable failures are scheduled for another attempt. Circuit-breaker and destination-safety checks help prevent unsafe or excessive requests.
6. Deliveries that cannot be completed move to a dead-letter state. Authorized users can inspect the history and perform an audited replay or discard action.

Delivery is **at least once**, not exactly once. Merchant endpoints should store and deduplicate the PaySync event ID (and/or delivery ID) before performing a non-idempotent business action.

### C. Reconciliation

1. Import the merchant's orders and, where needed, gateway payment, refund and settlement records.
2. PaySync can also retrieve supported records from gateway APIs.
3. A user starts a reconciliation run or configures a daily, weekly or monthly schedule.
4. The reconciliation engine compares records using transaction and provider references where available.
5. It records matched items and exceptions for review.
6. A user can inspect, annotate and resolve review items, then export the run's results.

<p align="center">
  <img src="screenshots/reconciliation-run.jpeg" alt="PaySync reconciliation results" width="100%" />
</p>

**Matching principle:** PaySync must not infer that two transactions are the same merely because their amounts match. Identifiers and other reliable references establish a match. Amounts, currency, status, refunds, fees and settlement values are then checked for differences.

## Gateway support and verification status

The codebase contains gateway adapters for all seven providers below. Adapter implementation and fixture-based tests do **not** prove that a provider connection has been verified against a real sandbox or production account.

| Provider | Webhook adapter | API sync implemented in the current adapter | Important qualification |
|---|---|---|---|
| Razorpay | Yes | Settlements | The current adapter does not list payment or refund API sync. |
| Stripe | Yes | Settlements | The current adapter does not list payment or refund API sync. |
| Cashfree | Yes | Payments, refunds, settlements | API access depends on credentials and provider-account permissions. |
| PayPal | Yes | Payments, refunds | Settlement import is file-based in the current implementation. |
| PayU | Yes | Refunds and settlements | Refund sync is limited to settled refunds; the adapter does not accept an unsigned refund callback as an authenticated webhook. |
| PhonePe | Yes | No API sync currently listed | The adapter declares that it does not verify a body signature. See the security note below. |
| Adyen | Yes | Settlement reports | Settlement report retrieval depends on provider report availability and configured report credentials. |

### Provider-specific security qualifications

- **PhonePe:** The current adapter declares `signsBody: false`. Do not treat an unsigned callback as cryptographically authenticated. Confirm the provider's current recommended verification method and your integration configuration before enabling a production connection.
- **PayU:** The current adapter does not authenticate refund callbacks as signed webhooks. Refund synchronization is through the supported API flow once refunds are settled.
- **Adyen:** Settlement report retrieval depends on provider report availability and configured report credentials.

### Verification status

The gateway adapter source is present and automated fixtures cover provider payload handling. Repository code inspection does not establish that all seven adapters have been exercised against real provider sandbox accounts. Mark a provider as sandbox-verified only after a documented end-to-end test with that provider's official sandbox credentials. Production verification requires a separate, controlled validation.

## Product capabilities

The following capabilities are represented in the current source tree and application modules. Availability can still depend on workspace permissions, configuration and provider capabilities.

### Webhook operations

- Gateway-specific webhook adapters and normalized event models.
- Raw-body signature verification where supported by the provider.
- Duplicate detection using provider event identifiers and signed-body hashes.
- Durable event storage and a processing outbox.
- Event processing and payment-ledger updates.
- Multiple merchant endpoints with event-type filters.
- Signed outbound webhook requests.
- Delivery attempt history and response diagnostics.
- Retry scheduling, circuit-breaker handling and dead-letter review.
- Event and delivery replay with an audit history.

<p align="center">
  <img src="screenshots/webhook-event-details.jpeg" alt="PaySync event details and processing history" width="100%" />
</p>

<p align="center">
  <img src="screenshots/dead-letter-queue.jpeg" alt="PaySync dead-letter queue" width="100%" />
</p>

### Product screenshots

The following screenshots are taken from the PaySync product walkthrough. They show the interface and demo workspace at the time the walkthrough was captured; figures and records shown are illustrative demo data, not production customer data.

<p align="center"><img src="screenshots/merchant-dashboard.jpeg" alt="Merchant dashboard overview" width="100%" /></p>
<p align="center"><em>Merchant dashboard — event activity, delivery outcomes and reconciliation summary.</em></p>

<p align="center"><img src="screenshots/payment-details.jpeg" alt="Payment detail and financial breakdown" width="100%" /></p>
<p align="center"><em>Payment detail — amount, gateway, order reference, fees, taxes, refunds and change history.</em></p>

<p align="center"><img src="screenshots/connect-gateway.jpeg" alt="Connect a payment gateway" width="100%" /></p>
<p align="center"><em>Gateway connection — choose a provider, environment, store and credentials.</em></p>

<p align="center"><img src="screenshots/admin-dashboard.jpeg" alt="PaySync platform admin dashboard" width="100%" /></p>
<p align="center"><em>Platform administration — operational overview and items requiring attention.</em></p>

<p align="center"><img src="screenshots/system-health.jpeg" alt="System health and queue status" width="100%" /></p>
<p align="center"><em>System health — services, queues, worker status and scheduled reconciliation.</em></p>

#### Mobile experience

The walkthrough also includes mobile layouts at a 390 px viewport.

<p align="center">
  <img src="screenshots/mobile-homepage.jpeg" alt="PaySync mobile homepage" width="18%" />
  <img src="screenshots/mobile-sign-in.jpeg" alt="PaySync mobile sign in" width="18%" />
  <img src="screenshots/mobile-overview.jpeg" alt="PaySync mobile overview" width="18%" />
  <img src="screenshots/mobile-payments.jpeg" alt="PaySync mobile payments" width="18%" />
  <img src="screenshots/mobile-reconciliation.jpeg" alt="PaySync mobile reconciliation" width="18%" />
</p>

<p align="center">
  <img src="screenshots/mobile-connect-gateway.jpeg" alt="PaySync mobile gateway connection" width="18%" />
  <img src="screenshots/mobile-plan-billing.jpeg" alt="PaySync mobile plan and billing" width="18%" />
  <img src="screenshots/mobile-admin-dashboard.jpeg" alt="PaySync mobile admin dashboard" width="18%" />
  <img src="screenshots/mobile-admin-workspaces.jpeg" alt="PaySync mobile admin workspaces" width="18%" />
  <img src="screenshots/mobile-system-health.jpeg" alt="PaySync mobile system health" width="18%" />
</p>

### Payments and financial records

- Canonical payment, refund and settlement records.
- Store-scoped merchant orders.
- Payment, refund and settlement imports.
- Reconciliation runs, schedules and review states.
- CSV exports of reconciliation results.
- Append-only financial change history.

### Imports and merchant orders

The reconciliation module exposes an import-template route and an import workflow for orders, payments, refunds and settlements. A workspace can also submit its own orders through the orders API.

Import requirements and supported columns are defined by the implementation. Use the API's import template rather than assuming arbitrary spreadsheet headings will be recognized. File parsing has application-level size and row limits.

### Workspaces and access

- Workspace membership and invitations.
- Roles: `OWNER`, `ADMIN`, `DEVELOPER` and `VIEWER`.
- Store management.
- Workspace-scoped API keys and scopes.
- Gateway connections and credential validation where implemented.
- Webhook endpoints and notification settings.
- Workspace audit activity.

### Reconciliation schedules

The database model supports daily, weekly and monthly schedules, workspace timezone, run windows, run status and schedule-linked runs. Scheduled execution is performed by the worker process.

### Plan limits configured in code

The current plan definitions are centralized in `packages/core/src/plans.ts`. The values below are product limits, not subscription prices.

| Limit | Free | Starter | Growth | Business |
|---|---:|---:|---:|---:|
| Events per month | 5,000 | 50,000 | 500,000 | 5,000,000 |
| Gateway connections | 2 | 3 | 10 | 50 |
| Webhook destinations | 1 | 5 | 20 | 100 |
| Workspace members | 2 | 5 | 20 | 100 |
| Stores | 1 | 3 | 10 | 50 |
| Payload retention | 7 days | 30 days | 90 days | 365 days |
| Gateway API sync entitlement | No | No | Yes | Yes |

The API enforces plan limits. Displayed subscription prices and payment-provider plan IDs are configured separately through environment variables and billing-provider setup.

## Architecture

PaySync is organized as a **modular monolith with separate web, API and worker processes**. This keeps business logic in shared packages without introducing unnecessary service-to-service boundaries.

```mermaid
flowchart TB
    subgraph Providers["External payment providers"]
        GW["Razorpay · Stripe · Cashfree<br/>PayPal · PayU · PhonePe · Adyen"]
    end
    subgraph PaySync["PaySync"]
        API["Express API<br/>Webhook ingestion and REST API"]
        DB[("PostgreSQL<br/>Source of truth")]
        OUTBOX["Transactional outbox<br/>ProcessingJob"]
        RELAY["Worker outbox relay"]
        REDIS[("Redis<br/>BullMQ queues")]
        WORKER["Background worker<br/>Event processing · delivery<br/>sync · reconciliation · notifications"]
        WEB["Next.js web application"]
    end
    MERCHANT["Merchant application<br/>Configured webhook endpoints"]
    FINANCE["Finance / operations<br/>CSV and Excel imports"]
    GW -->|"Provider webhooks"| API
    API -->|"Persist event + job transactionally"| DB
    DB --> OUTBOX
    OUTBOX --> RELAY
    RELAY --> REDIS
    REDIS --> WORKER
    WORKER --> DB
    WORKER -->|"Signed normalized events"| MERCHANT
    FINANCE -->|"Orders, payments, refunds, settlements"| WEB
    WEB <-->|"Authenticated API requests"| API
```

### Important architectural decisions

**PostgreSQL is the source of truth.** It stores tenants, gateway connections, webhook events, delivery state, payments, refunds, settlements, orders and reconciliation history.

**Redis is a job transport, not the financial ledger.** BullMQ schedules asynchronous work. The worker relays jobs from the PostgreSQL outbox, so a Redis outage does not erase the durable record of work waiting to be dispatched.

**Transactional outbox.** An event and the database record that schedules its processing are written in the same transaction. This avoids acknowledging an event after storing it but before recording that it needs processing.

**At-least-once processing.** A crash can cause a job to be delivered to a queue more than once. Event state, uniqueness constraints and conditional database updates make repeated processing safe. This is not a claim of exactly-once delivery.

**Shared domain logic.** Gateway adapters, normalization, money handling, retry policies, imports, reconciliation and permission definitions live in `packages/core`.

**Tenant isolation.** Workspace-owned resources carry tenant identifiers and are accessed through authenticated, tenant-scoped API operations. API authorization is enforced server-side.

## Repository structure

```text
paysync/
├── apps/
│   ├── web/                 # Next.js dashboard and web interface
│   ├── api/                 # Express API, auth, gateway ingestion and REST routes
│   └── worker/              # Background processing, retries and scheduled jobs
├── packages/
│   ├── core/                # Shared domain logic and gateway adapters
│   └── database/            # Prisma schema, migrations and database client
├── scripts/
│   └── demo.ts              # Local demo data setup
├── tests/
│   ├── e2e/                 # Browser end-to-end tests
│   ├── integration/         # Integration tests
│   ├── load/                # Load-test runner
│   └── sandbox/             # Provider sandbox tests
├── deploy/                  # Deployment and operational scripts/configuration
├── .github/workflows/       # GitHub Actions CI
├── Dockerfile               # Multi-target production images
├── docker-compose.yml       # Local PostgreSQL, Redis and Mailpit
├── docker-compose.prod.yml  # Full production Compose stack
├── pnpm-workspace.yaml
├── package.json
└── README.md
```

### Application responsibilities

| Component | Responsibility |
|---|---|
| `apps/web` | Dashboard, workspace workflows and browser interface. |
| `apps/api` | Authentication, authorization, REST API, provider webhook ingestion, admin routes and OpenAPI generation. |
| `apps/worker` | Event processing, outbound delivery, retries, outbox relay, synchronization, reconciliation execution and notifications. |
| `packages/core` | Provider adapters, normalized events, money and ledger logic, imports, reconciliation, signing, retries, scheduling and shared rules. |
| `packages/database` | Prisma schema, migrations, generated client and PostgreSQL access. |

## Technology stack

| Layer | Technologies |
|---|---|
| Language | TypeScript |
| Web application | Next.js 16, React 19 |
| Styling and UI | Tailwind CSS 4, Lucide |
| Visualization | Recharts, Three.js |
| API | Node.js, Express 5, Zod |
| Database | PostgreSQL 16, Prisma 7, `pg` adapter |
| Background jobs | Redis 7, BullMQ 6, ioredis |
| Authentication/security libraries | Argon2, OTPAuth, Helmet, Express Rate Limit |
| Validation and contracts | Zod, generated OpenAPI 3.1 document |
| Testing | Vitest, Playwright, axe-core |
| Load testing | k6 |
| Local infrastructure | Docker Compose, Mailpit |
| CI | GitHub Actions |

## Getting started

This section starts a **local development environment**. It does not deploy PaySync to the public internet or connect real payment gateway accounts.

### Prerequisites

| Tool | Requirement | Purpose |
|---|---|---|
| Node.js | `>=22.12` (Node 24 is used in CI and Docker) | Runs the applications and tooling. |
| pnpm | `12.29.0` | Installs and manages the workspace packages. |
| Docker Desktop / Docker Engine | Current version with Compose support | Runs local PostgreSQL, Redis and Mailpit. |
| Git | Current version | Clones and manages the source repository. |

Verify the tools:

```bash
node --version
pnpm --version
docker --version
docker compose version
```

### 1. Clone the repository

```bash
git clone https://github.com/SauravPandey56/paySync.git
cd paySync
```

### 2. Install dependencies

```bash
pnpm install
```

The root `package.json` pins the package-manager version through its `packageManager` field. Use pnpm rather than running `npm install` in the repository root.

### 3. Create the local environment file

On macOS/Linux:

```bash
cp .env.example .env
```

On Windows Command Prompt:

```cmd
copy .env.example .env
```

Open `.env` and set fresh local-development values for the required secrets:

- `ENCRYPTION_KEY`
- `PASSWORD_PEPPER`
- `ADMIN_PANEL_PATH`

Generate independent 32-byte Base64 values for the encryption key and password pepper:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Run the command separately for each value. Do not reuse the same secret. Never paste production secrets into issues, chat, screenshots or source control.

Choose an admin path that satisfies the validation rules in `.env.example`. It is a route prefix, not a replacement for authentication.

### 4. Start local infrastructure

```bash
docker compose up -d
```

This starts:

| Service | Local address | Purpose |
|---|---|---|
| PostgreSQL | `127.0.0.1:5455` | Primary application database. |
| Redis | `127.0.0.1:6395` | BullMQ queues and job scheduling. |
| Mailpit SMTP | `127.0.0.1:1035` | Captures application email locally. |
| Mailpit UI | http://127.0.0.1:8035 | View captured emails in a browser. |

Check service health:

```bash
docker compose ps
```

Wait until PostgreSQL and Redis report healthy before starting the API and worker.

> The Compose file creates named volumes for local development data. Do not use `docker compose down -v` unless you intentionally want to delete those local database and Redis volumes.

### 5. Build shared packages and generate the Prisma client

```bash
pnpm --filter "./packages/*" build
```

This builds the shared packages. The database package build also generates the Prisma client.

### 6. Apply database migrations

```bash
pnpm db:deploy
```

This applies migrations already present in the repository. For schema development, the database package also exposes `migrate:dev` through the root `db:migrate` script.

### 7. Start the applications

```bash
pnpm dev
```

The root development script builds the shared packages and starts the app processes in parallel.

| Application | Default local address |
|---|---|
| Web dashboard | http://localhost:3100 |
| API | http://localhost:4100 |
| API health | http://localhost:4100/healthz |
| API readiness | http://localhost:4100/readyz |
| OpenAPI JSON | http://localhost:4100/api/v1/openapi.json |
| Mailpit | http://localhost:8035 |

The web app, API and worker are separate processes. Keep the terminal running while developing. If a port is already in use, stop the process holding it or update the corresponding local configuration before starting another copy.

### 8. Create the first administrator

In a separate terminal at the repository root:

```bash
pnpm admin:create --username <your-admin-username>
```

The CLI prompts for the password and provisions the initial admin account. Follow its terminal output for authenticator setup and recovery information. Store recovery material securely; do not commit or share it.

Open the admin console using the `ADMIN_PANEL_PATH` value configured in `.env`.

### 9. Load local demo data (optional)

```bash
pnpm demo
```

This script populates a local demo workspace for exploring the interface. Demo records are not production data and must not be presented as real customer transactions.

## Environment configuration

The authoritative list of environment variables and safe placeholders is [`.env.example`](.env.example). Keep secrets in `.env` locally and in the deployment environment's secret store in production.

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Runtime mode (`development` or `production`). |
| `DATABASE_URL` | Application database connection. |
| `MIGRATE_DATABASE_URL` | Production migration/owner connection, when using the production Compose stack. |
| `BACKUP_DATABASE_URL` | Restricted connection used by the backup process. |
| `REDIS_URL` | Redis connection for BullMQ. |
| `APP_URL` | Canonical dashboard origin. |
| `INGEST_URL` | Public base URL used for gateway webhook ingestion. |
| `API_ORIGIN` | URL the web server uses to reach the API. |
| `ENCRYPTION_KEY` | Key used to encrypt stored gateway and endpoint secrets when no KMS wrapper is configured. |
| `ENCRYPTION_KEYS_PREVIOUS` | Previous encryption keys retained during key rotation. |
| `PASSWORD_PEPPER` | Server-side pepper used in password hashing. |
| `PASSWORD_PEPPERS_PREVIOUS` | Previous peppers retained during a controlled rotation. |
| `ADMIN_PANEL_PATH` | Configured admin console route prefix. |
| `SMTP_URL` / `EMAIL_FROM` | Outbound email configuration. |
| `KMS_PROVIDER` / `KMS_KEY_ID` | Optional external key-management configuration. |
| `SENTRY_DSN` | Optional error monitoring. |
| Billing variables | Optional Stripe or Razorpay subscription billing configuration. |

Do not copy local demo credentials into production. Use unique, randomly generated secrets for every environment.

## Database and migrations

PaySync uses PostgreSQL with Prisma. The Prisma schema is at `packages/database/prisma/schema.prisma`; migration history is stored in `packages/database/prisma/migrations/`.

### Important data-model areas

| Area | Main records |
|---|---|
| Identity and tenancy | `User`, `Session`, `Tenant`, `Membership`, `Invitation`, `Store` |
| Gateway connectivity | `GatewayConnection` |
| Webhook ingestion | `WebhookEvent`, `ProcessingJob` |
| Outbound delivery | `WebhookEndpoint`, `EventDelivery`, `DeliveryAttempt`, `DeadLetterEvent`, `ReplayHistory` |
| Financial ledger | `Payment`, `Refund`, `Settlement`, `SettlementItem`, `InternalOrder`, `FinancialRecord` |
| Reconciliation | `ImportBatch`, `ReconciliationRun`, `ReconciliationItem`, `ReconciliationSchedule` |
| Workspace access | `ApiKey`, membership roles and audit records |

### Money representation

Monetary columns ending in `Minor` are stored as integer minor units (for example, paise for INR). Currency is stored separately using a three-character currency code. This avoids binary floating-point arithmetic for financial values.

### Migration commands

```bash
# Create/apply a development migration
pnpm db:migrate

# Apply committed migrations
pnpm db:deploy
```

In production, use the dedicated migration process in `docker-compose.prod.yml`. Do not run ad-hoc schema changes against a production database.

## API reference

The API is versioned under `/api/v1`. The application generates an OpenAPI 3.1 document from its route definitions at `GET /api/v1/openapi.json`.

Open the local URL after starting the API: http://localhost:4100/api/v1/openapi.json

The OpenAPI document describes public and authenticated workspace routes. Admin routes are intentionally excluded from the public API document.

### API conventions

- JSON request and response bodies are used for the versioned API.
- Request parameters, query strings and bodies are validated with Zod.
- Workspace endpoints require a valid session or scoped API key and the appropriate permission.
- List endpoints use cursor pagination with a maximum page size of 100.
- Monetary fields with the `Minor` suffix represent integer minor units.
- API errors use a structured error object.
- The API exposes `/healthz` for process health and `/readyz` for dependency/readiness information.

### Order ingestion

The reconciliation module includes a workspace-authorized order-creation route: `POST /api/v1/orders`.

Use the generated OpenAPI document for the exact request schema, required fields, authentication method and response format for the checked-out version. Do not assume a sample payload from an older build is still current.

## Testing and quality checks

Run commands from the repository root.

| Command | What it runs | Notes |
|---|---|---|
| `pnpm typecheck` | TypeScript checks across packages and applications | Builds shared packages first. |
| `pnpm lint` | ESLint across the repository | Does not run tests. |
| `pnpm test` | Vitest unit test project | Fast local test suite. |
| `pnpm test:integration` | Vitest integration project | Requires PostgreSQL and Redis configuration. |
| `pnpm test:e2e` | Builds the app and runs Playwright | Requires browser installation and test infrastructure. |
| `pnpm test:sandbox` | Provider sandbox test project | Reads `.env.sandbox`; tests without configured provider credentials may be skipped. |
| `pnpm test:load <rate> <seconds>` | Load-test runner | Requires k6 and a configured test target. |

Install Playwright's Chromium browser when needed:

```bash
pnpm exec playwright install chromium
```

The GitHub Actions workflow at `.github/workflows/ci.yml` runs type checking, linting, unit tests, integration tests, browser E2E tests, dependency audit and Docker image builds.

A passing local or CI test suite is not equivalent to a provider sandbox certification, independent security assessment or production-readiness review.

## Security and operational considerations

PaySync processes payment-related information and credentials. Deployments must protect both the application and its external integrations.

### Authentication and authorization

- Password hashing uses Argon2id with a server-side pepper.
- Sessions are represented by stored token hashes.
- Login throttling and account lockout controls are present in the authentication flow.
- Workspace roles include `OWNER`, `ADMIN`, `DEVELOPER` and `VIEWER`.
- API routes check permissions on the server; hiding a button in the UI is not an authorization boundary.
- Admin console access is separate from ordinary workspace access.

### Credential storage and rotation

- Gateway credentials and webhook endpoint secrets are stored encrypted, not as plaintext dashboard values.
- The encryption implementation uses authenticated encryption (AES-256-GCM).
- Encryption key identifiers and previous-key configuration support controlled rotation.
- Optional KMS integrations are represented in the codebase; configure and validate the selected provider before relying on it operationally.
- The password pepper is distinct from the encryption key. Losing it can require account password resets.

### Webhook destination safety

Merchant-configured webhook URLs are an outbound network security boundary. PaySync includes destination validation intended to block private, loopback, link-local and other unsafe address ranges, and to guard outbound requests against unsafe redirects and DNS-related issues. Keep private destinations disabled in production.

### Event authenticity

Provider authentication differs. Some adapters verify a signature over the raw body; a provider that does not sign its payload cannot provide the same cryptographic authenticity guarantee. Review the provider-specific qualifications above before enabling a connection.

### Production security checklist

Before exposing a deployment to real merchants:

- Generate new production secrets and store them in a protected secret manager.
- Use HTTPS for the dashboard, API and merchant endpoints.
- Configure trusted proxy hops to match the actual reverse-proxy topology.
- Configure a real SMTP provider and verify email delivery.
- Configure off-host encrypted backups and rehearse restore procedures.
- Restrict database and Redis network access.
- Validate each gateway integration in its official sandbox.
- Test tenant isolation, access controls, webhook destination protections and key rotation.
- Arrange an independent security assessment.
- Monitor logs, queue health, failed deliveries and backup results.
- Document incident response and secret-revocation procedures.

This checklist is guidance for operating the software; it is not a certification that a particular deployment is secure.

## Deployment

The repository includes a multi-target `Dockerfile`, a production Compose configuration (`docker-compose.prod.yml`) and deployment resources under `deploy/`.

The production Compose file defines separate web, API, worker, migration, backup, PostgreSQL, Redis and Caddy services. It uses isolated internal data networking and publishes the reverse proxy rather than the database and queue.

The production Compose file requires a dedicated `.env.production` with deployment-specific values. The Compose file itself lists required variables; review it and the deployment scripts before use. Do not use the local development `.env` as a production configuration.

**Deployment is not complete merely because containers build.** Confirm domain/DNS, TLS, database initialization, SMTP, backups, restore, secrets, provider sandbox tests, monitoring and operational access before accepting real traffic.

## Known limitations and verification status

The following distinctions are important for anyone evaluating or deploying the repository:

- Gateway adapter code and fixture tests exist for the seven listed providers, but real sandbox verification is not established by this repository inspection.
- Delivery semantics are at least once. A merchant endpoint must implement idempotency.
- Provider webhook authenticity differs; PhonePe's current adapter does not declare body signing, and PayU refund callbacks are not accepted as signed webhooks.
- API synchronization is provider-specific; use the capability table rather than assuming every provider supports the same data retrieval features.
- The AWS KMS adapter must be validated against a real AWS KMS account and key policy before production use. An emulator is not a substitute for that validation.
- Real SMTP delivery and production DNS/TLS configuration must be supplied by the operator.
- CI configuration exists, but a green workflow run must be checked on GitHub for the commit being deployed.
- No independent security assessment is implied by the presence of security controls or automated tests.
- Capacity and latency depend on the deployment environment. Do not treat local load-test numbers as production-capacity guarantees.

## Contributing

Contributions are welcome, especially around provider-adapter correctness, reconciliation edge cases, test coverage, documentation clarity and operational resilience.

Before opening a pull request:

1. Create a focused branch for the change.
2. Keep provider-specific behaviour inside the relevant adapter where possible.
3. Preserve tenant-scoped access and permission checks.
4. Add or update unit and integration tests.
5. Run the relevant checks:

   ```bash
   pnpm typecheck
   pnpm lint
   pnpm test
   ```

6. For webhook or financial changes, include tests for duplicates, retries, malformed input, currency handling and failure recovery as appropriate.
7. Never include real API credentials, encryption keys, password peppers, recovery codes, customer payment data or production database URLs in a commit.

For gateway-related contributions, clearly label fixture-tested, sandbox-tested and production-tested behaviour separately.

## License

No license file was present at the repository root when this README was prepared. Unless a license is added, do not assume that the source is available for unrestricted reuse, redistribution or commercial use.

---

<p align="center">
  <strong>PaySync — Every Payment. Always in Sync.</strong><br />
  <sub>Designed and engineered by Saurav Pandey.</sub>
</p>
