import { expect, test } from "@playwright/test";
import { fakeApi, REFERRALS, signIn } from "./helpers";

test("Referrals: make a link for a customer, see a friend come in, mark the reward paid", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const referrers: Record<string, unknown>[] = [];
  let referrals: Record<string, unknown>[] = [];
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal", limits: {} }),
    "GET /v1/referrers": () => ({ referrers, referrals, profile: { display_name: "Howie", company: "Acme Solar", blurb: "" }, free_active_links: 3 }),
    "POST /v1/referrers": (c) => {
      referrers.push({ id: 4, code: "abcdefghjk", active: true, created_at: "2026-11-30T10:00:00Z", ...(c.body as object) });
      return referrers[0];
    },
    "PUT /v1/referrals/*": (c) => {
      referrals = referrals.map((x) => ({ ...x, reward_status: (c.body as { reward_status: string }).reward_status, reward_paid_on: "2026-11-30" }));
      return referrals[0];
    },
  });
  // Opened from Payday's "Ask for referrals": the customer is filled in.
  await page.goto(`${REFERRALS}/?customer=Maria%20Lopez`);
  await expect(page.getByLabel("Customer's name")).toHaveValue("Maria Lopez");
  await page.getByLabel("Reward for them").fill("$50 gift card");
  await page.getByRole("button", { name: "Make the link" }).click();
  await expect(page.getByLabel("Referral link for Maria Lopez")).toHaveValue(`${REFERRALS}/r/?c=abcdefghjk`);
  await expect(page.getByRole("link", { name: "💬 Text it" })).toHaveAttribute("href", /^sms:.*%2450%20gift%20card/);
  expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ customer_name: "Maria Lopez", reward: "$50 gift card" });
  // A friend signed up and was Won: the reward shows as owed until it's marked paid.
  referrals = [{ id: 12, referrer_id: 4, name: "Dan Wu", phone: "650-555-0101", email: null, address: null, note: null, prospect_id: "ref-12",
    reward_status: "owed", reward_paid_on: null, created_at: "2026-11-30T12:00:00Z", stage: "Won" }];
  await page.reload();
  await expect(page.getByRole("heading", { name: "Rewards you owe" })).toBeVisible();
  await page.getByRole("button", { name: "Mark paid" }).click();
  await expect(page.getByText(/Reward paid/)).toBeVisible();
});

test("Referrals: a customer's friend leaves their details on the public page (no sign-in)", async ({ page }) => {
  const calls = await fakeApi(page, {
    "GET /v1/public/referral/abcdefghjk": () => ({ customer: "Maria", rep: "Howie", company: "Acme Solar", blurb: "Solar for homes on the Peninsula." }),
    "POST /v1/public/referral/abcdefghjk": () => ({ ok: true }),
  });
  await page.goto(`${REFERRALS}/r/?c=abcdefghjk`);
  await expect(page.getByRole("heading", { name: "Maria recommends Howie at Acme Solar" })).toBeVisible();
  await page.getByLabel("Your name").fill("Dan Wu");
  await page.getByLabel("Phone").fill("650-555-0101");
  const send = page.getByRole("button", { name: "Send my details" });
  await expect(send).toBeDisabled();                       // consent first
  await page.getByLabel(/OK for Howie at Acme Solar to contact me/).check();
  await send.click();
  await expect(page.getByRole("heading", { name: "Thanks, Dan!" })).toBeVisible();
  expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ name: "Dan Wu", phone: "650-555-0101", consent: true, website: "" });
});

test("Referrals: a broken link says so", async ({ page }) => {
  await fakeApi(page, {});
  await page.goto(`${REFERRALS}/r/?c=nope`);
  await expect(page.getByRole("heading", { name: "This link isn't working" })).toBeVisible();
});
