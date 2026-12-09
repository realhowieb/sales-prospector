import unittest
from datetime import date

try:
    from fastapi import HTTPException

    from api import aftercare as a
except ImportError:  # API deps are optional for the Streamlit app's CI
    a = None

TODAY = date(2026, 12, 8)  # a Tuesday
PREFS = {"cancel_business_days": 3, "unscheduled_days": 7, "hold_days": 14, "email_alerts": True}


def job(**kw):
    base = {"id": 1, "customer_name": "Dana Lee", "signed_on": "2026-12-07", "cancel_window_ends": "2026-12-10",
            "install_on": None, "installed_on": None, "on_hold": False, "held_at": None, "cancelled_on": None,
            "last_contact_at": None, "customer_request_at": None, "payday_sale_id": 9, "status_code": "a" * 16}
    return {**base, **kw}


@unittest.skipIf(a is None, "fastapi not installed")
class BusinessDayTests(unittest.TestCase):
    def test_skips_sundays_only(self):
        self.assertEqual(a.add_business_days(date(2026, 12, 7), 3), date(2026, 12, 10))   # Mon -> Thu
        self.assertEqual(a.add_business_days(date(2026, 12, 10), 3), date(2026, 12, 14))  # Thu -> Fri, Sat, (Sun) Mon
        self.assertEqual(a.add_business_days(date(2026, 12, 12), 1), date(2026, 12, 14))  # Sat -> Mon
        self.assertIsNone(a.cancel_window_end(date(2026, 12, 7), 0))


@unittest.skipIf(a is None, "fastapi not installed")
class StageTests(unittest.TestCase):
    def test_stages_follow_the_dates(self):
        self.assertEqual(a.stage(job(), TODAY), "cooling_off")
        self.assertEqual(a.stage(job(cancel_window_ends="2026-12-07"), TODAY), "sold")
        self.assertEqual(a.stage(job(install_on="2026-12-15"), TODAY), "scheduled")
        self.assertEqual(a.stage(job(install_on="2026-12-15", on_hold=True), TODAY), "on_hold")
        self.assertEqual(a.stage(job(installed_on="2026-12-08", on_hold=True), TODAY), "safe")  # no sale: safe once installed
        self.assertEqual(a.stage(job(installed_on="2026-12-08", cancelled_on="2026-12-08"), TODAY), "cancelled")

    def test_safe_waits_for_the_clawback_window(self):
        sale = {"id": 9, "sold_on": "2026-12-01", "clawback_days": 30, "commission": 800, "status": "pending"}
        j = job(installed_on="2026-12-05")
        self.assertEqual(a.safe_on(j, sale), date(2026, 12, 31))
        self.assertEqual(a.stage(j, TODAY, sale), "installed")
        self.assertEqual(a.stage(j, date(2026, 12, 31), sale), "safe")
        self.assertIsNone(a.safe_on(job(), sale))


@unittest.skipIf(a is None, "fastapi not installed")
class RiskTests(unittest.TestCase):
    def codes(self, j, today=TODAY, sale=None):
        return [r["code"] for r in a.risks(j, today, PREFS, sale)]

    def test_cooling_off_until_contacted(self):
        self.assertEqual(self.codes(job()), ["cooling_off_no_contact"])
        self.assertEqual(self.codes(job(last_contact_at="2026-12-08T18:00:00+00:00")), [])

    def test_install_date_passed(self):
        self.assertEqual(self.codes(job(install_on="2026-12-07")), ["install_passed"])
        self.assertEqual(self.codes(job(install_on="2026-12-08")), [])

    def test_unscheduled_after_n_days(self):
        j = job(signed_on="2026-12-01", cancel_window_ends="2026-12-04")
        self.assertEqual(self.codes(j), ["unscheduled"])
        self.assertEqual(self.codes(j, date(2026, 12, 7)), [])

    def test_long_hold_and_customer_waiting(self):
        j = job(install_on="2026-12-20", on_hold=True, held_at="2026-11-20T17:00:00+00:00",
                customer_request_at="2026-12-08T01:00:00+00:00", last_contact_at="2026-12-07T01:00:00+00:00")
        self.assertEqual(self.codes(j), ["customer_waiting", "long_hold"])

    def test_closed_jobs_have_no_risk(self):
        self.assertEqual(self.codes(job(cancelled_on="2026-12-08")), [])
        self.assertEqual(self.codes(job(installed_on="2026-12-08")), [])


