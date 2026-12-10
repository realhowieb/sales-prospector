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
        # The tests send ?today=2026-12-08; the server trusts that only within a day of its own clock, so pin it.
        pin = mock.patch.object(main, "local_today", side_effect=lambda t: t or date(2026, 12, 8))
        pin.start()
        self.addCleanup(pin.stop)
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


@unittest.skipIf(a is None, "fastapi not installed")
class ReferralLogicTests(unittest.TestCase):
    def test_ready_once_safe_and_not_asked(self):
        safe = job(installed_on="2026-12-01", referral_asked_at=None)
        self.assertTrue(a.enrich(safe, TODAY, PREFS, None)["referral_ready"])
        self.assertFalse(a.enrich({**safe, "referral_asked_at": "2026-12-02T00:00:00Z"}, TODAY, PREFS, None)["referral_ready"])
        sale = {"id": 9, "sold_on": "2026-12-01", "clawback_days": 30, "commission": 800, "status": "pending"}
        self.assertFalse(a.enrich(safe, TODAY, PREFS, sale)["referral_ready"])   # still inside the clawback window
        b = a.board([safe], [], TODAY, PREFS)
        self.assertEqual(b["referral_ready"], 1)
        self.assertIn("1:referral_ready", [i["key"] for i in a.alert_items(b["jobs"], TODAY)])

    def test_message(self):
        link = a.referral_link("abcdefghjk")
        self.assertTrue(link.endswith("/r/?c=abcdefghjk"))
        msg = a.referral_message(job(product="your security system"), link, "a $50 gift card")
        self.assertTrue(msg.startswith("Hi Dana, glad your security system is all set up"))
        self.assertIn("I'll send you a $50 gift card for each friend", msg)
        self.assertTrue(msg.endswith(link))
        self.assertNotIn("thank-you", a.referral_message(job(), link))


@unittest.skipIf(a is None or main is None, "fastapi not installed")
class ReferralRouteTests(unittest.TestCase):
    def setUp(self):
        # The tests send ?today=2026-12-08; the server trusts that only within a day of its own clock, so pin it.
        pin = mock.patch.object(main, "local_today", side_effect=lambda t: t or date(2026, 12, 8))
        pin.start()
        self.addCleanup(pin.stop)
        limits.reset()
        self.user = User(id="u-1", email="rep@example.com", pro=False)
        main.app.dependency_overrides[current_user] = lambda: self.user
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_makes_a_referral_link_once(self):
        installed = job(installed_on="2026-11-01", referrer_id=None, referral_asked_at=None, payday_sale_id=None, product="Home security")
        ref = {"id": 41, "code": "abcdefghjk", "reward": "a $50 gift card", "active": True}
        with mock.patch.object(a, "get_job", return_value=installed), \
                mock.patch.object(main.ref_mod, "list_referrers", side_effect=[[], [ref]]), \
                mock.patch.object(main.ref_mod, "list_referrals", return_value=[{"referrer_id": 41}, {"referrer_id": 7}]), \
                mock.patch.object(main.ref_mod, "create_referrer", return_value=ref) as create, \
                mock.patch.object(a, "update_job", return_value={**installed, "referrer_id": 41, "referral_asked_at": "2026-12-08T00:00:00Z"}) as upd, \
                mock.patch.object(a, "add_event"), mock.patch.object(a, "get_prefs", return_value=dict(PREFS)), \
                mock.patch.object(payday, "list_sales", return_value=[]):
            r = self.client.post("/v1/payday/jobs/1/referral?today=2026-12-08", json={"reward": "a $50 gift card"})
        self.assertEqual(r.status_code, 200, r.text)
        row = create.call_args.args[2]
        self.assertEqual((row["customer_name"], row["reward"]), ("Dana Lee", "a $50 gift card"))
        self.assertEqual(upd.call_args.args[3]["referrer_id"], 41)
        out = r.json()
        self.assertFalse(out["referral_ready"])
        self.assertEqual(out["referral"]["friends"], 1)
        self.assertTrue(out["referral"]["message"].endswith("/r/?c=abcdefghjk"))

    def test_refuses_before_install_and_before_migration(self):
        with mock.patch.object(a, "get_job", return_value=job(referrer_id=None)):
            self.assertEqual(self.client.post("/v1/payday/jobs/1/referral", json={}).status_code, 409)
        with mock.patch.object(a, "get_job", return_value=job(installed_on="2026-11-01")):   # no 039 columns
            self.assertEqual(self.client.post("/v1/payday/jobs/1/referral", json={}).status_code, 503)

    def test_free_link_limit(self):
        installed = job(installed_on="2026-11-01", referrer_id=None, referral_asked_at=None)
        on = [{"id": i, "active": True} for i in range(3)]
        with mock.patch.object(a, "get_job", return_value=installed), mock.patch.object(main.ref_mod, "list_referrers", return_value=on):
            self.assertEqual(self.client.post("/v1/payday/jobs/1/referral", json={}).status_code, 402)


