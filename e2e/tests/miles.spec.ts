import { expect, test } from "@playwright/test";
import { fail, fakeApi, MILES, signIn } from "./helpers";

const SUMMARY = (miles = 52.5) => ({
  year: 2026, rate: 0.7, miles, mileage_deduction: Math.round(miles * 70) / 100, expenses: 54.2, total_deduction: Math.round(miles * 70) / 100 + 54.2,
  trips: 2, this_week_miles: 42.5, by_category: [{ category: "gas", label: "Gas & charging", amount: 54.2 }],
  months: Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, "0")}`, label: "JFMAMJJASOND"[i], miles: i === 10 ? miles : 0, spent: 0 })),
});

test("Miles: see the year's write-off, confirm a knock-route trip, log a trip and read a receipt", async ({ page, context }) => {
  await signIn(context, { pro: true });
  let miles = 52.5;
  let suggestions = [{ source_ref: "route:7:2026-11-24", trip_date: "2026-11-24", miles: 12.4, stops: 6, purpose: "Door-to-door: Redwood City (6 stops)",
    from_label: "Cafe A", to_label: "Shop F" }];
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal", limits: {} }),
    "GET /v1/miles-summary": () => SUMMARY(miles),
    "GET /v1/miles-route-suggestions": () => ({ suggestions }),
    "POST /v1/miles/trips": (c) => {
      const b = c.body as { miles: number; source: string };
      miles += b.miles;
      if (b.source === "route") suggestions = [];
      return { id: 1, ...b };
    },
    "POST /v1/miles-read-receipt": () => ({ vendor: "Shell", amount: 54.2, spent_on: "2026-11-29", category: "gas" }),
    "POST /v1/miles/expenses": (c) => ({ id: 2, ...(c.body as object) }),
  });
  await page.goto(`${MILES}/`);
  await expect(page.locator(".stat").first()).toContainText("$91");          // 52.5 mi x $0.70 + $54.20
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByText(/Logged 12.4 miles from your/)).toBeVisible();
  expect(calls.find((c) => c.method === "POST" && c.path === "/v1/miles/trips")!.body).toMatchObject({ source: "route", source_ref: "route:7:2026-11-24" });
  await page.getByLabel("Miles", { exact: true }).fill("18.2");
  await page.getByLabel("Business purpose").fill("Knocking San Mateo");
  await page.getByRole("button", { name: "Log trip" }).click();
  await expect(page.getByText("Logged 18.2 miles.")).toBeVisible();
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
  await page.getByLabel("Photo of the receipt").setInputFiles({ name: "r.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await expect(page.getByLabel("Store / vendor")).toHaveValue("Shell");
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByText("Added $54.20 at Shell.")).toBeVisible();
});

test("Miles: a trip needs a business purpose, and the free limit points to the plans", async ({ page, context }) => {
  await signIn(context);
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "free", plan_source: null, limits: {} }),
    "GET /v1/miles-summary": () => SUMMARY(),
    "GET /v1/miles-route-suggestions": () => ({ suggestions: [] }),
    "POST /v1/miles/trips": () => fail(402, "Free accounts can log 30 trips and expenses a month. Upgrade to HS Finest Sales Pro for unlimited."),
  });
  await page.goto(`${MILES}/`);
  await page.getByLabel("Miles", { exact: true }).fill("5");
  await expect(page.getByRole("button", { name: "Log trip" })).toBeDisabled();   // no purpose yet
  await page.getByLabel("Business purpose").fill("Customer visit");
  await page.getByRole("button", { name: "Log trip" }).click();
  await expect(page.getByText(/Free accounts can log 30/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "📷 Read a receipt" })).toBeDisabled();  // receipt reading is Pro
});
