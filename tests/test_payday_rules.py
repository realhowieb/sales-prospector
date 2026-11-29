import unittest
from datetime import date
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import cache, payday
    from api import payday_rules as r
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    r = None

TODAY = date(2026, 11, 29)  # a Sunday
SPLIT = {"name": "Solar", "parts": [{"label": "At signing", "kind": "percent", "amount": 10, "when": "signing", "days": 0},
                                     {"label": "At install", "kind": "percent", "amount": 10, "when": "days_after", "days": 30}],
         "schedule": {"every": "biweekly", "anchor": "2026-12-04"}, "clawback_days": 90}


@unittest.skipIf(r is None, "fastapi not installed")
class RuleTests(unittest.TestCase):
    def test_reader_handles_the_common_wordings(self):
        a = r.parse_text("10% upfront at signing, 10% when installed 30 days later", TODAY)
        self.assertEqual([(p["kind"], p["amount"], p["when"], p["days"]) for p in a["parts"]],
                         [("percent", 10, "signing", 0), ("percent", 10, "days_after", 30)])
        self.assertEqual(a["parts"][1]["label"], "At install")
        b = r.parse_text("Flat $250 per closed account paid every other Friday", TODAY)
        self.assertEqual(b["parts"][0]["kind"], "flat")
        self.assertEqual(b["schedule"]["every"], "biweekly")
        self.assertEqual(date.fromisoformat(b["schedule"]["anchor"]).weekday(), 4)
        c = r.parse_text("5% at close and 5% after 2 months, 90-day clawback, paid on the 1st and 15th", TODAY)
        self.assertEqual(c["parts"][1]["days"], 60)
        self.assertEqual(c["clawback_days"], 90)
        self.assertEqual(c["schedule"]["every"], "semimonthly")
        d = r.parse_text("10% at signing and 40% at install 50% 30 days later", TODAY)
        self.assertEqual([(p["amount"], p["when"], p["days"], p["label"]) for p in d["parts"]],
                         [(10, "signing", 0, "At signing"), (40, "days_after", 30, "At install"), (50, "days_after", 60, "60 days later")])
        e = r.parse_text("$100 upfront, $200 at install 45 days after the sale, $300 30 days later", TODAY)
        self.assertEqual([p["days"] for p in e["parts"]], [0, 45, 75])
        self.assertIsNone(r.parse_text("whenever my manager feels like it", TODAY))
        self.assertIsNone(r.parse_text("150% of the sale", TODAY))  # not a valid percent: don't guess

    def test_commission_splits(self):
        # The user's own wording: percents that add up to 100% split the commission.
        d = r.parse_text("10% at signing and 40% at install 50% 30 days later", TODAY)
        self.assertEqual([p["kind"] for p in d["parts"]], ["share"] * 3)
        self.assertIn("10% of your commission at signing", r.describe(d))
        self.assertEqual([p["kind"] for p in r.parse_text("50% of my commission upfront, 50% after 60 days", TODAY)["parts"]], ["share", "share"])
        self.assertEqual([p["kind"] for p in r.parse_text("50% of the sale at signing, 50% 30 days later", TODAY)["parts"]], ["percent"] * 2)
        # Payments add up to the commission to the cent.
        out = r.plan(20000, date(2026, 11, 24), d, commission=1000.01)
        self.assertEqual([x["amount"] for x in out], [100.0, 400.0, 500.01])
        with self.assertRaises(HTTPException):  # splits must add up to 100%
            r.clean_rule({"parts": [{"kind": "share", "amount": 10}, {"kind": "share", "amount": 40}]})
        with self.assertRaises(HTTPException):  # no mixing splits with % of the sale
            r.clean_rule({"parts": [{"kind": "share", "amount": 100}, {"kind": "percent", "amount": 5}]})

    def test_payments_follow_a_sale_marked_paid_as_a_whole(self):
        sales = [{"id": 1, "customer": "Mo's Deli", "status": "paid", "paid_on": "2026-11-29", "commission": 1300}]
        payouts = [{"id": 10, "sale_id": 1, "label": "At signing", "amount": 520, "expected_on": "2026-11-29", "status": "pending"},
                   {"id": 11, "sale_id": 1, "label": "At install", "amount": 780, "expected_on": "2026-12-29", "status": "pending"}]
        t = r.timeline(sales, payouts, TODAY)
        self.assertEqual(t["landing"]["total"], 0)
        self.assertEqual(t["cleared"]["total"], 1300)

    def test_install_date_moves_the_install_payment_and_later_ones(self):
        rule = r.clean_rule({"parts": [{"kind": "share", "amount": 10, "when": "signing", "label": "At signing"},
                                       {"kind": "share", "amount": 40, "when": "days_after", "days": 30, "label": "At install"},
                                       {"kind": "share", "amount": 50, "when": "days_after", "days": 60, "label": "60 days later"}]})
        guess = r.plan(0, date(2026, 11, 24), rule, 2000)
        self.assertEqual([p["expected_on"] for p in guess], ["2026-11-24", "2026-12-24", "2027-01-23"])
        real = r.plan(0, date(2026, 11, 24), rule, 2000, installed_on=date(2026, 12, 10))
        self.assertEqual([p["expected_on"] for p in real], ["2026-11-24", "2026-12-10", "2027-01-09"])
        self.assertIsNone(r.install_index(r.clean_rule({"parts": [{"kind": "flat", "amount": 250}]})))

    def test_next_payday(self):
        biweekly = {"every": "biweekly", "anchor": "2026-12-04"}
        self.assertEqual(r.next_payday(date(2026, 11, 24), biweekly), date(2026, 12, 4))
        self.assertEqual(r.next_payday(date(2026, 12, 5), biweekly), date(2026, 12, 18))
        self.assertEqual(r.next_payday(date(2026, 11, 20), biweekly), date(2026, 11, 20))  # 14 days before the anchor
        self.assertEqual(r.next_payday(date(2026, 11, 16), {"every": "semimonthly", "anchor": "2026-11-01"}), date(2026, 12, 1))
        self.assertEqual(r.next_payday(date(2027, 2, 2), {"every": "monthly", "anchor": "2026-01-31"}), date(2027, 2, 28))
        self.assertEqual(r.next_payday(date(2026, 11, 24), None), date(2026, 11, 24))

    def test_plan(self):
        rule = r.clean_rule(SPLIT)
        self.assertEqual(r.plan(20000, date(2026, 11, 24), rule), [
            {"label": "At signing", "amount": 2000.0, "expected_on": "2026-12-04"},
            {"label": "At install", "amount": 2000.0, "expected_on": "2027-01-01"}])
        self.assertIn("every other Friday", r.describe(rule))
        self.assertIn("90 days", r.describe(rule))

    def test_clean_rule_rejects_nonsense(self):
        with self.assertRaises(HTTPException):
            r.clean_rule({"parts": []})
        with self.assertRaises(HTTPException):
            r.clean_rule({"parts": [{"kind": "percent", "amount": 120}]})

    def test_timeline_buckets(self):
        sales = [{"id": 1, "customer": "Lopez", "sold_on": "2026-11-24", "status": "pending", "clawback_days": 90, "commission": 4000},
                 {"id": 2, "customer": "Old sale", "sold_on": "2026-06-01", "status": "paid", "paid_on": "2026-11-20", "commission": 500},
                 {"id": 3, "customer": "Kim", "sold_on": "2026-11-01", "status": "pending", "expected_pay_date": "2026-11-20", "commission": 700}]
        payouts = [{"id": 10, "sale_id": 1, "label": "At signing", "amount": 2000, "expected_on": "2026-11-27", "status": "paid", "paid_on": "2026-11-27"},
                   {"id": 11, "sale_id": 1, "label": "At install", "amount": 2000, "expected_on": "2027-01-01", "status": "pending"}]
        t = r.timeline(sales, payouts, TODAY)
        self.assertEqual(t["cleared"]["total"], 2500.0)            # Lopez's signing payment + the old sale
        self.assertEqual(t["landing"]["total"], 2700.0)
        self.assertEqual(t["landing"]["late_total"], 700.0)        # Kim was due Nov 20
        self.assertEqual(t["landing"]["next"]["date"], "2026-11-20")
        self.assertEqual(t["at_risk"]["sales"][0]["paid_at_risk"], 2000.0)
        self.assertEqual(t["at_risk"]["sales"][0]["until"], "2027-02-22")

    def test_audit(self):
        sales = [{"id": 1, "customer": "Lopez", "deal_ref": "SO-1182", "sold_on": "2026-11-24", "status": "pending"}]
        payouts = [{"id": 10, "sale_id": 1, "label": "At signing", "amount": 2000, "expected_on": "2026-12-04", "status": "paid", "paid_on": "2026-12-04"},
                   {"id": 11, "sale_id": 1, "label": "Bonus", "amount": 400, "expected_on": "2026-12-04", "status": "pending"},
                   {"id": 12, "sale_id": 1, "label": "At install", "amount": 2000, "expected_on": "2027-01-01", "status": "pending"}]
        a = r.audit(sales, payouts, date(2026, 11, 21), date(2026, 12, 4))
        self.assertEqual((a["expected"], a["received"], a["missing"], a["missing_count"]), (2400.0, 2000.0, 400.0, 1))
        self.assertEqual(a["rows"][0]["deal_ref"], "SO-1182")

    def test_ai_reader_off_without_a_key(self):
        with mock.patch.dict("os.environ", {}, clear=True):
            self.assertIsNone(r.ai_parse("odd wording", TODAY))


