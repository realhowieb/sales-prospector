import { expect, test } from "@playwright/test";
import { CREW, fail, fakeApi, PAYDAY, signIn } from "./helpers";

const SUMMARY = {
  month: "2026-11", earned: 0, closes: 0, paid: 0, clawed_back: 0, owed: 0, overdue_count: 0, upcoming: [], goal: 0,
  goal_remaining: 0, goal_pct: null, avg_commission: 0, closes_to_goal: null, forecast: 0, tax_rate: 25, tax_set_aside: 0,
  ytd_paid: 0, ytd_tax_set_aside: 0, history: [],
};

test("Payday: log a sale", async ({ page, context }) => {
  await signIn(context);
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "free", plan_source: null, limits: { payday_sales_per_month: 15 } }),
    "GET /v1/payday/summary": () => SUMMARY,
    "GET /v1/payday/won": () => ({ count: 0, deals: [] }),
    "POST /v1/payday/sales": (c) => ({ id: 1, ...(c.body as object) }),
  });
  await page.goto(`${PAYDAY}/`);
  await page.getByLabel("Customer").fill("Maria Lopez");
  await page.getByLabel("Your commission ($)").fill("450");
  await page.getByRole("button", { name: "Save sale" }).click();
  await expect(page.getByText("Logged $450 for Maria Lopez.")).toBeVisible();
  expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ customer: "Maria Lopez", commission: 450, status: "pending" });
});

test("Payday: the free monthly limit points to the plans", async ({ page, context }) => {
  await signIn(context);
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "free", plan_source: null, limits: { payday_sales_per_month: 15 } }),
    "GET /v1/payday/summary": () => SUMMARY,
    "GET /v1/payday/won": () => ({ count: 0, deals: [] }),
    "POST /v1/payday/sales": () => fail(402, "Free accounts can log 15 sales a month. Upgrade to HS Finest Sales Pro for unlimited."),
  });
  await page.goto(`${PAYDAY}/`);
  await page.getByLabel("Customer").fill("Maria Lopez");
  await page.getByLabel("Your commission ($)").fill("450");
  await page.getByRole("button", { name: "Save sale" }).click();
  await expect(page.getByText(/Free accounts can log 15 sales a month/)).toBeVisible();
  await expect(page.getByRole("link", { name: "See plans" })).toHaveAttribute("href", "/plan/");
});

const PAY = (o: object) => ({ sale_id: 7, payout_id: 70, customer: "Maria Lopez", deal_ref: "A-1042", sold_on: "2026-10-01",
  label: "At signing", amount: 400, expected_on: "2026-10-09", status: "pending", paid_on: null, ...o });

test("Payday: describe a payout rule in plain English and save it", async ({ page, context }) => {
  await signIn(context);
  const rule = { name: "", parts: [{ label: "At signing", kind: "percent", amount: 10, when: "signing", days: 0 },
    { label: "At install", kind: "percent", amount: 10, when: "days_after", days: 30 }],
    schedule: { every: "biweekly", anchor: "2026-12-04" }, clawback_days: 90 };
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "stripe", limits: {} }),
    "GET /v1/payday/rules": () => ({ rules: [] }),
    "POST /v1/payday/rules/parse": () => ({ rule, description: "", source: "reader" }),
    "POST /v1/payday/rules": (c) => ({ id: 3, ...(c.body as object) }),
  });
  await page.goto(`${PAYDAY}/rules/`);
  await page.getByPlaceholder(/10% at signing/).fill("10% at signing, 10% when installed 30 days later, paid every other Friday, 90 day clawback");
  await page.getByRole("button", { name: "Fill in" }).click();
  await expect(page.getByText(/Filled in below/)).toBeVisible();
  await expect(page.locator(".rule-preview")).toContainText("10% at signing, then 10% 30 days after the sale, paid every other Friday. Clawback window: 90 days.");
  await page.getByRole("button", { name: "Save rule" }).click();
  await expect.poll(() => calls.find((c) => c.method === "POST" && c.path === "/v1/payday/rules")?.body).toMatchObject({
    name: "My payout rule", clawback_days: 90, schedule: { every: "biweekly" },
  });
});

