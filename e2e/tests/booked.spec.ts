import { expect, test } from "@playwright/test";
import { BOOKED, fail, fakeApi, FIRSTKNOCK, signIn } from "./helpers";

const DEFAULT_HOURS = { "0": [["09:00", "17:00"]], "1": [["09:00", "17:00"]], "2": [["09:00", "17:00"]], "3": [["09:00", "17:00"]], "4": [["09:00", "17:00"]] };
const PAGE = { code: "abcdefghjk", display_name: "Howie", company: "Acme Solar", title: "Free solar estimate", location_kind: "in_person", location_note: "",
  duration_min: 30, buffer_min: 15, hours: DEFAULT_HOURS, tz: "America/Los_Angeles", horizon_days: 14, notice_hours: 2, active: true };

test("FirstKnock Bookings tab: set your hours, get a link, see and cancel a booking", async ({ page, context }) => {
  await signIn(context, { pro: true });
  let saved: Record<string, unknown> | null = null;
  let bookings: Record<string, unknown>[] = [];
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal", limits: {} }),
    "GET /v1/booking-page": () => ({ page: saved, defaults: { hours: DEFAULT_HOURS, duration_min: 30, tz: "America/Los_Angeles" }, free_bookings_per_month: 10 }),
    "PUT /v1/booking-page": (c) => (saved = { ...(c.body as object), code: "abcdefghjk" }),
    "GET /v1/bookings": () => ({ bookings }),
    "POST /v1/bookings/*": () => {
      bookings = bookings.map((b) => ({ ...b, status: "cancelled" }));
      return { ok: true };
    },
  });
  await page.goto(`${FIRSTKNOCK}/bookings/`);
  await page.getByRole("link", { name: "Set your hours" }).click();
  await page.getByLabel("Your name").fill("Howie");
  await page.getByLabel("Company").fill("Acme Solar");
  await page.getByRole("checkbox", { name: "Saturday" }).check();                // add Saturday mornings
  await page.getByLabel("Saturday until").fill("12:00");
  await page.getByRole("checkbox", { name: "Friday" }).uncheck();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Saved\./)).toBeVisible();
  const body = calls.find((c) => c.method === "PUT")!.body as { hours: Record<string, string[][]>; display_name: string };
  expect(body.display_name).toBe("Howie");
  expect(body.hours["5"]).toEqual([["09:00", "12:00"]]);
  expect(body.hours["4"]).toBeUndefined();

  bookings = [{ id: 7, starts_at: "2099-01-05T18:00:00Z", ends_at: "2099-01-05T18:30:00Z", name: "Maria Lopez", email: "maria@example.com",
    phone: "650-555-0101", address: "12 Elm St", note: null, status: "booked", prospect_id: "book-7" }];
  await page.getByRole("link", { name: "← Bookings" }).click();
  await expect(page.getByLabel("Your booking link")).toHaveValue("https://booked.hsfinest.com/b/?c=abcdefghjk");
  await expect(page.getByRole("link", { name: "💬 Text it" })).toHaveAttribute("href", /^sms:.*b%2F%3Fc%3Dabcdefghjk/);
  await expect(page.getByText("Maria Lopez")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Cancelled")).toBeVisible();
  expect(calls.some((c) => c.method === "POST" && c.path === "/v1/bookings/7/cancel")).toBe(true);
});

const PUBLIC = {
  rep: "Howie", company: "Acme Solar", title: "Free solar estimate", location_kind: "in_person", location_note: "Have a power bill handy.", duration_min: 30, tz: "America/Los_Angeles",
  days: [
    { date: "2099-01-05", label: "Monday, Jan 5", times: [{ start: "2099-01-05T17:00:00+00:00", label: "9:00 am" }, { start: "2099-01-05T18:00:00+00:00", label: "10:00 am" }] },
    { date: "2099-01-06", label: "Tuesday, Jan 6", times: [{ start: "2099-01-06T17:00:00+00:00", label: "9:00 am" }] },
  ],
};

test("Booked: a homeowner picks a time on the public page (no sign-in)", async ({ page }) => {
  await page.emulateMedia({});
  const calls = await fakeApi(page, {
    "GET /v1/public/booking/abcdefghjk": () => PUBLIC,
    "POST /v1/public/booking/abcdefghjk": () => ({ ok: true, when: "Tuesday, Jan 6 at 9:00 AM" }),
  });
  await page.goto(`${BOOKED}/b/?c=abcdefghjk`);
  await expect(page.getByRole("heading", { name: "Free solar estimate with Howie at Acme Solar" })).toBeVisible();
  await page.getByRole("option", { name: /Tue/ }).click();
  await page.getByRole("listbox", { name: "Times" }).getByRole("option").first().click();
  await page.getByLabel("Name").fill("Dan Wu");
  await page.getByLabel(/Email/).fill("dan@example.com");
  await page.getByLabel("Address").fill("40 Oak Ave");
  await page.getByRole("button", { name: /^Book / }).click();
  await expect(page.getByRole("heading", { name: "You're booked" })).toBeVisible();
  await expect(page.getByText("Tuesday, Jan 6 at 9:00 AM with Howie at Acme Solar.")).toBeVisible();
  expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ name: "Dan Wu", email: "dan@example.com", address: "40 Oak Ave",
    start: "2099-01-06T17:00:00+00:00", website: "" });
});

test("Booked: a time taken a moment ago reloads the times", async ({ page }) => {
  let gets = 0;
  await fakeApi(page, {
    "GET /v1/public/booking/abcdefghjk": () => (gets++, PUBLIC),
    "POST /v1/public/booking/abcdefghjk": () => fail(409, "That time was just taken. Pick another one."),
  });
  await page.goto(`${BOOKED}/b/?c=abcdefghjk`);
  await page.getByRole("listbox", { name: "Times" }).getByRole("option").first().click();
  await page.getByLabel("Name").fill("Dan Wu");
  await page.getByLabel(/Email/).fill("dan@example.com");
  await page.getByLabel("Address").fill("40 Oak Ave");
  await page.getByRole("button", { name: /^Book / }).click();
  await expect(page.getByText("That time was just taken. Pick another one.")).toBeVisible();
  await expect.poll(() => gets).toBe(2);
});

test("Booked: cancel from the email link, and a broken booking link says so", async ({ page }) => {
  const calls = await fakeApi(page, { "POST /v1/public/booking-cancel": () => ({ ok: true }) });
  await page.goto(`${BOOKED}/b/cancel/?t=tok123`);
  await page.getByRole("button", { name: "Yes, cancel it" }).click();
  await expect(page.getByRole("heading", { name: "Booking cancelled" })).toBeVisible();
  expect(calls[0].body).toEqual({ token: "tok123" });
  await page.goto(`${BOOKED}/b/?c=nope`);
  await expect(page.getByRole("heading", { name: "This booking link isn't working" })).toBeVisible();
});

test("booked.hsfinest.com sends reps to FirstKnock (only the customer pages stay)", async ({ page }) => {
  await page.route("https://firstknock.hsfinest.com/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<h1>FirstKnock</h1>" }));
  await page.goto(`${BOOKED}/`);
  await expect(page).toHaveURL("https://firstknock.hsfinest.com/bookings/");
  await page.goto(`${BOOKED}/settings/`);
  await expect(page).toHaveURL("https://firstknock.hsfinest.com/bookings/hours/");
});