@unittest.skipIf(a is None, "fastapi not installed")
class ColumnFallbackTests(unittest.TestCase):
    def test_falls_back_without_migration_039(self):
        a._extra.update(tier=0, checked=0.0)
        missing = mock.Mock(status_code=400, text='column aftercare_jobs.referrer_id does not exist')
        ok = mock.Mock(status_code=200, text="[]")
        calls = []
        r = a._with_fields(lambda f: calls.append(f) or (missing if "referrer_id" in f else ok))
        self.assertIs(r, ok)
        self.assertEqual(len(calls), 4)   # 041 columns, then 040, then 039, then the original ones
        a._with_fields(lambda f: calls.append(f) or ok)
        self.assertNotIn("referrer_id", calls[-1])   # remembered, no wasted request
        a._extra.update(tier=0, checked=0.0)


@unittest.skipIf(a is None, "fastapi not installed")
class ReviewLogicTests(unittest.TestCase):
    def test_ready_message_and_link_check(self):
        safe = job(installed_on="2026-12-01", referral_asked_at="2026-12-02T00:00:00Z", review_asked_at=None)
        row = a.enrich(safe, TODAY, PREFS, None)
        self.assertTrue(row["review_ready"])
        self.assertFalse(a.enrich({k: v for k, v in safe.items() if k != "review_asked_at"}, TODAY, PREFS, None)["review_ready"])  # before 040
        self.assertEqual(a.board([safe], [], TODAY, PREFS)["review_ready"], 1)
        msg = a.review_message(job(product="your security system"), "https://g.page/r/abc/review")
        self.assertTrue(msg.startswith("Hi Dana, thanks again for choosing me for your security system!"))
        self.assertTrue(msg.endswith("https://g.page/r/abc/review"))
        self.assertEqual(a.clean_settings({"review_url": " https://g.page/r/abc/review "})["review_url"], "https://g.page/r/abc/review")
        self.assertEqual(a.clean_settings({})["review_url"], "")
        with self.assertRaises(HTTPException):
            a.clean_settings({"review_url": "g.page/review"})

    def test_email_one_line_for_both_and_only_with_a_link(self):
        both = a.board([job(installed_on="2026-12-01", referral_asked_at=None, review_asked_at=None)], [], TODAY, PREFS)["jobs"]
        items = a.alert_items(both, TODAY, {"review_url": "https://g.page/r/abc/review"})
        self.assertEqual([(i["key"], i["extra_keys"]) for i in items], [("1:referral_ready", ["1:review_ready"])])
        self.assertIn("a referral and a review", items[0]["text"])
        self.assertNotIn("review", a.alert_items(both, TODAY, {})[0]["text"])      # no link set: referral only
        review_only = a.board([job(installed_on="2026-12-01", referral_asked_at="2026-12-02T00:00:00Z", review_asked_at=None)], [], TODAY, PREFS)["jobs"]
        self.assertEqual([i["key"] for i in a.alert_items(review_only, TODAY, {"review_url": "https://x.co/r"})], ["1:review_ready"])
        self.assertEqual(a.alert_items(review_only, TODAY, {}), [])