@unittest.skipIf(a is None, "fastapi not installed")
class BoardTests(unittest.TestCase):
    def test_totals_and_commission_at_risk(self):
        sales = [{"id": 9, "sold_on": "2026-12-07", "commission": 800, "status": "pending"},
                 {"id": 10, "sold_on": "2026-12-01", "commission": 500, "status": "pending"}]
        jobs = [job(), job(id=2, payday_sale_id=10, install_on="2026-12-10", last_contact_at="2026-12-02T00:00:00+00:00"),
                job(id=3, payday_sale_id=None, cancelled_on="2026-12-02")]
        b = a.board(jobs, sales, TODAY, PREFS)
        self.assertEqual(b["at_risk"], {"jobs": 1, "commission": 800.0})
        self.assertEqual(b["counts"]["scheduled"], 1)
        self.assertEqual(b["open"], 2)
        self.assertEqual(b["installs_this_week"], 1)
        self.assertEqual(a.open_count(jobs, sales, TODAY), 2)
        self.assertTrue(b["jobs"][0]["status_url"].endswith("/s/?c=" + "a" * 16))

    def test_cancel_status(self):
        self.assertEqual(a.cancel_status({"status": "pending"}, [{"status": "pending"}]), "cancelled")
        self.assertEqual(a.cancel_status({"status": "pending"}, [{"status": "paid"}, {"status": "pending"}]), "clawed_back")
        self.assertEqual(a.cancel_status({"status": "paid"}, []), "clawed_back")


@unittest.skipIf(a is None, "fastapi not installed")
class CleaningTests(unittest.TestCase):
    def test_clean_job(self):
        out = a.clean_job({"customer_name": " Dana ", "signed_on": "2026-12-07", "customer_email": "d@x.co"})
        self.assertEqual(out["customer_name"], "Dana")
        self.assertIsNone(out["install_on"] if "install_on" in out else None)
        with self.assertRaises(HTTPException):
            a.clean_job({"customer_name": "", "signed_on": "2026-12-07"})
        with self.assertRaises(HTTPException):
            a.clean_job({"customer_name": "Dana", "signed_on": "2026-12-07", "customer_email": "nope"})
        self.assertEqual(a.clean_job({"install_on": ""}, partial=True), {"install_on": None})

    def test_settings_and_message(self):
        self.assertEqual(a.clean_settings({})["cancel_business_days"], 3)
        with self.assertRaises(HTTPException):
            a.clean_settings({"cancel_business_days": 99})
        with self.assertRaises(HTTPException):
            a.clean_message({"kind": "spam", "text": "hi"})
        self.assertEqual(a.clean_message({"kind": "reschedule", "text": " Next week? "})["text"], "Next week?")


@unittest.skipIf(a is None, "fastapi not installed")
class FromQuoteAndPublicTests(unittest.TestCase):
    def test_job_from_quote(self):
        q = {"id": 4, "customer_name": "Dana Lee", "title": "Home security", "prospect_id": "quote-4", "customer_phone": "555"}
        j = a.job_from_quote(q, date(2026, 12, 7), 9, PREFS)
        self.assertEqual((j["quote_id"], j["payday_sale_id"], j["cancel_window_ends"]), (4, 9, "2026-12-10"))

    def test_public_view_has_no_money(self):
        v = a.public_view(job(install_on="2026-12-15", commission=800), {"company": "Bay Alarm Co", "rep_name": "Sam", "phone": "555"})
        self.assertEqual(v["customer_first_name"], "Dana")
        self.assertEqual([s["done"] for s in v["steps"]], [True, True, False])
        self.assertNotIn("commission", str(v))
        self.assertNotIn("Payday", str(v))


@unittest.skipIf(a is None, "fastapi not installed")
class EmailTests(unittest.TestCase):
    def test_only_new_items_are_emailed(self):
        rows = a.board([job(), job(id=2, install_on="2026-12-08", last_contact_at="2026-12-08T00:00:00+00:00")], [], TODAY, PREFS)["jobs"]
        items = a.alert_items(rows, TODAY)
        self.assertEqual([i["key"] for i in items], ["1:cooling_off_no_contact", "2:install_today:2026-12-08"])
        self.assertEqual(len(a.decide(items, {"alert_keys": ["1:cooling_off_no_contact"]})), 1)
        self.assertEqual(a.decide(items, {"email_alerts": False}), [])
        subject, text, body = a.build_email(items, 800)
        self.assertIn("2 things", subject)
        self.assertIn("$800", text)


