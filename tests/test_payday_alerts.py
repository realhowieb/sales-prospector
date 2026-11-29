import unittest
from datetime import date, datetime, timezone
from unittest import mock

try:
    from api import payday, payday_alerts as a
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    a = None

TODAY = date(2026, 11, 30)
SALES = [{"id": 1, "customer": "MO's Deli", "deal_ref": "A-1042", "sold_on": "2026-11-01", "commission": 2000, "status": "pending",
          "expected_pay_date": "2026-11-01", "paid_on": None},
         {"id": 2, "customer": "Brandon", "sold_on": "2026-11-10", "commission": 400, "status": "pending",
          "expected_pay_date": "2026-11-28", "paid_on": None}]          # no schedule: the sale is one payment
PAYOUTS = [{"id": 10, "sale_id": 1, "label": "At signing", "amount": 200, "expected_on": "2026-11-01", "status": "paid", "paid_on": "2026-11-01"},
           {"id": 11, "sale_id": 1, "label": "At install", "amount": 800, "expected_on": "2026-11-29", "status": "pending", "paid_on": None},
           {"id": 12, "sale_id": 1, "label": "60 days later", "amount": 1000, "expected_on": "2026-12-31", "status": "pending", "paid_on": None}]


@unittest.skipIf(a is None, "fastapi not installed")
class LateAlertTests(unittest.TestCase):
    def test_late_payments(self):
        late = a.late_payments(SALES, PAYOUTS, TODAY)
        self.assertEqual([(p["customer"], p["label"], p["amount"]) for p in late],
                         [("Brandon", "Commission", 400.0), ("MO's Deli", "At install", 800.0)])
        self.assertEqual(a.late_payments(SALES, PAYOUTS, date(2026, 11, 28)), [])  # due today is not late yet

    def test_decide_new_then_weekly_reminder(self):
        late = a.late_payments(SALES, PAYOUTS, TODAY)
        send, new = a.decide(late, {"late_alerts": True, "late_alert_keys": [], "late_alerted_on": None}, TODAY)
        self.assertTrue(send)
        self.assertEqual(new, ["s2@2026-11-28", "p11@2026-11-29"])
        state = {"late_alerts": True, "late_alert_keys": new, "late_alerted_on": "2026-11-30"}
        self.assertEqual(a.decide(late, state, date(2026, 12, 1)), (False, []))   # nothing new, emailed yesterday
        self.assertEqual(a.decide(late, state, date(2026, 12, 7)), (True, []))    # a week later: reminder
        self.assertEqual(a.decide(late, {**state, "late_alerts": False}, date(2026, 12, 7)), (False, []))  # turned off
        self.assertEqual(a.decide([], state, TODAY), (False, []))

    def test_redated_payment_counts_as_new(self):
        moved = [{**p, "expected_on": "2026-12-05"} if p["id"] == 11 else p for p in PAYOUTS]
        late = a.late_payments(SALES, moved, date(2026, 12, 8))
        _, new = a.decide(late, {"late_alert_keys": ["s2@2026-11-28", "p11@2026-11-29"], "late_alerted_on": "2026-12-07"},
                          date(2026, 12, 8))
        self.assertEqual(new, ["p11@2026-12-05"])

    def test_email(self):
        late = a.late_payments(SALES, PAYOUTS, TODAY)
        subject, text, body = a.build_email(late, ["p11@2026-11-29"], TODAY)
        self.assertEqual(subject, "Payday: $800 from MO's Deli is late")
        self.assertIn("2 payments totaling $1,200 are past the expected pay date", text)
        self.assertIn("MO's Deli #A-1042: At install, $800, due Sun Nov 29 (1 day ago) (new)", text)
        self.assertIn("https://payday.hsfinest.com/audit/", text)
        self.assertIn("MO&#x27;s Deli", body)
        self.assertIn("Turn these emails off", body)
        subject, _, _ = a.build_email(late, [], TODAY)
        self.assertEqual(subject, "Payday reminder: $1,200 in commission still hasn't landed")

    def test_run_sends_and_remembers(self):
        state = {"late_alerts": True, "late_alert_keys": [], "late_alerted_on": None}
        from api import digest
        with mock.patch.object(a, "_owners_with_late", return_value={"u-1"}), \
                mock.patch.object(a, "get_state", return_value=state), \
                mock.patch.object(payday, "list_sales", return_value=SALES), \
                mock.patch.object(payday, "list_payouts", return_value=PAYOUTS), \
                mock.patch.object(a, "user_email", return_value="rep@example.com"), \
                mock.patch.object(digest, "send_email") as send, mock.patch.object(a, "save_state") as save:
            report = a.run_all(SETTINGS, now=datetime(2026, 11, 30, 15, tzinfo=timezone.utc))
        self.assertEqual(report["sent"], 1)
        self.assertEqual(send.call_args.args[1], "rep@example.com")
        self.assertEqual(save.call_args.args[2], ["s2@2026-11-28", "p11@2026-11-29"])

    def test_run_before_migration_031(self):
        with mock.patch.object(a, "_owners_with_late", return_value={"u-1"}), mock.patch.object(a, "get_state", return_value=None):
            report = a.run_all(SETTINGS, now=datetime(2026, 11, 30, 15, tzinfo=timezone.utc), dry_run=True)
        self.assertEqual(report["sent"], 0)
        self.assertIn("031", report["errors"][0])


if __name__ == "__main__":
    unittest.main()
