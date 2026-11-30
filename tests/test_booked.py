import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock
from zoneinfo import ZoneInfo

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import booked as b
    from api import limits, pipeline
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    b = None

PT = ZoneInfo("America/Los_Angeles")
NOW = datetime(2026, 11, 30, 16, 0, tzinfo=timezone.utc)          # Monday 8:00 AM Pacific
PAGE = {"code": "abcdefghjk", "display_name": "Howie", "company": "Acme Solar", "title": "Free solar estimate", "location_kind": "in_person",
        "location_note": "", "duration_min": 60, "buffer_min": 0, "hours": {"0": [["09:00", "12:00"]], "2": [["13:00", "15:00"]]},
        "tz": "America/Los_Angeles", "horizon_days": 7, "notice_hours": 2, "active": True, "user_id": "u-1", "owner_email": "rep@example.com"}


def at(y, m, d, h, mi=0):
    return datetime(y, m, d, h, mi, tzinfo=PT)


@unittest.skipIf(b is None, "fastapi not installed")
class BookedTests(unittest.TestCase):
    def test_open_slots_respect_hours_notice_and_bookings(self):
        taken = [(at(2026, 12, 2, 13), at(2026, 12, 2, 14))]
        days = b.open_slots(PAGE, taken, NOW)
        labels = {d["date"]: [t["label"] for t in d["times"]] for d in days}
        self.assertEqual(labels["2026-11-30"], ["10:00 am", "11:00 am"])  # it is 8 am: 9 am is inside the 2-hour notice
        self.assertEqual(labels["2026-12-02"], ["2:00 pm"])             # 1 pm is taken
        self.assertEqual(labels["2026-12-07"], ["9:00 am", "10:00 am", "11:00 am"])
        self.assertNotIn("2026-12-01", labels)                          # no hours on Tuesdays
        self.assertEqual(days[0]["label"], "Monday, Nov 30")

    def test_buffer_keeps_space_around_bookings(self):
        page = {**PAGE, "duration_min": 30, "buffer_min": 30, "hours": {"0": [["09:00", "12:00"]]}, "notice_hours": 0}
        taken = [(at(2026, 12, 7, 10), at(2026, 12, 7, 10, 30))]
        times = [t["label"] for d in b.open_slots(page, taken, NOW) if d["date"] == "2026-12-07" for t in d["times"]]
        self.assertEqual(times, ["9:00 am", "11:00 am", "11:30 am"])

    def test_check_slot(self):
        start = at(2026, 12, 7, 10)
        self.assertEqual(b.check_slot(PAGE, start, [], NOW), start + timedelta(hours=1))
        with self.assertRaises(HTTPException):
            b.check_slot(PAGE, at(2026, 12, 7, 10, 30), [], NOW)          # not on the grid
        with self.assertRaises(HTTPException):
            b.check_slot(PAGE, start, [(start, start + timedelta(hours=1))], NOW)

    def test_page_and_booking_validation(self):
        page = b.clean_page({"hours": {"0": [["09:00", "17:00"], ["18:00", "17:00"]], "9": [["09:00", "10:00"]]}, "duration_min": 30})
        self.assertEqual(page["hours"], {"0": [["09:00", "17:00"]]})
        for bad in ({"hours": {}}, {"hours": {"0": [["09:00", "10:00"]]}, "duration_min": 7}):
            with self.assertRaises(HTTPException):
                b.clean_page(bad)
        with self.assertRaises(HTTPException):
            b.clean_booking({"name": "Dan", "email": "nope"})
        with self.assertRaises(HTTPException):
            b.clean_booking({"name": "Bot", "email": "b@x.com", "website": "x"})

    def test_lead_and_emails(self):
        person = {"name": "Dan Wu", "email": "dan@example.com", "phone": "650-555-0101", "address": "5 Main St", "note": None}
        start = at(2026, 12, 7, 10)
        lead = b.lead_for(person, PAGE, start)
        self.assertEqual((lead["next_follow_up"], lead["category"], lead["address"]), ("2026-12-07", "Booked: Free solar estimate", "5 Main St"))
        mail = b.emails(PAGE, person, start, "https://booked.hsfinest.com/b/cancel/?t=x")
        to, subject, text, _ = mail["customer"]
        self.assertEqual(to, "dan@example.com")
        self.assertIn("Monday, Dec 7 at 10:00 am", subject)
        self.assertIn("calendar.google.com", text)
        self.assertIn("Cancel here", text)
        self.assertIn("Reminder", b.emails(PAGE, person, start, "u", kind="reminder")["customer"][1])


@unittest.skipIf(b is None, "fastapi not installed")
class BookedRouteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_public_page_shows_open_times_without_the_reps_email(self):
        with mock.patch.object(b, "page_by_code", return_value=PAGE), mock.patch.object(b, "taken", return_value=[]):
            body = self.client.get("/v1/public/booking/abcdefghjk").json()
        self.assertEqual((body["rep"], body["title"]), ("Howie", "Free solar estimate"))
        self.assertNotIn("owner_email", body)
        self.assertTrue(body["days"])

    def test_booking_adds_a_lead_and_emails_both(self):
        start = at(2026, 12, 7, 10)
        posted = mock.Mock(status_code=201, json=lambda: [{"id": 5}], text="")
        with mock.patch.object(b, "page_by_code", return_value=PAGE), mock.patch.object(b, "taken", return_value=[]), \
                mock.patch.object(b, "owner_is_pro", return_value=True), mock.patch.object(b.requests, "post", return_value=posted), \
                mock.patch.object(b.requests, "patch"), mock.patch.object(pipeline, "upsert_entry") as upsert, \
                mock.patch.object(b, "_send", return_value=True) as send, \
                mock.patch.object(b, "datetime", wraps=datetime) as dt:
            dt.now.return_value = NOW
            res = self.client.post("/v1/public/booking/abcdefghjk", json={"start": start.isoformat(), "name": "Dan Wu", "email": "dan@example.com"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["when"], "Monday, Dec 7 at 10:00 am")
        self.assertEqual(upsert.call_args.args[2], "book-5")
        self.assertEqual([c.args[1] for c in send.call_args_list], ["dan@example.com", "rep@example.com"])

    def test_bad_code_is_404(self):
        self.assertEqual(self.client.get("/v1/public/booking/NOPE").status_code, 404)

    def test_free_calendar_full(self):
        with mock.patch.object(b, "page_by_code", return_value=PAGE), mock.patch.object(b, "owner_is_pro", return_value=False), \
                mock.patch.object(b, "count_month", return_value=b.FREE_BOOKINGS_PER_MONTH):
            res = self.client.post("/v1/public/booking/abcdefghjk", json={"start": at(2026, 12, 7, 10).isoformat(), "name": "Dan", "email": "d@x.com"})
        self.assertEqual(res.status_code, 409)


if __name__ == "__main__":
    unittest.main()
