import { expect, test, type Page } from "@playwright/test";
import { CLOSER, fakeApi, fail, signIn } from "./helpers";

const PROFILE = { company: "Acme Solar", rep_name: "Howie", phone: "650-555-0100", terms: "Balance due at install.", tax_rate: 10, deposit_percent: 10 };

function quoteFrom(body: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const items = (body.items as { desc: string; qty: number; price: number }[]) ?? [];
  const subtotal = items.reduce((s, i) => s + i.qty * i.price, 0);
  const discount = Number(body.discount) || 0;
  const tax = Math.round((subtotal - discount) * Number(body.tax_rate) ) / 100;
  return { id: 9, code: "abcdefghjkmnpqrs", status: "open", ...body, subtotal, discount, tax, total: subtotal - discount + tax,
    signed_name: null, signed_at: null, signed_hash: null, signature: null, deposit_amount: null, deposit_method: null, deposit_on: null,
    deposit_note: null, payday_sale_id: null, created_at: "2026-11-30T10:00:00Z", updated_at: "2026-11-30T10:00:00Z", ...extra };
}

/** Draw a squiggle on the signature pad. */
async function scribble(page: Page) {
  await page.getByTestId("signature-pad").scrollIntoViewIfNeeded();
  const box = (await page.getByTestId("signature-pad").boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 100);
  await page.mouse.down();
  for (const [dx, dy] of [[60, -40], [120, 30], [180, -30], [240, 20]]) await page.mouse.move(box.x + dx, box.y + 100 + dy, { steps: 4 });
  await page.mouse.up();
}

test("Closer: write a quote from a FirstKnock lead, then record the deposit once it's signed", async ({ page, context }) => {
  await signIn(context, { pro: true });
  let quote: Record<string, unknown> | null = null;
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal", limits: {} }),
    "GET /v1/closer-profile": () => ({ profile: PROFILE, free_quotes_per_month: 5 }),
    "POST /v1/quotes": (c) => (quote = quoteFrom(c.body as Record<string, unknown>)),
    "GET /v1/quotes/9": () => quote,
    "POST /v1/quotes/9/deposit": (c) => (quote = { ...quote, deposit_amount: (c.body as { amount: number }).amount, deposit_method: "check", deposit_on: "2026-11-30", deposit_note: "#1042" }),
  });
  // Opened from a lead in FirstKnock: the customer is filled in and the lead is linked.
  await page.goto(`${CLOSER}/quote/?prospect=node%2F123&name=Maria%20Lopez&address=12%20Elm%20St&phone=650-555-0101`);
  await expect(page.getByLabel("Customer's name")).toHaveValue("Maria Lopez");
  await expect(page.getByText(/Linked to your FirstKnock lead/)).toBeVisible();
  await page.getByLabel("What it's for").fill("Solar install");
  await page.getByLabel("Line 1 item").fill("Panels");
  await page.getByLabel("Line 1 quantity").fill("10");
  await page.getByLabel("Line 1 price").fill("400");
  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 2 item").fill("Inverter");
  await page.getByLabel("Line 2 price").fill("1500");
  await page.getByLabel("Discount ($)").fill("500");
  await expect(page.getByTestId("total")).toHaveText("$5,500.00");          // (5,500 − 500) + 10% tax
  await expect(page.getByLabel("Deposit due at signing ($)")).toHaveValue("550"); // 10% from Your details
  await page.getByLabel(/Your commission/).fill("1200");
  await page.getByRole("button", { name: "Save and get it signed" }).click();
  const body = calls.find((c) => c.method === "POST")!.body as Record<string, unknown>;
  expect(body).toMatchObject({ prospect_id: "node/123", customer_name: "Maria Lopez", deposit_due: 550, commission: 1200, terms: "Balance due at install." });
  expect((body.items as unknown[]).length).toBe(2);
  await expect(page).toHaveURL(/\/quote\/\?id=9$/);
  await expect(page.getByRole("link", { name: "✍️ Sign now on this phone" })).toHaveAttribute("href", `${CLOSER}/q/?c=abcdefghjkmnpqrs`);
  await expect(page.getByRole("link", { name: "💬 Text it" })).toHaveAttribute("href", /^sms:650-555-0101\?&body=Hi%20Maria/);

  // Signed (on the customer's side): the rep sees the signature and records the check.
  quote = { ...quote, status: "signed", signed_name: "Maria Lopez", signed_at: "2026-11-30T20:00:00Z", signed_hash: "ab".repeat(32),
    signature: "data:image/png;base64,iVBORw0KGgo=", payday_sale_id: 77 };
  await page.reload();
  await expect(page.getByText(/Signed by Maria Lopez/).first()).toBeVisible();
  await expect(page.getByText(/logged in Payday/)).toBeVisible();
  await page.getByLabel("Note").fill("#1042");
  await page.getByRole("button", { name: "Save deposit" }).click();
  await expect(page.getByText("✓ $550.00 by check on 2026-11-30 · #1042")).toBeVisible();
});

