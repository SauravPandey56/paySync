import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { TOTP, URI } from "otpauth";
import { E2E } from "./env.js";
import { xlsx } from "./xlsx.js";

/** One merchant's story from sign-up to reconciliation. Each step depends on the one before it. */
test.describe.configure({ mode: "serial" });

const PASSWORD = `e2e-${randomBytes(9).toString("hex")}`;
const EMAIL = `owner-${randomUUID().slice(0, 8)}@example.com`;
const WEBHOOK_SECRET = randomBytes(16).toString("hex");
const ADMIN = { username: "e2e-admin", password: `e2e-${randomBytes(9).toString("hex")}` };

let page: Page;
let webhookUrl = "";
let merchant: Server;
let merchantStatus: (count: number) => number = () => 200;
let received: Array<{ id: string; attempt: string; signature: string; body: { type: string; data: { payment?: { id: string; amountMinor: number } } } }> = [];
let totp: TOTP;

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  page = await browser.newPage();
  merchant = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; }).on("end", () => {
      received.push({ id: String(request.headers["paysync-event-id"]), attempt: String(request.headers["paysync-attempt"]), signature: String(request.headers["paysync-signature"]), body: JSON.parse(raw) });
      response.writeHead(merchantStatus(received.length)).end();
    });
  });
  await new Promise<void>((resolve) => merchant.listen(4556, "127.0.0.1", resolve));
});
test.afterAll(async () => { merchant.closeAllConnections(); merchant.close(); await page.close(); });
test.beforeEach(() => { received = []; });

async function pay(id: string, options: { secret?: string; eventId?: string } = {}) {
  const at = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ entity: "event", event: "payment.captured", created_at: at, payload: { payment: { entity: { id, amount: 129_900, currency: "INR", status: "captured", order_id: null, method: "upi", fee: 3066, tax: 468, notes: { order_ref: `ORD-${id}` }, created_at: at } } } });
  const response = await fetch(webhookUrl, { method: "POST", body, headers: { "content-type": "application/json", "x-razorpay-event-id": options.eventId ?? `evt_${id}`, "x-razorpay-signature": createHmac("sha256", options.secret ?? WEBHOOK_SECRET).update(body).digest("hex") } });
  return response.status;
}
const openEvent = async (id: string) => { await page.goto(`/app/events?q=${id}`); await page.getByRole("link", { name: "payment.captured" }).click(); };

test("the landing page simulates an outage and its recovery", async () => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Every Payment. Always in Sync.");
  await expect(page.getByText("No record yet").first()).toBeVisible();
  await page.getByRole("button", { name: "Bring your server back" }).click();
  await expect(page.getByText("Both records agree")).toBeVisible();
});

test("the hero explains a gateway from the keyboard and can be paused", async () => {
  await page.goto("/");
  const gateway = page.getByRole("list", { name: "Gateways" }).getByRole("button", { name: "Cashfree" });
  await gateway.focus();
  await page.keyboard.press("Enter");
  await expect(gateway).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#gateway-details")).toContainText("HMAC with timestamp");
  await page.keyboard.press("Escape");
  await expect(gateway).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Pause the illustration" }).click();
  await expect(page.getByRole("button", { name: "Play the illustration" })).toBeVisible();
});

test("the hero and the simulator hold still while pointed at or focused, and play the result of an action", async () => {
  await page.goto("/");
  const hero = page.getByRole("group", { name: "How a payment moves through PaySync" });
  const step = hero.locator("[aria-current=step]");
  const holds = async (read: () => Promise<string>) => { await page.waitForTimeout(300); const before = await read(); await page.waitForTimeout(3500); expect(await read()).toBe(before); };
  await hero.getByText("Signature verified").hover();
  await holds(() => step.innerText());
  await page.mouse.move(5, 5);
  const now = await step.innerText();
  await expect(step).not.toHaveText(now);
  await page.getByRole("link", { name: "Explore Platform" }).focus();
  await page.keyboard.press("Tab");
  await expect(hero.getByRole("button", { name: "Razorpay" })).toBeFocused();
  await holds(() => step.innerText());
  await page.keyboard.press("Enter");
  await expect(step).toHaveText("Signature verified");
  await page.keyboard.press("Escape");

  const simulation = page.getByRole("group", { name: "Simulation of a server outage" });
  await expect(simulation.getByRole("heading", { level: 3 })).toHaveCount(3);
  await simulation.getByText("Your gateway").hover();
  await holds(() => simulation.innerText());
  await page.mouse.move(5, 5);
  const shown = await simulation.innerText();
  await expect.poll(() => simulation.innerText()).not.toBe(shown);
});