@unittest.skipIf(r is None, "fastapi not installed")
class RuleRouteTests(unittest.TestCase):
    def setUp(self):
        cache.clear()
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        main.app.dependency_overrides[current_user] = lambda: User("u1", "a@x.com", pro=True)
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_sale_with_a_rule_gets_scheduled_payments(self):
        rule = {**r.clean_rule(SPLIT), "id": 5}
        with mock.patch.object(payday, "get_rule", return_value=rule), \
                mock.patch.object(payday, "create_sale", side_effect=lambda s, u, sale, pid: {**sale, "id": 77}) as cs, \
                mock.patch.object(payday, "add_payouts") as add:
            res = self.client.post("/v1/payday/sales", json={"customer": "Lopez", "sale_amount": 20000, "sold_on": "2026-11-24",
                                                              "rule_id": 5, "deal_ref": "SO-1182"})
        self.assertEqual(res.status_code, 200)
        sale = cs.call_args.args[2]
        self.assertEqual(sale["commission"], 4000.0)          # the rule decides the commission
        self.assertEqual(sale["expected_pay_date"], "2026-12-04")
        self.assertEqual(sale["clawback_days"], 90)
        self.assertEqual(sale["deal_ref"], "SO-1182")
        self.assertEqual([p["amount"] for p in add.call_args.args[3]], [2000.0, 2000.0])

    def test_sale_with_a_split_rule_splits_the_commission_entered(self):
        rule = {**r.clean_rule({"name": "Solar", "parts": [{"kind": "share", "amount": 10, "when": "signing"},
                                                            {"kind": "share", "amount": 40, "when": "days_after", "days": 30},
                                                            {"kind": "share", "amount": 50, "when": "days_after", "days": 60}]}), "id": 6}
        with mock.patch.object(payday, "get_rule", return_value=rule), \
                mock.patch.object(payday, "create_sale", side_effect=lambda s, u, sale, pid: {**sale, "id": 78}) as cs, \
                mock.patch.object(payday, "add_payouts") as add:
            res = self.client.post("/v1/payday/sales", json={"customer": "Lopez", "sale_amount": 20000, "commission": 2000,
                                                              "sold_on": "2026-11-24", "rule_id": 6})
            missing = self.client.post("/v1/payday/sales", json={"customer": "Lopez", "sale_amount": 20000, "sold_on": "2026-11-24", "rule_id": 6})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(cs.call_args_list[0].args[2]["commission"], 2000.0)
        self.assertEqual([(p["amount"], p["expected_on"]) for p in add.call_args.args[3]],
                         [(200.0, "2026-11-24"), (800.0, "2026-12-24"), (1000.0, "2027-01-23")])
        self.assertEqual(missing.status_code, 422)
        self.assertIn("Enter your commission", missing.json()["detail"])

    def test_installed_route_redates_pending_payments(self):
        rule = {**r.clean_rule({"parts": [{"kind": "share", "amount": 10, "when": "signing", "label": "At signing"},
                                          {"kind": "share", "amount": 90, "when": "days_after", "days": 30, "label": "At install"}]}), "id": 6}
        row = {"id": 9, "customer": "Mo's Deli", "sold_on": "2026-11-24", "sale_amount": 0, "commission": 2000, "status": "pending",
               "rule_id": 6, "installed_on": None, "paid_on": None, "expected_pay_date": "2026-11-24", "note": ""}
        paid = [{"id": 1, "sale_id": 9, "label": "At signing", "amount": 200, "status": "paid", "paid_on": "2026-11-24"}]
        with mock.patch.object(payday, "get_sale", return_value=row), \
                mock.patch.object(payday, "get_rule", return_value=rule), \
                mock.patch.object(payday, "list_payouts", return_value=paid), \
                mock.patch.object(payday, "update_sale", side_effect=lambda s, u, i, sale: sale) as upd, \
                mock.patch.object(payday, "delete_payouts"), mock.patch.object(payday, "set_payouts"), \
                mock.patch.object(payday, "add_payouts") as add:
            res = self.client.post("/v1/payday/sales/9/installed", json={"installed_on": "2026-12-03"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(upd.call_args.args[3]["installed_on"], "2026-12-03")
        self.assertEqual([(p["label"], p["amount"], p["expected_on"]) for p in add.call_args.args[3]],
                         [("At install", 1800.0, "2026-12-03")])  # the paid signing payment is left alone

    def test_installed_route_before_migration_030(self):
        with mock.patch.object(payday, "get_sale", return_value={"id": 9, "sold_on": "2026-11-24"}):
            res = self.client.post("/v1/payday/sales/9/installed", json={"installed_on": "2026-12-03"})
        self.assertEqual(res.status_code, 503)
        self.assertIn("030", res.json()["detail"])

    def test_parse_route_uses_reader_first(self):
        with mock.patch.object(r, "ai_parse") as ai:
            res = self.client.post("/v1/payday/rules/parse", json={"text": "10% at signing, 10% 30 days later", "today": "2026-11-29"})
        self.assertEqual(res.json()["source"], "reader")
        ai.assert_not_called()
        with mock.patch.object(r, "ai_parse", return_value=None):
            res = self.client.post("/v1/payday/rules/parse", json={"text": "depends on the moon"})
        self.assertEqual(res.status_code, 422)

    def test_marking_the_last_payment_paid_marks_the_sale_paid(self):
        payouts = [{"id": 10, "sale_id": 1, "label": "A", "amount": 1, "expected_on": "2026-12-04", "status": "paid", "paid_on": "2026-12-04"},
                   {"id": 11, "sale_id": 1, "label": "B", "amount": 1, "expected_on": "2027-01-01", "status": "paid", "paid_on": "2027-01-01"}]
        with mock.patch.object(payday, "get_payout", return_value={**payouts[1], "status": "pending"}), \
                mock.patch.object(payday, "set_payouts"), \
                mock.patch.object(payday, "list_payouts", return_value=payouts), \
                mock.patch.object(payday, "get_sale", return_value={"id": 1, "status": "pending"}), \
                mock.patch.object(payday, "update_sale") as upd:
            res = self.client.put("/v1/payday/payouts/11", json={"status": "paid"})
        self.assertEqual(res.json()["sale_status"], "paid")
        self.assertEqual(upd.call_args.args[3]["status"], "paid")


if __name__ == "__main__":
    unittest.main()
