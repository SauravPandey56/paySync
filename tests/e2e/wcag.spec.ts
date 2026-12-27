import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import { URI, type TOTP } from "otpauth";
import { contrasts, ringContrast } from "./contrast.js";
import { E2E } from "./env.js";

/** WCAG 2.2 A and AA, as far as a machine can tell. It does not replace a person with a screen reader. */
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const WIDTHS = [320, 375, 768, 1024, 1280, 1366, 1440, 1920];

async function violations(page: Page): Promise<string[]> {
  await page.evaluate(axe);
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run(options: object): Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[] }> }> }> } }).axe.run;
    const result = await run({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return result.violations.flatMap(({ id, nodes }) => nodes.map(({ target }) => `${id}: ${target.join(" ")}`));
  });
}
const tooFaint = async (page: Page, root?: string) => (await contrasts(page, root)).filter(({ ratio, needed }) => ratio < needed).map(({ text, ratio, needed, behind }) => `"${text}" ${ratio.toFixed(2)}, needs ${needed}, on ${behind}`);
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

test.describe("the public page", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
  });

  for (const width of [375, 1440]) {
    test(`has no detectable violation and enough contrast at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.querySelectorAll("main details").forEach((question) => question.setAttribute("open", "")));
      await page.waitForTimeout(1500);
      expect(await violations(page)).toEqual([]);
      expect(await tooFaint(page)).toEqual([]);
    });
  }

  test("every tab can be reached with the arrow keys, says it is chosen, and stays readable", async ({ page }) => {
    for (const list of await page.getByRole("tablist").all()) {
      const tabs = list.getByRole("tab");
      const [next, last] = (await list.getAttribute("aria-orientation")) === "vertical" ? ["ArrowDown", "ArrowUp"] : ["ArrowRight", "ArrowLeft"];
      const count = await tabs.count();
      await tabs.first().focus();
      for (let index = 0; index < count; index++) {
        const tab = tabs.nth(index);
        await expect(tab).toBeFocused();
        await expect(tab).toHaveAttribute("aria-selected", "true");
        await expect(list.locator("[aria-selected=true]")).toHaveCount(1);
        await expect(page.locator(`[role=tabpanel][aria-labelledby="${await tab.getAttribute("id")}"]`)).toBeVisible();
        await page.keyboard.press(next!);
      }
      await expect(tabs.first()).toBeFocused();
      await page.keyboard.press(last!);
      await expect(tabs.last()).toBeFocused();
      await page.keyboard.press("Home");
      await expect(tabs.first()).toBeFocused();
      await page.keyboard.press("End");
      await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
    }
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(400);
    expect(await tooFaint(page)).toEqual([]);
  });

  test("everything reached with Tab shows its focus and is not hidden behind the menu bar", async ({ page }) => {
    const stops: string[] = [];
    for (let count = 0; count < 90; count++) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const element = document.activeElement!;
        if (element === document.body || !document.body.contains(element)) return null;
        const style = getComputedStyle(element);
        const { left, top, right, bottom } = element.getBoundingClientRect();
        const at = [[(left + right) / 2, (top + bottom) / 2], [left + 6, top + 6], [right - 6, bottom - 6]].map(([x, y]) => document.elementFromPoint(x!, y!));
        return { name: `${element.tagName} ${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 30)}`, ring: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2, seen: at.some((hit) => hit && (element.contains(hit) || hit.contains(element))) };
      });
      if (!stop) break;
      expect(stop, stop.name).toMatchObject({ ring: true, seen: true });
      expect(await ringContrast(page), `${stop.name}, its focus ring`).toBeGreaterThanOrEqual(3);
      stops.push(stop.name);
    }
    expect(stops[0]).toBe("A Skip to content");
    expect(stops.length).toBeGreaterThan(35);
    expect(stops.at(-1)).toContain("GitHub");
  });

  test("pointing at something never makes its text too faint", async ({ page }) => {
    test.setTimeout(90_000);
    // Everything that reacts to the pointer: links, buttons, tabs, and the first two rows of every list and table.
    const surfaces = await page.locator('header a:not([href="#content"]), main a, main button, main .line:nth-child(-n + 2), footer a').all();
    expect(surfaces.length).toBeGreaterThan(40);
    for (const surface of surfaces) {
      if (!(await surface.isVisible())) continue;
      await surface.hover();
      await page.waitForTimeout(200);
      await surface.evaluate((element) => element.setAttribute("data-lit", ""));
      expect.soft(await tooFaint(page, "[data-lit]")).toEqual([]);
      await surface.evaluate((element) => element.removeAttribute("data-lit"));
    }
  });

  test("closing something puts the focus back where it was opened", async ({ page }) => {
    const gateway = page.getByRole("list", { name: "Gateways" }).getByRole("button", { name: "Stripe" });
    await gateway.click();
    await page.getByRole("button", { name: "Close gateway details" }).click();
    await expect(gateway).toBeFocused();
    await expect(gateway).toHaveAttribute("aria-expanded", "false");
    await page.setViewportSize({ width: 375, height: 812 });
    const menu = page.locator("header details");
    await menu.locator("summary").click();
    expect(await tooFaint(page, "header")).toEqual([]);
    await menu.getByRole("link", { name: "Security" }).focus();
    await page.keyboard.press("Escape");
    await expect(menu).not.toHaveAttribute("open");
    await expect(menu.locator("summary")).toBeFocused();
  });

  test("nothing is cut off when a visitor spreads the text out", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addStyleTag({ content: "* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }" });
    const cut = await page.evaluate(() => [...document.querySelectorAll("body *")].filter((element) => {
      if (!element.checkVisibility() || !element.textContent!.trim() || element.closest(".sr-only, [aria-hidden=true], svg")) return false;
      const { overflowX, overflowY } = getComputedStyle(element);
      return (/hidden|clip/.test(overflowX) && element.scrollWidth > element.clientWidth + 2) || (/hidden|clip/.test(overflowY) && element.scrollHeight > element.clientHeight + 2);
    }).map((element) => element.textContent!.trim().slice(0, 40)));
    expect(cut).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test("high contrast mode still shows buttons and the chosen tab", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    await expect(page.getByRole("main").getByRole("link", { name: "Get Started" }).first()).toHaveCSS("border-top-style", "solid");
    const back = (tab: string) => page.getByRole("tab", { name: tab }).evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await back("Verify")).not.toBe(await back("Store"));
  });

  test("the gateway table says in words what its marks show", async ({ page }) => {
    const table = page.getByRole("table", { name: "How the records of each gateway reach PaySync" });
    await expect(table.getByRole("row", { name: /^PayPal/ }).getByRole("cell")).toHaveText(["Yes", "Yes", "Yes", "Yes", "Yes", "Yes", "No", "No", "Yes", "Certificate signature"]);
    await expect(table.getByRole("row", { name: /^Adyen/ }).getByRole("cell")).toHaveText(["Yes", "No", "Yes", "Yes", "No", "Yes", "No", "As a report", "Yes", "HMAC per item"]);
    expect(await table.locator("th:not([scope])").count()).toBe(0);
  });

  test("with less motion nothing moves by itself, and no width scrolls sideways", async ({ page }) => {
    await expect(page.getByRole("button", { name: "Play the illustration" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Play the simulation" })).toBeVisible();
    expect(await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === "running").length)).toBe(0);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      expect(await overflow(page), `${width}px`).toBeLessThanOrEqual(0);
    }
  });
});

test("a refused sign-in is announced beside the fields and stays there", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("nobody@example.com");
  await page.getByLabel("Password").fill("not the right password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("incorrect");
  expect(await violations(page)).toEqual([]);
  expect(await tooFaint(page)).toEqual([]);
});

test("what a form did is read out, because its heading takes the focus", async ({ page }) => {
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill("nobody@example.com");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeFocused();
});

test.describe("the admin console", () => {
  test.describe.configure({ mode: "serial" });
  let admin: Page;
  test.beforeAll(async ({ browser }) => {
    const account = { username: "wcag-admin", password: `e2e-${randomBytes(9).toString("hex")}` };
    const output = execFileSync(process.execPath, ["dist/cli/create-admin.js", "--username", account.username], { cwd: "apps/api", input: `${account.password}\n`, env: { ...process.env, ...E2E, NODE_OPTIONS: "" }, stdio: ["pipe", "pipe", "pipe"] }).toString();
    admin = await (await browser.newContext({ baseURL: E2E.APP_URL, viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" })).newPage();
    await admin.goto(E2E.ADMIN_PANEL_PATH);
    await admin.getByLabel("Username").fill(account.username);
    await admin.getByLabel("Password").fill(account.password);
    await admin.getByLabel("Authenticator code").fill((URI.parse((JSON.parse(output) as { otpauthUrl: string }).otpauthUrl) as TOTP).generate());
    await admin.getByRole("button", { name: "Sign in" }).click();
    await expect(admin.getByRole("heading", { level: 1, name: /in sync|need.? attention/ })).toBeVisible();
  });
  test.afterAll(() => admin.context().close());

  test("no page has a detectable violation or text that is too faint", async () => {
    test.setTimeout(120_000);
    const links = await admin.getByRole("navigation", { name: "Console" }).getByRole("link").evaluateAll((all) => all.map((link) => link.getAttribute("href")!));
    expect(links).toHaveLength(16);
    const titles = new Set<string>();
    for (const link of [...links, `${E2E.ADMIN_PANEL_PATH}/search?q=example`]) {
      await admin.goto(link);
      await expect(admin.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(admin.getByRole("status", { name: "Loading" })).toHaveCount(0);
      await admin.waitForLoadState("networkidle");
      titles.add(await admin.title());
      expect.soft(await violations(admin), link).toEqual([]);
      expect.soft(await tooFaint(admin), link).toEqual([]);
    }
    // Every page says which one it is.
    expect(titles.size).toBe(links.length + 1);
  });

  test("the menu's groups close and open, and the current page is always in sight", async () => {
    await admin.setViewportSize({ width: 1280, height: 480 });
    await admin.goto(`${E2E.ADMIN_PANEL_PATH}/settings`);
    const menu = admin.getByRole("navigation", { name: "Console" });
    const current = menu.locator("[aria-current=page]");
    await expect(current).toHaveText("Admin settings");
    await expect(current).toBeInViewport({ ratio: 1 });
    expect(await admin.evaluate(() => scrollY)).toBe(0);
    await expect(admin.getByRole("navigation", { name: "Breadcrumb" })).toHaveText("SettingsAdmin settings");

    await expect(menu.getByRole("button")).toHaveText(["Overview", "Platform", "Business", "Operations", "Security", "Configuration"]);
    const platform = menu.getByRole("button", { name: "Platform" });
    const list = menu.locator(`[id="${await platform.getAttribute("aria-controls")}"]`);
    await platform.focus();
    await admin.keyboard.press("Enter");
    await expect(platform).toHaveAttribute("aria-expanded", "false");
    await expect(list).toBeHidden();
    await admin.reload();
    await expect(platform).toHaveAttribute("aria-expanded", "false");
    await admin.goto(`${E2E.ADMIN_PANEL_PATH}/payments`);
    await expect(platform).toHaveAttribute("aria-expanded", "true");
    await expect(current).toHaveText("Payments");
    await expect(current).toBeInViewport({ ratio: 1 });
  });

  test("settings are saved once, and a refusal is tied to its field", async () => {
    await admin.setViewportSize({ width: 1280, height: 900 });
    await admin.goto(`${E2E.ADMIN_PANEL_PATH}/settings`);
    const message = admin.getByLabel("Status message");
    const save = admin.getByRole("button", { name: "Save changes" });
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    let sent = 0;
    await admin.route("**/admin/settings", async (route) => { if (route.request().method() === "PUT") { sent++; await new Promise((resolve) => setTimeout(resolve, 300)); } await route.continue(); });
    await save.click();
    await expect(admin.getByText("Nothing has changed since the last save")).toBeVisible();
    await message.fill("Planned work at 22:00");
    await expect(admin.getByText("You have changes that are not saved yet.")).toBeVisible();
    await save.dblclick({ force: true });
    await expect(admin.getByText("Saved. The change is in the audit log.")).toBeVisible();
    expect(sent).toBe(1);
    await admin.unroute("**/admin/settings");

    await admin.route("**/admin/settings", (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "Check the fields", fields: { statusMessage: "Too long" } } } }) : route.continue()));
    await message.fill("");
    await save.click();
    await expect(message).toHaveAttribute("aria-invalid", "true");
    await expect(message).toHaveAccessibleDescription(/Too long/);
    await admin.unroute("**/admin/settings");
    await save.click();
    await expect(admin.getByText("Saved. The change is in the audit log.")).toBeVisible();
  });

  test("the edges of form fields stand out, and no width scrolls sideways", async () => {
    const edges = await admin.evaluate(() => {
      const ink = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
      const light = (...layers: string[]) => {
        for (const layer of layers) { ink.fillStyle = layer; ink.fillRect(0, 0, 1, 1); }
        const [red, green, blue] = [...ink.getImageData(0, 0, 1, 1).data].map((value) => value / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
        return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
      };
      return [...document.querySelectorAll("input[type=search], textarea")].map((field) => { const style = getComputedStyle(field); return (light(style.backgroundColor) + 0.05) / (light(style.backgroundColor, style.borderTopColor) + 0.05); });
    });
    expect(edges.length).toBeGreaterThanOrEqual(2);
    for (const edge of edges) expect(edge).toBeGreaterThanOrEqual(3);
    for (const width of WIDTHS) {
      await admin.setViewportSize({ width, height: 900 });
      expect(await overflow(admin), `${width}px`).toBeLessThanOrEqual(0);
    }
  });
});