@unittest.skipIf(a is None or main is None, "fastapi not installed")
class ReviewRouteTests(unittest.TestCase):
    def setUp(self):
        # The tests send ?today=2026-12-08; the server trusts that only within a day of its own clock, so pin it.
        pin = mock.patch.object(main, "local_today", side_effect=lambda t: t or date(2026, 12, 8))
        pin.start()
        self.addCleanup(pin.stop)
        limits.reset()
        self.user = User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[current_user] = lambda: self.user
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_marks_asked_once(self):
        installed = job(installed_on="2026-11-01", referral_asked_at=None, review_asked_at=None, payday_sale_id=None)
        prefs = {**PREFS, "review_url": "https://g.page/r/abc/review"}
        with mock.patch.object(a, "get_job", return_value=installed), \
                mock.patch.object(a, "update_job", return_value={**installed, "review_asked_at": "2026-12-08T00:00:00Z"}) as upd, \
                mock.patch.object(a, "add_event") as ev, mock.patch.object(a, "get_prefs", return_value=prefs), \
                mock.patch.object(payday, "list_sales", return_value=[]):
            r = self.client.post("/v1/payday/jobs/1/review-asked?today=2026-12-08")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertIn("review_asked_at", upd.call_args.args[3])
        ev.assert_called_once()
        self.assertFalse(r.json()["review_ready"])
        self.assertTrue(r.json()["review"]["message"].endswith("https://g.page/r/abc/review"))

    def test_refuses_before_install_and_before_migration(self):
        with mock.patch.object(a, "get_job", return_value=job(review_asked_at=None)):
            self.assertEqual(self.client.post("/v1/payday/jobs/1/review-asked").status_code, 409)
        with mock.patch.object(a, "get_job", return_value=job(installed_on="2026-11-01")):
            self.assertEqual(self.client.post("/v1/payday/jobs/1/review-asked").status_code, 503)

    def test_review_link_needs_migration_to_save(self):
        missing = mock.Mock(status_code=400, text="column aftercare_settings.review_url does not exist")
        with mock.patch.object(a.requests, "post", return_value=missing):
            r = self.client.put("/v1/payday/jobs-settings", json={**PREFS, "review_url": "https://g.page/r/abc/review"})
        self.assertEqual(r.status_code, 503)



@unittest.skipIf(a is None, "fastapi not installed")
class TradeStepLogicTests(unittest.TestCase):
    def test_steps_follow_the_trade(self):
        solar = job(trade="solar", steps={"survey": "2026-12-08"}, install_on="2026-12-20")
        row = a.enrich(solar, TODAY, PREFS, None)
        self.assertEqual([s["key"] for s in row["step_list"]], ["survey", "permit", "install", "inspection", "pto"])
        self.assertEqual(row["next_step"], "Permit approved")
        self.assertEqual(row["stage"], "scheduled")                       # the stage still comes from the dates
        self.assertEqual(a.enrich(job(steps={}), TODAY, {**PREFS, "trade": "security"}, None)["next_step"], "Installed")
        self.assertEqual(a.enrich(job(steps={}), TODAY, PREFS, None)["trade_used"], "general")
        self.assertIsNone(a.enrich(job(), TODAY, PREFS, None)["step_list"])   # before migration 041
        # installing counts the steps before it as done
        done = a.job_steps(job(trade="solar", steps={}, installed_on="2026-12-08"), "solar")
        self.assertEqual([s["done"] for s in done], [True, True, True, False, False])

    def test_overdue_step_after_install_is_a_risk(self):
        sec = job(trade="security", steps={}, installed_on="2026-11-30", signed_on="2026-11-20")
        sale = {"clawback_days": 90, "sold_on": "2026-11-20", "status": "pending", "commission": 500}
        codes = [r["code"] for r in a.risks(sec, TODAY, PREFS, sale)]
        self.assertEqual(codes, ["step_overdue:activated"])
        self.assertIn("ago and Activated isn't checked off yet", a.risks(sec, TODAY, PREFS, sale)[0]["text"])
        self.assertEqual(a.risks({**sec, "steps": {"activated": "2026-12-01"}}, TODAY, PREFS, sale), [])
        self.assertEqual(a.risks({**sec, "installed_on": "2026-12-05"}, TODAY, PREFS, sale), [])   # under 7 days

    def test_clean_step_and_trade(self):
        self.assertEqual(a.clean_step("solar", "permit"), {"key": "permit", "label": "Permit approved"})
        for bad in ("install", "activated"):
            with self.assertRaises(HTTPException):
                a.clean_step("solar", bad)
        self.assertEqual(a.clean_settings({"trade": "solar"})["trade"], "solar")
        self.assertEqual(a.clean_settings({})["trade"], "general")
        with self.assertRaises(HTTPException):
            a.clean_settings({"trade": "plumbing"})
        self.assertIsNone(a.clean_job({"trade": ""}, partial=True)["trade"])

    def test_customer_sees_trade_steps(self):
        v = a.public_view(job(steps={"survey": "2026-12-08"}), {}, {"trade": "solar"})
        self.assertEqual([(s["label"], s["done"]) for s in v["steps"]],
                         [("Signed", True), ("Site survey done", True), ("Permit approved", False), ("Install scheduled", False),
                          ("Panels installed", False), ("Inspection passed", False), ("System turned on", False)])
        self.assertEqual([s["label"] for s in a.public_view(job(), {})["steps"]], ["Signed", "Install scheduled", "Installed"])