test("Payday: the cash-flow timeline marks one payment paid", async ({ page, context }) => {
  await signIn(context);
  let paid = false;
  const timeline = () => ({
    cleared: { total: paid ? 400 : 0, days: 30, payments: paid ? [PAY({ status: "paid", paid_on: "2026-11-29" })] : [] },
    landing: paid ? { total: 0, late_total: 0, next: null, groups: [] } : {
      total: 800, late_total: 400,
      next: { date: "2026-10-09", total: 400, late: true, payments: [PAY({})] },
      groups: [{ date: "2026-10-09", total: 400, late: true, payments: [PAY({})] },
        { date: "2026-12-04", total: 400, late: false, payments: [PAY({ payout_id: 71, label: "At install", expected_on: "2026-12-04" })] }],
    },
    at_risk: { total: 400, sales: [{ sale_id: 7, customer: "Maria Lopez", deal_ref: "A-1042", until: "2026-12-30", days_left: 31, paid_at_risk: 0, pending_at_risk: 800 }] },
  });
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "stripe", limits: {} }),
    "GET /v1/payday/summary": () => SUMMARY,
    "GET /v1/payday/won": () => ({ count: 0, deals: [] }),
    "GET /v1/payday/rules": () => ({ rules: [] }),
    "GET /v1/payday/timeline": timeline,
    "PUT /v1/payday/payouts/70": () => { paid = true; return { ok: true }; },
  });
  await page.goto(`${PAYDAY}/`);
  await expect(page.locator(".cf-bucket.landing")).toContainText("late: was due Oct 9");
  await expect(page.getByText(/is past its expected pay date/)).toBeVisible();
  await page.getByRole("button", { name: "Got it" }).first().click();
  await expect(page.getByText("Marked $400 from Maria Lopez (At signing) as paid.")).toBeVisible();
  await expect(page.locator(".cf-bucket.cleared b")).toHaveText("$400");
  expect(calls.find((c) => c.method === "PUT")!.body).toMatchObject({ status: "paid" });
});

test("Payday: the paycheck audit lists what's missing and downloads a CSV", async ({ page, context }) => {
  await signIn(context);
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "stripe", limits: {} }),
    "GET /v1/payday/audit": () => ({ start: "2026-11-16", end: "2026-11-29", expected: 650, received: 250, missing: 400, missing_count: 1,
      rows: [PAY({ expected_on: "2026-11-20" }), PAY({ sale_id: 8, payout_id: 80, customer: "Dan Wu", deal_ref: "", label: "Flat", amount: 250, expected_on: "2026-11-21", status: "paid", paid_on: "2026-11-21" })] }),
  });
  await page.goto(`${PAYDAY}/audit/`);
  await expect(page.locator(".audit-totals")).toContainText("$400.00");
  await expect(page.locator(".audit-ask")).toContainText("#A-1042 Maria Lopez (At signing, sold Oct 1): $400.00, due Nov 20");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^paycheck-audit-.*\.csv$/);
});

test("Payday: enter the real install date on a sale", async ({ page, context }) => {
  await signIn(context);
  const sale = { id: 9, sold_on: "2026-11-24", customer: "MO's Deli & Cafe", product: "Solar", sale_amount: 20000, commission: 2000,
    status: "pending", expected_pay_date: "2026-11-24", paid_on: null, note: "", rule_id: 6, installed_on: null as string | null };
  const payouts = [{ id: 1, sale_id: 9, label: "At signing", amount: 200, expected_on: "2026-11-24", status: "paid", paid_on: "2026-11-24" },
    { id: 2, sale_id: 9, label: "At install", amount: 800, expected_on: "2026-12-24", status: "pending", paid_on: null }];
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "stripe", limits: {} }),
    "GET /v1/payday/rules": () => ({ rules: [] }),
    "GET /v1/payday/sales": () => ({ sales: [sale], payouts }),
    "POST /v1/payday/sales/9/installed": (c) => {
      sale.installed_on = (c.body as { installed_on: string }).installed_on;
      payouts[1].expected_on = sale.installed_on;
      return sale;
    },
  });
  await page.goto(`${PAYDAY}/sales/`);
  await page.getByRole("button", { name: "Installed", exact: true }).click();
  await page.getByLabel("Installed on").fill("2026-12-03");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Installed Dec 3")).toBeVisible();
  await expect(page.locator(".payout-list")).toContainText("due Dec 3");
  expect(calls.find((c) => c.method === "POST")!.body).toEqual({ installed_on: "2026-12-03" });
});

