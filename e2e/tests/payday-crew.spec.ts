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
