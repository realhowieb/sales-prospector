import base64
import unittest
from datetime import date, datetime, timezone
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import closer as c
    from api import aftercare, booked, limits, payday, pipeline
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    c = None

CODE = "abcdefghjkmnpqrs"
PNG = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 64).decode()
BODY = {"title": "Solar install", "customer_name": "Maria Lopez", "customer_email": "maria@example.com", "address": "12 Elm St",
        "items": [{"desc": "Panels", "qty": 10, "price": 400}, {"desc": "Inverter", "qty": 1, "price": 1500}, {"desc": " ", "qty": 1, "price": 9}],
        "discount": 500, "tax_rate": 10, "deposit_due": 1000, "terms": "Net 30", "commission": 1200}


def quote(**over):
    q = {**c.clean_quote(BODY), "id": 9, "code": CODE, "status": "open", "owner_user_id": "u-1", "owner_email": "rep@example.com",
         "signature": None, "signed_at": None}
    q.update(over)
    return q


@unittest.skipIf(c is None, "fastapi not installed")
class CloserLogicTests(unittest.TestCase):
    def test_totals_discount_then_tax(self):
        q = c.clean_quote(BODY)
        self.assertEqual(len(q["items"]), 2)                       # the blank line is dropped
        self.assertEqual((q["subtotal"], q["discount"], q["tax"], q["total"]), (5500, 500, 500, 5500))

    def test_validation(self):
        for bad, msg in ((dict(items=[]), "at least one line"), (dict(customer_name=""), "customer's name"),
                         (dict(deposit_due=99999), "more than the total"), (dict(tax_rate=40), "Tax"),
                         (dict(customer_email="nope"), "email")):
            with self.assertRaises(HTTPException) as e:
                c.clean_quote({**BODY, **bad})
            self.assertIn(msg, e.exception.detail)
        self.assertEqual(c.totals([{"qty": 1, "price": 100}], 500, 0)["total"], 0)   # a discount can't go below zero

    def test_fingerprint_changes_with_what_was_signed(self):
        q = quote()
        h = c.fingerprint(q, "Acme", "Howie")
        self.assertEqual(h, c.fingerprint({**q, "commission": 1, "customer_email": "x@y.z"}, "Acme", "Howie"))  # private fields don't count
        self.assertNotEqual(h, c.fingerprint({**q, "total": 5499}, "Acme", "Howie"))
        self.assertNotEqual(h, c.fingerprint(q, "Other Co", "Howie"))

    def test_signature_must_be_a_small_png(self):
        self.assertEqual(c.check_signature(PNG), PNG)
        for bad in ("", "data:image/jpeg;base64,AAAA", "data:image/png;base64,!!!",
                    "data:image/png;base64," + base64.b64encode(b"GIF89a").decode(),
                    "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 200_000).decode()):
            with self.assertRaises(HTTPException):
                c.check_signature(bad)

    def test_public_view_hides_private_fields(self):
        v = c.public_view(quote(), {"company": "Acme", "rep_name": "Howie"})
        for key in ("commission", "customer_email", "customer_phone", "owner_email", "owner_user_id", "prospect_id", "code", "signature"):
            self.assertNotIn(key, v)
        self.assertEqual(v["company"], "Acme")
        self.assertIn("signature", c.public_view(quote(status="signed", signature=PNG), {}))

    def test_lead_keeps_the_reps_notes(self):
        when = datetime(2026, 11, 30, 20, tzinfo=timezone.utc)
        lead = c.lead_for(quote(), {"name": "Lopez house", "note": "Dog in yard", "next_follow_up": "2026-12-04", "address": "old"}, when)
        self.assertEqual((lead["stage"], lead["name"], lead["next_follow_up"]), ("Won", "Lopez house", "2026-12-04"))
        self.assertTrue(lead["note"].startswith("Dog in yard\nSigned quote"))
        self.assertNotIn("address", lead)                           # keeps the address it had
        self.assertEqual(c.lead_for(quote(), None, when)["address"], "12 Elm St")

    def test_sale_and_signed_day(self):
        q = quote(signed_at="2026-12-01T05:30:00+00:00")             # 9:30 PM Nov 30 in California
        self.assertEqual(c.signed_day(q), date(2026, 11, 30))
        s = c.sale_for(q, c.signed_day(q))
        self.assertEqual((s["sale_amount"], s["commission"], s["deal_ref"], s["customer"]), (5500, 1200, "Q-9", "Maria Lopez"))


@unittest.skipIf(c is None, "fastapi not installed")
class CloserRouteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        self.user = User(id="u-1", email="rep@example.com", pro=False)
        main.app.dependency_overrides[current_user] = lambda: self.user
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_free_quote_limit(self):
        with mock.patch.object(c, "count_month", return_value=c.FREE_QUOTES_PER_MONTH):
            res = self.client.post("/v1/quotes", json=BODY)
        self.assertEqual(res.status_code, 402)

    def test_signed_quote_cant_change(self):
        with mock.patch.object(c, "get_quote", return_value=quote(status="signed")):
            self.assertEqual(self.client.put("/v1/quotes/9", json=BODY).status_code, 409)
            self.assertEqual(self.client.delete("/v1/quotes/9").status_code, 409)

    def test_sign_marks_won_logs_payday_and_emails(self):
        signed = mock.Mock(status_code=200, json=lambda: [{"id": 9}], text="")
        profile = {**c.DEFAULT_PROFILE, "company": "Acme Solar", "rep_name": "Howie"}
        rule = {"id": 3, "is_default": True, "parts": [{"kind": "share", "amount": 50, "when": "signing", "days": 0, "label": "Upfront"},
                                                       {"kind": "share", "amount": 50, "when": "days_after", "days": 30, "label": "Install"}],
                "schedule": None, "clawback_days": 90}
        with mock.patch.object(c, "by_code", return_value=quote()), mock.patch.object(c, "get_profile", return_value=profile), \
                mock.patch.object(c.requests, "patch", return_value=signed) as patch, mock.patch.object(c, "_existing_lead", return_value=None), \
                mock.patch.object(pipeline, "upsert_entry") as upsert, mock.patch.object(c, "_send", return_value=True) as send, \
                mock.patch.object(booked, "owner_is_pro", return_value=True), mock.patch.object(payday, "list_rules", return_value=[rule]), \
                mock.patch.object(payday, "get_rule", return_value=rule), \
                mock.patch.object(payday, "create_sale", return_value={"id": 77}) as create, mock.patch.object(payday, "add_payouts") as payouts, \
                mock.patch.object(aftercare, "get_prefs", return_value=dict(aftercare.DEFAULT_SETTINGS)), \
                mock.patch.object(aftercare, "create_job", return_value={"id": 5, "status_code": "k" * 16}) as job:
            res = self.client.post(f"/v1/public/quote/{CODE}/sign", json={"name": "Maria Lopez", "signature": PNG, "agree": True})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["status"], "signed")
        self.assertNotIn("commission", res.json())
        fields = patch.call_args_list[0].kwargs["json"]
        self.assertEqual((fields["status"], fields["signed_name"]), ("signed", "Maria Lopez"))
        self.assertEqual(len(fields["signed_hash"]), 64)
        self.assertEqual(upsert.call_args.args[2], "quote-9")
        self.assertEqual(upsert.call_args.args[3]["stage"], "Won")
        sale = create.call_args.args[2]
        self.assertEqual((sale["sale_amount"], sale["commission"], sale["rule_id"], sale["deal_ref"]), (5500, 1200, 3, "Q-9"))
        self.assertEqual([p["amount"] for p in payouts.call_args.args[3]], [600, 600])
        self.assertEqual({"json": {"payday_sale_id": 77}}.items() <= patch.call_args_list[-1].kwargs.items(), True)
        self.assertEqual([x.args[1] for x in send.call_args_list], ["maria@example.com", "rep@example.com"])
        self.assertEqual(job.call_args.args[2]["payday_sale_id"], 77)
        _, _, _, text, body = send.call_args_list[0].args   # the customer's email has their install status link
        self.assertIn("/s/?c=" + "k" * 16, text)
        self.assertIn("Your install status", body)
        self.assertNotIn("/s/?c=", send.call_args_list[1].args[3])   # not the rep's

    def test_email_without_a_job_has_no_status_link(self):
        mail = c.emails(quote(), dict(c.DEFAULT_PROFILE), "https://closer.example/q/?c=x")
        self.assertNotIn("where your install stands", mail["customer"][2])
        mail = c.emails(quote(), {**c.DEFAULT_PROFILE, "rep_name": "Howie"}, "https://closer.example/q/?c=x", "https://payday.example/s/?c=y")
        self.assertIn("send Howie a question:\nhttps://payday.example/s/?c=y", mail["customer"][2])

    def test_sign_needs_agreement_name_and_fresh_quote(self):
        with mock.patch.object(c, "by_code", return_value=quote()):
            self.assertEqual(self.client.post(f"/v1/public/quote/{CODE}/sign", json={"name": "M L", "signature": PNG}).status_code, 422)
            self.assertEqual(self.client.post(f"/v1/public/quote/{CODE}/sign", json={"name": "M", "signature": PNG, "agree": True}).status_code, 422)
        with mock.patch.object(c, "by_code", return_value=quote(valid_until="2020-01-01")), mock.patch.object(c, "get_profile", return_value={}):
            self.assertEqual(self.client.post(f"/v1/public/quote/{CODE}/sign", json={"name": "Maria", "signature": PNG, "agree": True}).status_code, 409)
        with mock.patch.object(c, "by_code", return_value=quote(status="signed")):
            self.assertEqual(self.client.post(f"/v1/public/quote/{CODE}/sign", json={"name": "Maria", "signature": PNG, "agree": True}).status_code, 409)

    def test_payday_skipped_at_free_limit_but_signature_stands(self):
        signed = mock.Mock(status_code=200, json=lambda: [{"id": 9}], text="")
        with mock.patch.object(c, "by_code", return_value=quote()), mock.patch.object(c, "get_profile", return_value=dict(c.DEFAULT_PROFILE)), \
                mock.patch.object(c.requests, "patch", return_value=signed), mock.patch.object(c, "_existing_lead", return_value=None), \
                mock.patch.object(pipeline, "upsert_entry"), mock.patch.object(c, "_send", return_value=True), \
                mock.patch.object(booked, "owner_is_pro", return_value=False), \
                mock.patch.object(payday, "count_logged_since", return_value=999), mock.patch.object(payday, "create_sale") as create, \
                mock.patch.object(aftercare, "list_jobs", return_value=[]), mock.patch.object(payday, "list_sales", return_value=[]), \
                mock.patch.object(aftercare, "get_prefs", return_value=dict(aftercare.DEFAULT_SETTINGS)), \
                mock.patch.object(aftercare, "create_job", return_value={"id": 5, "status_code": "k" * 16}) as job:
            res = self.client.post(f"/v1/public/quote/{CODE}/sign", json={"name": "Maria", "signature": PNG, "agree": True})
        self.assertEqual(res.status_code, 200)
        create.assert_not_called()
        self.assertIsNone(job.call_args.args[2]["payday_sale_id"])   # the job still starts, with no sale to pay out on

    def test_bad_code_is_404(self):
        self.assertEqual(self.client.get("/v1/public/quote/nope").status_code, 404)


if __name__ == "__main__":
    unittest.main()
