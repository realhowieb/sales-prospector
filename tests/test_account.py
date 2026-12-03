import unittest
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import account, cache, crew, limits
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",), stripe_secret_key="sk_test")
except ImportError:  # API deps are optional for the Streamlit app's CI
    account = None


def resp(status=200, body=None, text=""):
    r = mock.Mock(status_code=status, text=text)
    r.json.return_value = body if body is not None else []
    return r


@unittest.skipIf(account is None, "fastapi not installed")
class AccountTests(unittest.TestCase):
    user = User("u1", "rep@example.com") if account else None

    def test_export_skips_tables_not_set_up(self):
        def get(url, **kw):
            if url.endswith("/visit_events"):
                return resp(404)
            if url.endswith("/pipeline_entries"):
                return resp(200, [{"prospect_id": "node/1", "owner_user_id": "u1"}])
            return resp(200, [])
        with mock.patch.object(account.requests, "get", side_effect=get) as g:
            out = account.export(SETTINGS, self.user)
        self.assertNotIn("visit_events", out["data"])
        self.assertEqual(out["data"]["pipeline_entries"][0]["prospect_id"], "node/1")
        self.assertEqual(out["account"]["email"], "rep@example.com")
        for call in g.call_args_list:  # every read is scoped to this person
            self.assertTrue(any(v == "eq.u1" for v in call.kwargs["params"].values()))

    def test_delete_blocked_while_managing_a_paid_team(self):
        def get(url, **kw):
            if url.endswith("/crew_members"):
                return resp(200, [{"team_id": "t1", "role": "manager"}])
            return resp(200, [{"plan_status": "active"}])
        with mock.patch.object(account.requests, "get", side_effect=get), \
                mock.patch.object(account.requests, "delete") as d:
            with self.assertRaises(HTTPException) as e:
                account.delete(SETTINGS, self.user, "sub_1")
        self.assertEqual(e.exception.status_code, 409)
        d.assert_not_called()  # nothing cancelled, nothing deleted

    def test_delete_cancels_plan_then_removes_everything(self):
        def get(url, **kw):
            if url.endswith("/crew_members"):
                return resp(200, [{"team_id": "t9", "role": "manager"}])
            return resp(200, [{"plan_status": "free"}])
        deleted = []
        def delete(url, **kw):
            deleted.append((url.rsplit("/", 1)[-1], (kw.get("params") or {})))
            return resp(200)
        with mock.patch.object(account.requests, "get", side_effect=get), \
                mock.patch.object(account.requests, "post", return_value=resp(200, [])), \
                mock.patch.object(account.requests, "delete", side_effect=delete):
            out = account.delete(SETTINGS, self.user, "sub_1")
        names = [n for n, _ in deleted]
        self.assertEqual(names[0], "sub_1")                  # Stripe cancel first
        self.assertEqual(names[1], "crew_teams")            # then the free team they managed
        self.assertIn("pipeline_entries", names)
        self.assertIn("payday_sales", names)
        self.assertIn("littlespark_items", names)
        self.assertEqual(names[-1], "u1")                   # the account itself last
        self.assertEqual(out, {"deleted": True, "subscription_cancelled": True, "teams_deleted": 1})

    def test_delete_removes_littlespark_pictures(self):
        pages = [resp(200, [{"name": "a" * 64 + ".png", "id": "o1"}, {"name": "b" * 64 + ".jpg", "id": "o2"}]), resp(200, [])]
        removed = []
        def delete(url, **kw):
            if url.endswith("/storage/v1/object/littlespark"):
                removed.extend(kw["json"]["prefixes"])
            return resp(200)
        with mock.patch.object(account.requests, "get", return_value=resp(200, [])), \
                mock.patch.object(account.requests, "post", side_effect=pages) as p, \
                mock.patch.object(account.requests, "delete", side_effect=delete) as d:
            account.delete(SETTINGS, self.user)
        self.assertEqual(p.call_args.kwargs["json"]["prefix"], "u1")      # only this person's folder
        self.assertEqual(removed, ["u1/" + "a" * 64 + ".png", "u1/" + "b" * 64 + ".jpg"])
        self.assertTrue(d.call_args.args[0].endswith("/auth/v1/admin/users/u1"))  # the account goes after its pictures

    def test_picture_cleanup_failure_keeps_the_account(self):
        with mock.patch.object(account.requests, "get", return_value=resp(200, [])), \
                mock.patch.object(account.requests, "post", return_value=resp(500, text="boom")), \
                mock.patch.object(account.requests, "delete", return_value=resp(200)) as d:
            with self.assertRaises(HTTPException) as e:
                account.delete(SETTINGS, self.user)
        self.assertEqual(e.exception.status_code, 502)
        self.assertFalse(any("/auth/v1/admin/users/" in c.args[0] for c in d.call_args_list))

    def test_stripe_failure_deletes_nothing(self):
        def delete(url, **kw):
            return resp(500) if "stripe" in url else resp(200)
        with mock.patch.object(account.requests, "get", return_value=resp(200, [])), \
                mock.patch.object(account.requests, "delete", side_effect=delete) as d:
            with self.assertRaises(HTTPException):
                account.delete(SETTINGS, self.user, "sub_1")
        self.assertEqual(d.call_count, 1)


@unittest.skipIf(account is None, "fastapi not installed")
class AccountRouteTests(unittest.TestCase):
    def setUp(self):
        cache.clear()
        limits.reset()
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_delete_needs_confirmation(self):
        main.app.dependency_overrides[current_user] = lambda: User("u1", "a@x.com")
        with mock.patch.object(account, "delete") as d:
            r = self.client.request("DELETE", "/v1/account", json={"confirm": "yes"})
        self.assertEqual(r.status_code, 422)
        d.assert_not_called()

    def test_team_member_subscription_isnt_theirs_to_cancel(self):
        main.app.dependency_overrides[current_user] = lambda: User("u1", "a@x.com", pro=True, plan_source="team", subscription_id="sub_x")
        with mock.patch.object(account, "delete", return_value={"deleted": True}) as d:
            self.client.request("DELETE", "/v1/account", json={"confirm": "DELETE"})
        self.assertEqual(d.call_args.args[2], "")  # only a personal plan is cancelled

    def test_join_attempts_are_limited(self):
        main.app.dependency_overrides[current_user] = lambda: User("u1", "a@x.com")
        with mock.patch.object(crew, "team_by_code", return_value=None):
            codes = [self.client.post("/v1/crew/join", json={"code": f"AAAA{i:04d}"}).status_code for i in range(11)]
        self.assertEqual(codes[:10], [404] * 10)
        self.assertEqual(codes[10], 429)


if __name__ == "__main__":
    unittest.main()
