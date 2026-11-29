"""HS Finest Sales Pro / Sales Team: who gets Pro, limits, team checkout, seats and webhooks."""
import unittest
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import auth, billing, cache, crew, payday
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",),
                        stripe_secret_key="sk_test", stripe_price_monthly="price_m", stripe_price_yearly="price_y",
                        stripe_price_team_monthly="price_tm", stripe_price_team_yearly="price_ty")
except ImportError:  # API deps are optional for the Streamlit app's CI
    billing = None

REPS3 = [{"user_id": "m", "role": "manager", "display_name": "M"}] + \
        [{"user_id": f"r{i}", "role": "rep", "display_name": f"R{i}"} for i in range(3)]
PAID = {**({} if billing is None else crew.FREE_PLAN), "plan_status": "active", "stripe_customer_id": "cus_1",
        "stripe_subscription_id": "sub_1", "seats": 3}


@unittest.skipIf(billing is None, "fastapi not installed")
class BillingUnitTests(unittest.TestCase):
    def test_safe_return(self):
        fb = "https://firstknock.hsfinest.com/account/"
        self.assertEqual(billing.safe_return(SETTINGS, "https://payday.hsfinest.com/plan/", fb), "https://payday.hsfinest.com/plan/")
        self.assertEqual(billing.safe_return(SETTINGS, "http://localhost:3000/account/", fb), "http://localhost:3000/account/")
        for bad in ("https://evil.example/x", "http://payday.hsfinest.com/", "https://hsfinest.com.evil.example/", "javascript:alert(1)"):
            self.assertEqual(billing.safe_return(SETTINGS, bad, fb), fb, bad)

    def test_personal_checkout_comes_back_where_it_started(self):
        with mock.patch.object(billing, "_stripe", return_value={"url": "https://checkout"}) as st:
            billing.checkout_url(SETTINGS, "u1", "a@x.com", "year", return_to="https://payday.hsfinest.com/plan/")
        data = st.call_args.args[2]
        self.assertEqual(data["line_items[0][price]"], "price_y")
        self.assertEqual(data["success_url"], "https://payday.hsfinest.com/plan/?upgraded=1")

    def test_trial_only_for_first_subscription(self):
        with mock.patch.object(billing, "_stripe", return_value={"url": "https://checkout"}) as st:
            billing.checkout_url(SETTINGS, "u1", "a@x.com", "month")
        self.assertEqual(st.call_args.args[2]["subscription_data[trial_period_days]"], "7")
        with mock.patch.object(billing, "_stripe", return_value={"url": "https://checkout"}) as st:
            billing.checkout_url(SETTINGS, "u1", "a@x.com", "month", customer_id="cus_old")
        self.assertNotIn("subscription_data[trial_period_days]", st.call_args.args[2])  # paid before: no second trial

    def test_team_checkout(self):
        with mock.patch.object(billing, "_stripe", return_value={"url": "https://checkout"}) as st:
            billing.team_checkout_url(SETTINGS, "t1", "m", "m@x.com", "month", 0)
        data = st.call_args.args[2]
        self.assertEqual(data["line_items[0][price]"], "price_tm")
        self.assertEqual(data["line_items[0][quantity]"], "1")  # at least one seat
        self.assertEqual(data["subscription_data[metadata][team_id]"], "t1")
        self.assertTrue(data["success_url"].startswith("https://crew.hsfinest.com/team/"))

    def test_team_webhooks(self):
        with mock.patch.object(billing, "set_team_plan") as stp, mock.patch.object(billing, "set_plan") as sp:
            billing.handle_event(SETTINGS, {"type": "checkout.session.completed", "data": {"object": {
                "mode": "subscription", "metadata": {"team_id": "t1"}, "customer": "cus_1", "subscription": "sub_1",
                "client_reference_id": "team:t1"}}})
            billing.handle_event(SETTINGS, {"type": "customer.subscription.updated", "data": {"object": {
                "id": "sub_1", "customer": "cus_1", "status": "active", "metadata": {"team_id": "t1"},
                "items": {"data": [{"quantity": 7, "current_period_end": 1800000000}]}}}})
        sp.assert_not_called()  # a team payment never touches the manager's personal plan
        self.assertEqual(stp.call_args_list[0].args[2]["plan_status"], "active")
        self.assertEqual(stp.call_args_list[1].args[2]["seats"], 7)

    def test_sync_seats(self):
        sub = {"status": "active", "items": {"data": [{"id": "si_1", "quantity": 2}]}}
        with mock.patch.object(billing, "_stripe_get", return_value=sub), mock.patch.object(billing, "_stripe") as st:
            self.assertEqual(billing.sync_team_seats(SETTINGS, "sub_1", 5), 5)
        self.assertEqual(st.call_args.args[1], "subscription_items/si_1")
        self.assertEqual(st.call_args.args[2]["quantity"], "5")

    def test_team_pro_lookup(self):
        r = mock.Mock(status_code=200)
        r.json.return_value = [{"team_id": "t1", "crew_teams": {"plan_status": "trialing"}}]
        with mock.patch.object(billing.requests, "get", return_value=r):
            self.assertTrue(billing.team_pro_for_user(SETTINGS, "u1"))
        r.json.return_value = [{"team_id": "t1", "crew_teams": {"plan_status": "canceled"}}]
        with mock.patch.object(billing.requests, "get", return_value=r):
            self.assertFalse(billing.team_pro_for_user(SETTINGS, "u1"))
        with mock.patch.object(billing.requests, "get", return_value=mock.Mock(status_code=400)):
            self.assertFalse(billing.team_pro_for_user(SETTINGS, "u1"))  # migration not run yet

    def test_current_user_gets_pro_from_team(self):
        cache.clear()
        with mock.patch.object(auth, "fetch_supabase_user", return_value={"id": "u1", "email": "R@x.com", "app_metadata": {}}), \
                mock.patch.object(billing, "team_pro_for_user", return_value=True):
            u = auth.current_user("Bearer tok", SETTINGS)
        self.assertTrue(u.pro)
        self.assertEqual(u.plan_source, "team")