if __name__ == "__main__":
    unittest.main()


try:
    from unittest import mock

    from fastapi.testclient import TestClient

    import api.main as main
    from api import limits, payday
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:
    main = None


@unittest.skipIf(a is None or main is None, "fastapi not installed")
class JobRouteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        self.user = User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[current_user] = lambda: self.user
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)
        self.sale = {"id": 9, "sold_on": "2026-12-07", "customer": "Dana Lee", "commission": 800, "status": "pending",
                     "installed_on": None, "rule_id": None, "sale_amount": 5000, "clawback_days": 30}

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_installed_sets_the_payday_install_date(self):
        installed = job(installed_on="2026-12-08")
        with mock.patch.object(a, "get_job", return_value=job(install_on="2026-12-08")), \
                mock.patch.object(a, "update_job", return_value=installed) as upd, \
                mock.patch.object(main, "_sale_installed") as sale_inst, \
                mock.patch.object(a, "get_prefs", return_value=dict(PREFS)), mock.patch.object(a, "add_event"), \
                mock.patch.object(payday, "list_sales", return_value=[self.sale]):
            r = self.client.post("/v1/payday/jobs/1/installed?today=2026-12-08", json={"installed_on": "2026-12-08"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["stage"], "installed")  # the sale's clawback window isn't over
        upd.assert_called_once()
        sale_inst.assert_called_once_with(SETTINGS, self.user, 9, date(2026, 12, 8))

    def test_installed_in_the_future_is_refused(self):
        r = self.client.post("/v1/payday/jobs/1/installed?today=2026-12-08", json={"installed_on": "2026-12-09"})
        self.assertEqual(r.status_code, 422)

    def test_cancel_claws_back_a_partly_paid_sale(self):
        with mock.patch.object(a, "get_job", return_value=job()), \
                mock.patch.object(a, "update_job", return_value=job(cancelled_on="2026-12-08")), \
                mock.patch.object(payday, "get_sale", return_value=self.sale), \
                mock.patch.object(payday, "list_payouts", return_value=[{"status": "paid"}]), \
                mock.patch.object(main, "_save_sale") as save, \
                mock.patch.object(a, "get_prefs", return_value=dict(PREFS)), mock.patch.object(a, "add_event"), \
                mock.patch.object(payday, "list_sales", return_value=[self.sale]):
            r = self.client.post("/v1/payday/jobs/1/cancel?today=2026-12-08", json={"reason": "Financing fell through"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["stage"], "cancelled")
        self.assertEqual(save.call_args.args[3]["status"], "clawed_back")

    def test_free_plan_caps_open_jobs(self):
        self.user = User(id="u-1", email="rep@example.com", pro=False)
        jobs = [job(id=i, payday_sale_id=None) for i in range(a.FREE_OPEN_JOBS)]
        with mock.patch.object(a, "list_jobs", return_value=jobs), mock.patch.object(payday, "list_sales", return_value=[]):
            r = self.client.post("/v1/payday/jobs?today=2026-12-08", json={"customer_name": "New"})
        self.assertEqual(r.status_code, 402)

    def test_public_status_and_message(self):
        row = {**job(install_on="2026-12-15"), "owner_user_id": "u-1", "owner_email": "rep@example.com"}
        with mock.patch.object(a, "by_code", return_value=row), mock.patch.object(a, "mark_seen") as seen, \
                mock.patch.object(main.closer_mod, "get_profile", return_value={"company": "Bay Alarm Co", "rep_name": "Sam"}):
            r = self.client.get("/v1/public/job/" + "a" * 16)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["company"], "Bay Alarm Co")
        seen.assert_called_once()
        with mock.patch.object(a, "by_code", return_value=row), mock.patch.object(a, "record_message") as rec, \
                mock.patch.object(main.digest, "send_email") as send:
            r = self.client.post("/v1/public/job/" + "a" * 16 + "/message", json={"kind": "reschedule", "text": "Can we do Friday?"})
        self.assertEqual(r.json(), {"ok": True, "emailed": True})
        rec.assert_called_once()
        self.assertIn("wants to reschedule", send.call_args.args[2])
