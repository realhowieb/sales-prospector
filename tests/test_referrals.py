import unittest
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import limits, pipeline
    from api import referrals as r
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    r = None

REF = {"id": 4, "code": "abcdefghjk", "customer_name": "Maria Lopez", "reward": "$50 gift card", "active": True,
       "owner_user_id": "u-1", "owner_email": "rep@example.com"}


@unittest.skipIf(r is None, "fastapi not installed")
class ReferralTests(unittest.TestCase):
    def test_codes_are_unguessable_and_plain(self):
        codes = {r.new_code() for _ in range(200)}
        self.assertEqual(len(codes), 200)
        self.assertTrue(all(r.CODE_RE.match(c) for c in codes))
        self.assertFalse(r.CODE_RE.match("short"))

    def test_public_page_shows_only_a_first_name(self):
        self.assertEqual(r.first_name("Maria Lopez"), "Maria")
        self.assertEqual(r.first_name(""), "A customer")

    def test_submission_rules(self):
        ok = r.clean_submission({"name": "Dan Wu", "phone": "650-555-0100", "consent": True})
        self.assertEqual(ok["phone"], "650-555-0100")
        for bad in ({"name": "Dan", "consent": True},                                  # no way to reach them
                    {"name": "Dan", "email": "dan@x.com"},                             # no consent
                    {"name": "Dan", "email": "not-an-email", "consent": True},
                    {"name": "Bot", "email": "b@x.com", "consent": True, "website": "spam.example"}):
            with self.assertRaises(HTTPException):
                r.clean_submission(bad)

    def test_progress_and_reward_owed_on_won(self):
        refs = [{"id": 1, "prospect_id": "ref-1", "reward_status": "none"}, {"id": 2, "prospect_id": "ref-2", "reward_status": "paid"},
                {"id": 3, "prospect_id": "ref-3", "reward_status": "none"}]
        out = r.progress(refs, {"ref-1": "Won", "ref-2": "Won"})
        self.assertEqual([(x["stage"], x["reward_status"]) for x in out],
                         [("Won", "owed"), ("Won", "paid"), ("Removed from pipeline", "none")])

    def test_lead_for(self):
        lead = r.lead_for({"name": "Dan Wu", "phone": "650-555-0100", "email": None, "address": "5 Main St", "note": "Needs cameras"}, REF)
        self.assertEqual((lead["name"], lead["category"], lead["stage"], lead["phone"]), ("Dan Wu", "Referral from Maria Lopez", "New lead", "650-555-0100"))
        self.assertIn("Reward promised: $50 gift card", lead["note"])


@unittest.skipIf(r is None, "fastapi not installed")
class ReferralRouteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        self.pro = False
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=self.pro)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_public_page_and_submit_create_a_pipeline_lead(self):
        with mock.patch.object(r, "referrer_by_code", return_value=REF), \
                mock.patch.object(r, "get_profile", return_value={"display_name": "Howie", "company": "Acme Solar", "blurb": ""}):
            page = self.client.get("/v1/public/referral/abcdefghjk").json()
        self.assertEqual(page, {"customer": "Maria", "rep": "Howie", "company": "Acme Solar", "blurb": ""})
        self.assertNotIn("owner_email", page)
        posted = mock.Mock(status_code=201, json=lambda: [{"id": 12}], text="")
        with mock.patch.object(r, "referrer_by_code", return_value=REF), mock.patch.object(r.requests, "post", return_value=posted), \
                mock.patch.object(r.requests, "patch") as patch, mock.patch.object(pipeline, "upsert_entry") as upsert:
            res = self.client.post("/v1/public/referral/abcdefghjk", json={"name": "Dan Wu", "email": "dan@example.com", "consent": True})
        self.assertEqual(res.status_code, 200)
        owner, pid, lead = upsert.call_args.args[1:]
        self.assertEqual((owner.id, owner.email, pid, lead["category"]), ("u-1", "rep@example.com", "ref-12", "Referral from Maria Lopez"))
        self.assertEqual(patch.call_args.kwargs["json"], {"prospect_id": "ref-12"})

    def test_bad_code_is_404_without_touching_the_database(self):
        with mock.patch.object(r.requests, "get") as get:
            self.assertEqual(self.client.get("/v1/public/referral/NOPE").status_code, 404)
        get.assert_not_called()

    def test_free_link_limit(self):
        with mock.patch.object(r, "list_referrers", return_value=[{"active": True}] * r.FREE_ACTIVE_LINKS):
            res = self.client.post("/v1/referrers", json={"customer_name": "Maria Lopez"})
        self.assertEqual(res.status_code, 402)

    def test_public_submit_is_rate_limited(self):
        with mock.patch.object(r, "submit", return_value={"ok": True}):
            codes = [self.client.post("/v1/public/referral/abcdefghjk", json={"name": "x"}).status_code for _ in range(11)]
        self.assertEqual(codes[-1], 429)


if __name__ == "__main__":
    unittest.main()