test("nothing in the hero is cut off on a small laptop, and the phone menu closes after a choice", async () => {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const hint = await page.getByText("Choose a gateway to see how it connects").boundingBox();
  expect(hint!.x + hint!.width).toBeLessThanOrEqual(1280);
  await page.setViewportSize({ width: 375, height: 812 });
  const menu = page.locator("header details");
  await menu.locator("summary").click();
  await menu.getByRole("link", { name: "Security" }).click();
  await expect(menu).not.toHaveAttribute("open");
  await expect(page).toHaveURL(/#security$/);
  await page.setViewportSize(size);
});

test("the footer fits every screen, and each of its links leads somewhere", async () => {
  const size = page.viewportSize()!;
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  for (const width of [320, 375, 768, 1024, 1280, 1366, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await footer.getByText("All rights reserved").scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${width}px`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize(size);
  const hrefs = await footer.getByRole("navigation").getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")!));
  expect(hrefs).toHaveLength(9);
  for (const href of hrefs) {
    if (href.startsWith("#")) await expect(page.locator(href)).toHaveCount(1);
    else expect((await page.request.get(href)).status(), href).toBe(200);
  }
  for (const name of ["LinkedIn", "GitHub"]) {
    await expect(footer.getByRole("link", { name })).toHaveAttribute("target", "_blank");
    await expect(footer.getByRole("link", { name })).toHaveAttribute("rel", "noopener noreferrer");
  }
  await expect(footer.getByRole("link", { name: "Email" })).toHaveAttribute("href", /^mailto:[^@]+@[^@]+$/);
});

test("sends a visitor without a session to sign in", async () => {
  await page.goto("/app/payments");
  await expect(page).toHaveURL(/\/login\?next=/);
});

test("registers", async () => {
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Work email").fill(EMAIL);
  await page.getByLabel("Password").fill("password12345");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator("form").getByText("This password is too easy to guess")).toBeVisible();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Create your workspace" })).toBeVisible();
});

test("signs out and back in", async () => {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").or(page.getByRole("status")).filter({ hasText: /password/i }).first()).toBeVisible();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Create your workspace" })).toBeVisible();
});

test("creates a workspace", async () => {
  await page.getByLabel("Workspace name").fill("Rao Books");
  await page.getByLabel("Timezone").selectOption("Asia/Kolkata");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
});

test("connects a gateway without ever showing the secret again", async () => {
  await page.getByRole("link", { name: "Connect a gateway" }).click();
  await page.getByLabel("Webhook secret").fill(WEBHOOK_SECRET);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  await expect(page.getByTestId("webhook-url")).toBeVisible();
  webhookUrl = (await page.getByTestId("webhook-url").textContent()) ?? "";
  await expect(page.getByText("Stored, hidden")).toBeVisible();
  expect(await page.content()).not.toContain(WEBHOOK_SECRET);
});

test("adds a destination and reveals its signing secret once", async () => {
  await page.goto("/app/destinations");
  await page.getByRole("button", { name: "Add a destination" }).first().click();
  await page.getByLabel("URL").fill("http://127.0.0.1:4556/hooks");
  await page.getByLabel("Attempts before giving up").fill("3");
  await page.getByRole("button", { name: "Add destination" }).click();
  const dialog = page.getByRole("dialog", { name: "Signing secret" });
  await expect(dialog).toContainText("whsec_");
  await dialog.getByRole("button", { name: "I have stored it" }).click();
  await page.reload();
  await expect(page.getByText("http://127.0.0.1:4556/hooks")).toBeVisible();
  expect(await page.content()).not.toContain("whsec_");
});

test("receives, processes and delivers a payment", async () => {
  expect(await pay("pay_first")).toBe(200);
  await openEvent("pay_first");
  await expect(page.getByText("HTTP 200")).toBeVisible();
  expect(received[0]).toMatchObject({ attempt: "1", signature: expect.stringMatching(/^t=\d+,v1=[0-9a-f]{64}$/), body: { type: "payment.captured", data: { payment: { id: "pay_first", amountMinor: 129_900 } } } });
  await page.goto("/app/payments");
  await expect(page.getByRole("row", { name: /pay_first/ })).toContainText("₹1,299.00");
});

test("a screen reader is told what a link, a search and a filter brought", async () => {
  // The tab is named before the session is known, because its name is read first.
  expect(await (await page.request.get("/app/events")).text()).toContain("<title>Events | PaySync</title>");
  await page.goto("/app/events");
  const said = page.getByRole("status").filter({ hasText: /\w/ });
  await page.getByRole("link", { name: "payment.captured" }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await page.getByRole("link", { name: "Events" }).last().click();
  await expect(page.getByRole("heading", { level: 1, name: "Events" })).toBeVisible();
  await expect(said).toHaveCount(0);
  await page.getByRole("searchbox").fill("no-such-payment");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(said).toHaveText("Nothing found");
  // The same words again are only read when they appear in another place.
  const first = await said.elementHandle();
  await page.getByRole("searchbox").fill("nor-this-one");
  await page.getByRole("button", { name: "Search" }).click();
  await expect.poll(() => first!.textContent()).toBe("");
  await expect(said).toHaveText("Nothing found");
  await page.getByRole("searchbox").fill("");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(said).toHaveText(/^Page 1, \d+ rows?$/);
});

test("ignores a repeated event and refuses a forged one", async () => {
  expect(await pay("pay_first")).toBe(200);
  expect(await pay("pay_forged", { secret: "wrong" })).toBe(401);
  await page.goto("/app/events");
  await expect(page.getByRole("row", { name: /pay_first/ })).toHaveCount(1);
  await expect(page.getByText("pay_forged")).toHaveCount(0);
  expect(received).toHaveLength(0);
});

test("retries a failed delivery until it is accepted", async () => {
  merchantStatus = (count) => (count === 1 ? 503 : 200);
  await pay("pay_retry");
  await expect.poll(() => received.map((item) => item.attempt)).toEqual(["1", "2"]);
  expect(new Set(received.map((item) => item.id)).size).toBe(1);
  await openEvent("pay_retry");
  await expect(page.getByText("HTTP 503")).toBeVisible();
  await expect(page.getByText("HTTP 200")).toBeVisible();
});

test("moves an event that keeps failing to the dead letter queue, then replays it", async () => {
  merchantStatus = () => 500;
  await pay("pay_dead");
  await expect.poll(() => received.length).toBe(3);
  const [first] = received;
  await page.goto("/app/dead-letters");
  await expect(page.getByRole("row", { name: /pay_dead/ })).toContainText("Server error");

  merchantStatus = () => 200;
  received = [];
  await page.getByLabel(/Select payment.captured pay_dead/).check();
  await page.getByRole("button", { name: "Replay 1" }).click();
  await page.getByLabel("Reason").fill("Order service is fixed");
  await page.getByRole("dialog").getByRole("button", { name: "Replay" }).click();
  await expect(page.getByText("The queue is empty")).toBeVisible();
  await expect.poll(() => received.map((item) => item.id)).toEqual([first!.id]);
  await page.goto("/app/replays");
  await expect(page.getByRole("row", { name: /Order service is fixed/ })).toContainText("Asha Rao");
});

test("rejects a bad file, then imports a good one", async () => {
  await page.goto("/app/reconciliation/import");
  const day = new Date().toISOString();
  const choose = (csv: string) => page.getByLabel("File", { exact: true }).setInputFiles({ name: "orders.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const header = "order_ref,payment_ref,status,amount,currency,created_at\n";
  await choose(`${header}ORD-pay_first,pay_first,paid,12.999,INR,${day}\n`);
  await page.getByRole("button", { name: "Check file" }).click();
  await expect(page.getByText("1 problem found, nothing imported")).toBeVisible();

  await choose(`${header}ORD-pay_first,pay_first,paid,1299.00,INR,${day}\nORD-pay_retry,pay_retry,paid,1200.00,INR,${day}\nORD-ghost,,paid,10.00,INR,${day}\n`);
  await page.getByRole("button", { name: "Check file" }).click();
  await page.getByRole("button", { name: "Import 3 rows" }).click();
  await expect(page.getByText("Imported 3 rows: 3 new")).toBeVisible();
});

test("imports an Excel file with the shop's own column names", async () => {
  await page.goto("/app/reconciliation/import");
  const day = new Date().toISOString();
  await page.getByLabel("File", { exact: true }).setInputFiles({ name: "shop.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: xlsx([["Order No", "Gateway ID", "status", "Total", "currency", "created_at"], ["ORD-pay_dead", "pay_dead", "paid", 1299.9900000000001, "INR", day]]) });
  await page.getByRole("button", { name: "Check file" }).click();
  await page.getByLabel("Order ref", { exact: true }).selectOption("Order No");
  await page.getByLabel("Amount", { exact: true }).selectOption("Total");
  await page.getByLabel("Payment ref (optional)").selectOption("Gateway ID");
  await page.getByRole("button", { name: "Check file" }).click();
  await page.getByRole("button", { name: "Import 1 row" }).click();
  await expect(page.getByText("Imported 1 row: 1 new")).toBeVisible();
  await expect(page.getByRole("row", { name: /shop\.xlsx/ })).toBeVisible();
});

test("reconciles and explains each difference", async () => {
  await page.goto("/app/reconciliation");
  await page.getByRole("button", { name: "New run" }).first().click();
  await page.getByRole("button", { name: "Start run" }).click();
  await expect(page.getByTestId("match-rate")).toHaveText("25%");
  await expect(page.getByRole("row", { name: /pay_retry/ })).toContainText("The order is for INR 1200.00 but the gateway collected INR 1299.00, INR 99.00 more.");
  await expect(page.getByRole("row", { name: /ORD-ghost/ })).toContainText("Missing gateway record");
  await expect(page.getByRole("row", { name: /pay_dead/ })).toContainText("INR 1299.99 but the gateway collected INR 1299.00");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export this view" }).click();
  expect((await download).suggestedFilename()).toMatch(/^paysync-reconciliation-.*\.csv$/);
});

test("reconciles on a schedule", async () => {
  await page.goto("/app/reconciliation");
  await page.getByRole("button", { name: "New schedule" }).click();
  await page.getByLabel("Repeat").selectOption("WEEKLY");
  await page.getByLabel("Day of the week").selectOption("Friday");
  await page.getByLabel("Time").fill("07:15");
  await page.getByRole("button", { name: "Create schedule" }).click();
  await expect(page.getByText("Every Friday at 07:15")).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Run now" }).click();
  await expect(page.getByRole("heading", { name: "Result", exact: true })).toBeVisible();
});

test("revokes gateway credentials at once and takes new ones", async () => {
  await page.goto("/app/gateways");
  await page.getByRole("link", { name: /Razorpay/ }).first().click();
  await page.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke credentials" }).click();
  await expect(page.getByText("The credentials were revoked.")).toBeVisible();
  expect(await pay("pay_revoked")).toBe(403);
  await page.getByRole("button", { name: "Enter credentials" }).click();
  await page.getByRole("dialog").getByLabel("Webhook secret").fill(`${WEBHOOK_SECRET}-new`);
  await page.getByRole("dialog").getByRole("button", { name: "Replace credentials" }).click();
  await expect(page.getByText("The credentials were revoked.")).toHaveCount(0);
  await page.getByRole("button", { name: "Enable" }).click();
  await expect(page.getByRole("button", { name: "Disable" })).toBeVisible();
  expect(await pay("pay_revoked")).toBe(401);
  expect(await pay("pay_renewed", { secret: `${WEBHOOK_SECRET}-new` })).toBe(200);
});

test("keeps another account out", async ({ browser }) => {
  const eventUrl = await (async () => { await openEvent("pay_first"); await expect(page.getByText("HTTP 200")).toBeVisible(); return page.url(); })();
  const workspaceId = await page.evaluate(() => localStorage.getItem("paysync.workspace"));
  const context = await browser.newContext();
  const intruder = await context.newPage();
  await intruder.goto("/register");
  await intruder.getByLabel("Your name").fill("Intruder");
  await intruder.getByLabel("Work email").fill(`x-${randomUUID().slice(0, 8)}@example.com`);
  await intruder.getByLabel("Password").fill(PASSWORD);
  await intruder.getByRole("button", { name: "Create account" }).click();
  await intruder.getByLabel("Workspace name").fill("Elsewhere");
  await intruder.getByRole("button", { name: "Create workspace" }).click();
  await expect(intruder.getByRole("heading", { name: "Overview" })).toBeVisible();
  await intruder.goto(eventUrl);
  await expect(intruder.getByText(/not found/i).first()).toBeVisible();
  const statuses = await intruder.evaluate(async (id) => Promise.all([
    fetch("/api/v1/payments", { headers: { "x-workspace-id": id! } }), fetch("/api/v1/admin/overview"), fetch("/api/v1/events", { headers: { authorization: "Bearer psk_not_a_key" } }),
  ]).then((all) => all.map((response) => response.status)), workspaceId);
  expect(statuses).toEqual([403, 401, 401]);
  await context.close();
});

test("the admin console needs a password and a code, and hides behind its own path", async ({ browser }) => {
  const output = execFileSync(process.execPath, ["dist/cli/create-admin.js", "--username", ADMIN.username], { cwd: "apps/api", input: `${ADMIN.password}\n`, env: { ...process.env, ...E2E, NODE_OPTIONS: "" }, stdio: ["pipe", "pipe", "pipe"] }).toString();
  totp = URI.parse((JSON.parse(output) as { otpauthUrl: string }).otpauthUrl) as TOTP;

  const context = await browser.newContext();
  const admin = await context.newPage();
  for (const path of ["/internal-admin", "/internal-admin/login", "/admin"]) expect((await admin.goto(path))?.status()).toBe(404);
  await admin.goto(E2E.ADMIN_PANEL_PATH);
  await expect(admin).toHaveURL(new RegExp(`${E2E.ADMIN_PANEL_PATH}/login$`));
  const signIn = async (code: string) => {
    await admin.getByLabel("Username").fill(ADMIN.username);
    await admin.getByLabel("Password").fill(ADMIN.password);
    await admin.getByLabel("Authenticator code").fill(code);
    await admin.getByRole("button", { name: "Sign in" }).click();
  };
  await signIn(totp.generate() === "000000" ? "111111" : "000000");
  await expect(admin.getByRole("heading", { name: "Platform console" })).toBeVisible();
  await expect(admin.getByRole("alert").or(admin.getByRole("status")).filter({ hasText: /\w/ }).first()).toBeVisible();
  await signIn(totp.generate());
  await expect(admin.getByRole("heading", { name: "Queues" })).toBeVisible();

  await admin.getByRole("link", { name: "Workspaces" }).click();
  await admin.getByRole("link", { name: "Rao Books" }).click();
  await admin.getByRole("button", { name: "Suspend" }).click();
  await admin.getByLabel("Reason").fill("End-to-end test");
  await admin.getByRole("dialog").getByRole("button", { name: "Suspend" }).click();
  await expect(admin.getByText("Suspended: End-to-end test")).toBeVisible();
  await page.goto("/app/payments");
  await expect(page.getByText(/suspended/i).first()).toBeVisible();
  await admin.goto(`${E2E.ADMIN_PANEL_PATH}/audit?scope=admin`);
  await expect(admin.getByRole("row", { name: /tenant.*suspend/i }).first()).toContainText(ADMIN.username);
  await context.close();
});

test("an auditor sees the whole platform in the console and can change nothing", async ({ browser }) => {
  const auditor = { username: "e2e-auditor", password: `e2e-${randomBytes(9).toString("hex")}` };
  const output = execFileSync(process.execPath, ["dist/cli/create-admin.js", "--username", auditor.username, "--role", "AUDITOR"], { cwd: "apps/api", input: `${auditor.password}\n`, env: { ...process.env, ...E2E, NODE_OPTIONS: "" }, stdio: ["pipe", "pipe", "pipe"] }).toString();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const admin = await context.newPage();
  const problems: string[] = [];
  admin.on("pageerror", (error) => problems.push(error.message));
  await admin.goto(E2E.ADMIN_PANEL_PATH);
  await admin.getByLabel("Username").fill(auditor.username);
  await admin.getByLabel("Password").fill(auditor.password);
  await admin.getByLabel("Authenticator code").fill((URI.parse((JSON.parse(output) as { otpauthUrl: string }).otpauthUrl) as TOTP).generate());
  await admin.getByRole("button", { name: "Sign in" }).click();

  // The verdict comes from the platform's own figures, and the earlier tests left a suspended workspace and real events.
  await expect(admin.getByRole("heading", { level: 1 })).toHaveText(/in sync|need.? attention/);
  await expect(admin.getByRole("article").filter({ hasText: "Active workspaces" })).toContainText("1 suspended");
  await expect(admin.getByRole("article").filter({ hasText: "Webhook events" })).not.toContainText("–");
  await admin.getByRole("button", { name: "30 days" }).click();
  await expect(admin).toHaveURL(/range=30d/);

  const menu = admin.getByRole("navigation", { name: "Console" });
  await expect(menu.getByRole("link", { name: "Administrators" })).toHaveCount(0);
  for (const [link, heading] of [["Users & roles", "Users and roles"], ["Payments", "Payments"], ["Webhook events", "Webhook events"], ["Reconciliation", "Reconciliation"], ["Gateways", "Gateways"], ["Subscriptions", "Subscriptions"], ["Plans", "Plans"], ["Revenue analytics", "Revenue analytics"], ["System health", "System health"], ["Queue monitoring", "Queue monitoring"], ["Failed deliveries", "Failed deliveries"], ["Security & audit logs", "Security and audit logs"], ["Admin settings", "Admin settings"]] as const) {
    await menu.getByRole("link", { name: link }).click();
    await expect(admin.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(menu.getByRole("link", { name: link })).toHaveAttribute("aria-current", "page");
    await expect(admin.getByRole("status", { name: "Loading" })).toHaveCount(0);
    await expect(admin.getByText("This could not be loaded")).toHaveCount(0);
  }
  await expect(admin.getByRole("button", { name: "Save" })).toHaveCount(0);

  await admin.getByRole("searchbox", { name: "Search the platform" }).fill("Rao Books");
  await admin.keyboard.press("Enter");
  await admin.getByRole("link", { name: "Rao Books" }).first().click();
  await expect(admin.getByRole("heading", { level: 1, name: /Rao Books/ })).toBeVisible();
  await expect(admin.getByText("cannot change access")).toBeVisible();
  await expect(admin.getByRole("button", { name: /Suspend|Reactivate/ })).toHaveCount(0);

  await admin.setViewportSize({ width: 375, height: 800 });
  await admin.getByRole("button", { name: "Open menu" }).click();
  await admin.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Payments" }).click();
  await expect(admin.getByRole("dialog", { name: "Menu" })).toBeHidden();
  await expect(admin.getByRole("heading", { level: 1, name: "Payments" })).toBeVisible();
  expect(problems).toEqual([]);
  await context.close();
});