test("Crew: a rep joins with a code and lands on the leaderboard", async ({ page, context }) => {
  const user = await signIn(context, { id: "rep-9", email: "marcus@example.com" });
  let joined = false;
  const team = () => ({
    team: { id: "t1", name: "Bay Area Solar Crew" },
    me: { user_id: user.id, role: "rep", display_name: "marcus", territory: "" },
    members: [{ user_id: "m", display_name: "Dana", role: "manager", territory: "", joined_at: "2026-11-01" },
      { user_id: user.id, display_name: "marcus", role: "rep", territory: "", joined_at: "2026-11-29" }],
    metrics: {}, plan: { name: "Free", paid: false, reps: 1, free_reps: 3, seat_price: 25 },
  });
  const calls = await fakeApi(page, {
    "GET /v1/crew": () => (joined ? team() : { team: null }),
    "POST /v1/crew/join": () => { joined = true; return team(); },
    "GET /v1/crew/leaderboard": () => ({ period: "week", start: "2026-11-23", end: "2026-11-29", metric: "closes", totals: { closes: 0, leads_worked: 0, leads_added: 0 },
      rows: [{ user_id: user.id, name: "marcus", role: "rep", territory: "", rank: 1, closes: 0, leads_worked: 0, leads_added: 0 }] }),
    "GET /v1/crew/contests": () => ({ contests: [] }),
  });
  await page.goto(`${CREW}/join/?code=K7MP2QXR`);
  await expect(page.getByLabel("Join code from your manager")).toHaveValue("K7MP2QXR");
  await page.getByRole("button", { name: "Join team" }).click();
  await expect(page.getByRole("heading", { name: "Bay Area Solar Crew" })).toBeVisible();
  await expect(page.getByText("marcus (you)")).toBeVisible();
  expect(calls.find((c) => c.path === "/v1/crew/join")!.body).toMatchObject({ code: "K7MP2QXR" });
});

test("Apps menu: switch from Crew to another HS Finest app", async ({ page, context }) => {
  await signIn(context);
  await fakeApi(page, { "GET /v1/me": () => ({ plan: "free", plan_source: null, limits: {} }), "GET /v1/crew": () => ({ team: null }) });
  await page.goto(`${CREW}/`);
  await page.getByRole("button", { name: /Apps/ }).click();
  const menu = page.getByRole("menu", { name: "HS Finest apps" });
  await expect(menu.getByRole("menuitem", { name: /Payday/ })).toHaveAttribute("href", "https://payday.hsfinest.com/");
  await expect(menu.getByRole("menuitem", { name: /FirstKnock/ })).toHaveAttribute("href", "https://firstknock.hsfinest.com/today/");
  await expect(menu.getByRole("menuitem", { name: /Crew/ })).toContainText("You're here");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // The account button: initial in a circle, opens the email, the account link and Sign out.
  await page.getByRole("button", { name: "Your account" }).click();
  const acct = page.getByRole("menu", { name: "Your account" });
  await expect(acct).toContainText("rep@example.com");
  await expect(acct.getByRole("menuitem", { name: "Your HS Finest account" })).toHaveAttribute("href", "https://accounts.hsfinest.com/");
  await expect(acct.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
});

test("Payday and Crew can be installed to the home screen", async ({ page, request }) => {
  for (const [site, name] of [[PAYDAY, "Payday"], [CREW, "Crew"]] as const) {
    await page.goto(`${site}/welcome/`);
    const href = await page.locator('link[rel="manifest"]').getAttribute("href");
    expect(href).toBe("/manifest.webmanifest");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", /apple-touch-icon\.png/);
    const manifest = await (await request.get(`${site}${href}`)).json();
    expect(manifest).toMatchObject({ short_name: name, display: "standalone", start_url: "/" });
    for (const icon of manifest.icons) expect((await request.get(`${site}${icon.src}`)).status(), icon.src).toBe(200);
  }
});