@unittest.skipIf(a is None or main is None, "fastapi not installed")
class TradeStepRouteTests(unittest.TestCase):
    def setUp(self):
        # The tests send ?today=2026-12-08; the server trusts that only within a day of its own clock, so pin it.
        pin = mock.patch.object(main, "local_today", side_effect=lambda t: t or date(2026, 12, 8))
        pin.start()
        self.addCleanup(pin.stop)
        limits.reset()
        self.user = User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[current_user] = lambda: self.user
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_ticks_and_unticks_a_step(self):
        sec = job(trade="security", steps={}, installed_on="2026-12-01", payday_sale_id=None)
        with mock.patch.object(a, "get_job", return_value=sec), mock.patch.object(a, "get_prefs", return_value=PREFS), \
                mock.patch.object(a, "update_job", side_effect=lambda s, u, i, f: {**sec, **f}) as upd, \
                mock.patch.object(a, "add_event") as ev, mock.patch.object(payday, "list_sales", return_value=[]):
            r = self.client.post("/v1/payday/jobs/1/step?today=2026-12-08", json={"key": "activated"})
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(upd.call_args.args[3], {"steps": {"activated": "2026-12-08"}})
            self.assertIsNone(r.json()["next_step"])
            self.assertEqual(ev.call_args.args[3], "step")
            r = self.client.post("/v1/payday/jobs/1/step?today=2026-12-08", json={"key": "install"})
            self.assertEqual(r.status_code, 422)
            r = self.client.post("/v1/payday/jobs/1/step?today=2026-12-08", json={"key": "activated", "on": "2026-12-09"})
            self.assertEqual(r.status_code, 422)   # not in the future
        with mock.patch.object(a, "get_job", return_value={**sec, "steps": {"activated": "2026-12-02"}}), \
                mock.patch.object(a, "get_prefs", return_value=PREFS), \
                mock.patch.object(a, "update_job", side_effect=lambda s, u, i, f: {**sec, **f}) as upd, \
                mock.patch.object(a, "add_event"), mock.patch.object(payday, "list_sales", return_value=[]):
            self.client.post("/v1/payday/jobs/1/step", json={"key": "activated", "done": False})
            self.assertEqual(upd.call_args.args[3], {"steps": {}})

    def test_needs_migration(self):
        with mock.patch.object(a, "get_job", return_value=job(installed_on="2026-12-01")):
            self.assertEqual(self.client.post("/v1/payday/jobs/1/step", json={"key": "activated"}).status_code, 503)
            self.assertEqual(self.client.put("/v1/payday/jobs/1", json={"trade": "solar"}).status_code, 503)
        missing = mock.Mock(status_code=400, text="column aftercare_settings.trade does not exist")
        with mock.patch.object(a.requests, "post", return_value=missing):
            r = self.client.put("/v1/payday/jobs-settings", json={**PREFS, "trade": "solar"})
        self.assertEqual(r.status_code, 503)
        self.assertIn("041", r.json()["detail"])

    def test_settings_save_falls_back_with_default_trade(self):
        missing = mock.Mock(status_code=400, text="column aftercare_settings.trade does not exist")
        ok = mock.Mock(status_code=201, text="[]")
        posts = []
        with mock.patch.object(a.requests, "post", side_effect=lambda *x, **kw: posts.append(kw["json"][0]) or (missing if "trade" in kw["json"][0] else ok)), \
                mock.patch.object(a, "get_prefs", return_value=PREFS):
            r = self.client.put("/v1/payday/jobs-settings", json={**PREFS, "review_url": "https://g.page/r/x/review"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(posts[-1]["review_url"], "https://g.page/r/x/review")
        self.assertNotIn("trade", posts[-1])