@unittest.skipIf(billing is None, "fastapi not installed")
class PlanRouteTests(unittest.TestCase):
    def setUp(self):
        cache.clear()
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def as_user(self, uid="u1", pro=False, source=""):
        main.app.dependency_overrides[current_user] = lambda: User(uid, f"{uid}@x.com", pro=pro, plan_source=source)

    def test_me_names_the_plan(self):
        self.as_user(pro=True, source="team")
        me = self.client.get("/v1/me").json()
        self.assertEqual(me["plan_name"], "HS Finest Sales Pro")
        self.assertEqual(me["plan_source"], "team")
        self.assertEqual(me["trial_days"], 0)
        self.as_user()
        self.assertEqual(self.client.get("/v1/me").json()["trial_days"], 7)

    def test_payday_free_limit(self):
        self.as_user()
        with mock.patch.object(payday, "count_logged_since", return_value=15), mock.patch.object(payday, "create_sale") as cs:
            r = self.client.post("/v1/payday/sales", json={"customer": "A", "commission": 10})
        self.assertEqual(r.status_code, 402)
        cs.assert_not_called()
        self.as_user(pro=True, source="personal")
        with mock.patch.object(payday, "count_logged_since", return_value=99), \
                mock.patch.object(payday, "create_sale", return_value={"id": 1}):
            self.assertEqual(self.client.post("/v1/payday/sales", json={"customer": "A", "commission": 10}).status_code, 200)

    def test_team_members_dont_buy_sales_pro_twice(self):
        self.as_user(pro=True, source="team")
        self.assertEqual(self.client.post("/v1/billing/checkout", json={"interval": "month"}).status_code, 409)

    def test_free_team_caps_reps(self):
        self.as_user("new")
        with mock.patch.object(crew, "team_by_code", return_value={"id": "t1", "name": "T"}), \
                mock.patch.object(crew, "list_members", return_value=REPS3), \
                mock.patch.object(crew, "team_plan", return_value=dict(crew.FREE_PLAN)), \
                mock.patch.object(crew, "add_member") as add:
            r = self.client.post("/v1/crew/join", json={"code": "ABCD2345"})
        self.assertEqual(r.status_code, 402)
        add.assert_not_called()

    def test_paid_team_join_adds_a_seat(self):
        self.as_user("new")
        with mock.patch.object(crew, "team_by_code", return_value={"id": "t1", "name": "T"}), \
                mock.patch.object(crew, "list_members", return_value=REPS3), \
                mock.patch.object(crew, "team_plan", return_value=PAID), \
                mock.patch.object(crew, "add_member") as add, \
                mock.patch.object(crew, "my_membership", return_value=None), \
                mock.patch.object(billing, "sync_team_seats") as sync:
            self.client.post("/v1/crew/join", json={"code": "ABCD2345"})
        add.assert_called_once()
        sync.assert_called_once_with(SETTINGS, "sub_1", 3)

    def test_team_checkout_manager_only(self):
        self.as_user("r0")
        with mock.patch.object(crew, "my_membership", return_value={"team_id": "t1", "role": "rep"}):
            self.assertEqual(self.client.post("/v1/crew/billing/checkout", json={"interval": "month"}).status_code, 403)
        self.as_user("m")
        with mock.patch.object(crew, "my_membership", return_value={"team_id": "t1", "role": "manager"}), \
                mock.patch.object(crew, "team_plan", return_value=dict(crew.FREE_PLAN)), \
                mock.patch.object(crew, "list_members", return_value=REPS3), \
                mock.patch.object(billing, "team_checkout_url", return_value="https://checkout") as tc:
            r = self.client.post("/v1/crew/billing/checkout", json={"interval": "month"})
        self.assertEqual(r.json()["url"], "https://checkout")
        self.assertEqual(tc.call_args.args[5], 3)  # one seat per rep

    def test_cant_delete_a_paying_team(self):
        self.as_user("m")
        with mock.patch.object(crew, "my_membership", return_value={"team_id": "t1", "role": "manager"}), \
                mock.patch.object(crew, "team_plan", return_value=PAID), mock.patch.object(crew, "delete_team") as dt:
            self.assertEqual(self.client.delete("/v1/crew").status_code, 409)
        dt.assert_not_called()


if __name__ == "__main__":
    unittest.main()