const PUBLIC = { status: "open", title: "Solar install", customer_name: "Maria Lopez", address: "12 Elm St",
  items: [{ desc: "Panels", qty: 10, price: 400 }, { desc: "Inverter", qty: 1, price: 1500 }], discount: 500, tax_rate: 10, subtotal: 5500,
  tax: 500, total: 5500, deposit_due: 550, terms: "Balance due at install.", valid_until: "2099-01-01", signed_name: null, signed_at: null,
  signed_hash: null, company: "Acme Solar", rep: "Howie", rep_phone: "650-555-0100" };

test("Closer: the customer reads the quote and signs on screen (no sign-in)", async ({ page }) => {
  const calls = await fakeApi(page, {
    "GET /v1/public/quote/abcdefghjkmnpqrs": () => PUBLIC,
    "POST /v1/public/quote/abcdefghjkmnpqrs/sign": (c) => ({ ...PUBLIC, status: "signed", signed_name: (c.body as { name: string }).name,
      signed_at: "2026-11-30T20:00:00Z", signed_hash: "ab".repeat(32), signature: (c.body as { signature: string }).signature, deposit_recorded: false }),
  });
  await page.goto(`${CLOSER}/q/?c=abcdefghjkmnpqrs`);
  await expect(page.getByRole("heading", { name: "Solar install" })).toBeVisible();
  await expect(page.getByText("$5,500.00").first()).toBeVisible();
  await expect(page.getByText("commission", { exact: false })).toHaveCount(0);
  const sign = page.getByRole("button", { name: "Sign for $5,500.00" });
  await expect(sign).toBeDisabled();                       // needs a signature and the box ticked
  await scribble(page);
  await expect(sign).toBeDisabled();
  await page.getByLabel(/I accept this quote/).check();
  await sign.click();
  await expect(page.getByText("Signed. Thank you!")).toBeVisible();
  await expect(page.getByRole("img", { name: "Signature of Maria Lopez" })).toBeVisible();
  const posted = calls.find((c) => c.method === "POST")!.body as { name: string; signature: string; agree: boolean };
  expect(posted.name).toBe("Maria Lopez");
  expect(posted.agree).toBe(true);
  expect(posted.signature).toMatch(/^data:image\/png;base64,/);
});

test("Closer: an expired quote can't be signed, and a broken link says so", async ({ page }) => {
  await fakeApi(page, {
    "GET /v1/public/quote/abcdefghjkmnpqrs": () => ({ ...PUBLIC, valid_until: "2020-01-01" }),
    "GET /v1/public/quote/nope": () => fail(404, "This quote link isn't working. Ask the person who sent it for a new one."),
  });
  await page.goto(`${CLOSER}/q/?c=abcdefghjkmnpqrs`);
  await expect(page.getByText(/This quote expired on 2020-01-01/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Sign for/ })).toHaveCount(0);
  await page.goto(`${CLOSER}/q/?c=nope`);
  await expect(page.getByRole("heading", { name: "This quote link isn't working" })).toBeVisible();
});

test("Closer: the free plan's monthly limit points to Sales Pro", async ({ page, context }) => {
  await signIn(context, { pro: false });
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "free", plan_source: null, limits: {} }),
    "GET /v1/closer-profile": () => ({ profile: PROFILE, free_quotes_per_month: 5 }),
    "POST /v1/quotes": () => fail(402, "Free accounts can write 5 quotes a month. Upgrade to HS Finest Sales Pro for unlimited."),
  });
  await page.goto(`${CLOSER}/quote/`);
  await page.getByLabel("Customer's name").fill("Dan Wu");
  await page.getByLabel("Line 1 item").fill("Roof repair");
  await page.getByLabel("Line 1 price").fill("900");
  await page.getByRole("button", { name: "Save and get it signed" }).click();
  await expect(page.getByText(/Free accounts can write 5 quotes a month/)).toBeVisible();
  await expect(page.getByRole("link", { name: "See Sales Pro" })).toBeVisible();
});
