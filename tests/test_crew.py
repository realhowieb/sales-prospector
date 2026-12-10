import unittest
from datetime import date
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import cache, crew
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    crew = None

TODAY = date(2026, 11, 18)  # a Wednesday
PIPELINE = [
    {"owner_user_id": "a", "prospect_id": "p1", "stage": "Won", "created_at": "2026-11-16T10:00:00+00:00",
     "last_contacted": "2026-11-17", "won_at": "2026-11-17"},          # won, also logged in Payday
    {"owner_user_id": "a", "prospect_id": "p2", "stage": "Won", "created_at": "2026-10-01T10:00:00+00:00",
     "last_contacted": "2026-11-18", "won_at": "2026-11-18"},          # won, not in Payday
    {"owner_user_id": "b", "prospect_id": "p3", "stage": "Contacted", "created_at": "2026-11-18T09:00:00+00:00",
     "last_contacted": "2026-11-18", "won_at": None},
    {"owner_user_id": "b", "prospect_id": "p4", "stage": "New lead", "created_at": "2026-11-02T09:00:00+00:00",
     "last_contacted": None, "won_at": None},                            # last week: not counted
    {"owner_user_id": "x", "prospect_id": "p5", "stage": "Won", "created_at": "2026-11-17", "won_at": "2026-11-17"},
]
SALES = [
    {"owner_user_id": "a", "prospect_id": "p1", "sold_on": "2026-11-17", "commission": 500, "status": "pending"},
    {"owner_user_id": "b", "prospect_id": None, "sold_on": "2026-11-16", "commission": 300, "status": "paid"},
    {"owner_user_id": "b", "prospect_id": None, "sold_on": "2026-11-17", "commission": 900, "status": "cancelled"},
]
MEMBERS = [{"user_id": "a", "display_name": "Ana", "role": "manager", "territory": "North", "email": "ana@x.com"},
           {"user_id": "b", "display_name": "Ben", "role": "rep", "territory": "", "email": "ben@x.com"},
           {"user_id": "c", "display_name": "Cy", "role": "rep", "territory": "", "email": "cy@x.com"}]


@unittest.skipIf(crew is None, "fastapi not installed")
class ScoringTests(unittest.TestCase):
    def test_week_range_starts_monday(self):
        self.assertEqual(crew.period_range("week", TODAY), (date(2026, 11, 16), TODAY))
        self.assertEqual(crew.period_range("month", TODAY), (date(2026, 11, 1), TODAY))
        with self.assertRaises(HTTPException):
            crew.period_range("year", TODAY)

    def test_score_counts_each_close_once(self):
        s = crew.score(["a", "b", "c"], PIPELINE, SALES, date(2026, 11, 16), TODAY)
        self.assertEqual(s["a"], {"doors": 0, "leads_added": 1, "leads_worked": 2, "closes": 2, "commission": 500.0})
        self.assertEqual(s["b"], {"doors": 0, "leads_added": 1, "leads_worked": 1, "closes": 1, "commission": 300.0})
        self.assertEqual(s["c"]["closes"], 0)
        self.assertNotIn("x", s)  # not on the team

    def test_leaderboard_ranks_ties_and_hides_money(self):
        s = crew.score(["a", "b", "c"], PIPELINE, SALES, date(2026, 11, 16), TODAY)
        rows = crew.leaderboard(MEMBERS, s, "leads_added", show_money=False)
        self.assertEqual([(r["name"], r["rank"]) for r in rows], [("Ana", 1), ("Ben", 1), ("Cy", 3)])
        self.assertTrue(all("commission" not in r for r in rows))
        self.assertNotIn("commission", crew.totals(s, show_money=False))
        self.assertEqual(crew.totals(s, show_money=True)["commission"], 800.0)

    def test_idle_manager_left_off_board(self):
        members = MEMBERS + [{"user_id": "m2", "display_name": "Boss", "role": "manager"}]
        s = crew.score(["a", "b", "c", "m2"], PIPELINE, SALES, date(2026, 11, 16), TODAY)
        names = [r["name"] for r in crew.leaderboard(members, s, "closes", show_money=True)]
        self.assertIn("Ana", names)   # a manager who sells is ranked
        self.assertIn("Cy", names)    # an idle rep still shows, at zero
        self.assertNotIn("Boss", names)

    def test_join_codes(self):
        code = crew.new_code()
        self.assertEqual(len(code), 8)
        self.assertEqual(crew.clean_code(" ab-cd 2345 "), "ABCD2345")
        self.assertEqual(crew.clean_code("o0il1"), "")  # look-alike characters are never in codes


@unittest.skipIf(crew is None, "fastapi not installed")
class CrewRouteTests(unittest.TestCase):
    def setUp(self):
        # The tests send ?today=2026-12-08; the server trusts that only within a day of its own clock, so pin it.
        pin = mock.patch.object(main, "local_today", side_effect=lambda t: t or date(2026, 12, 8))
        pin.start()
        self.addCleanup(pin.stop)
        cache.clear()
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)
        self.patches = [
            mock.patch.object(crew, "get_team", return_value={"id": "t1", "name": "Bay Crew", "join_code": "ABCD2345"}),
            mock.patch.object(crew, "list_members", return_value=MEMBERS),
            mock.patch.object(crew, "team_activity", return_value=(PIPELINE, SALES)),
            mock.patch.object(crew, "team_plan", return_value=dict(crew.FREE_PLAN)),
            mock.patch.object(main.visits, "list_visits", return_value=[]),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        main.app.dependency_overrides.clear()

    def as_user(self, uid, role):
        main.app.dependency_overrides[current_user] = lambda: User(uid, f"{uid}@x.com")
        member = {"team_id": "t1", "role": role, "display_name": uid, "territory": ""} if role else None
        return mock.patch.object(crew, "my_membership", return_value=member)

    def test_manager_only(self):
        with mock.patch.object(main.care, "team_jobs", return_value=JOBS) as tj, \
                mock.patch.object(main.care, "team_sales", return_value=JOB_SALES), \
                mock.patch.object(main.care, "team_prefs", return_value={}):
            with self.as_user("b", "rep"):
                self.assertEqual(self.client.get("/v1/crew/jobs").status_code, 403)
            with self.as_user("a", "manager"):
                r = self.client.get("/v1/crew/jobs", params={"today": "2026-12-08"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["totals"]["at_risk"], 2)
        self.assertEqual(tj.call_args.args[1], ["a", "b", "c"])
        self.assertEqual(tj.call_args.args[2], date(2026, 9, 9))

    def test_no_team(self):
        with self.as_user("z", None):
            self.assertEqual(self.client.get("/v1/crew").json(), {"team": None})
            self.assertEqual(self.client.get("/v1/crew/leaderboard").status_code, 404)

    def test_rep_view_hides_code_emails_and_money(self):
        with self.as_user("b", "rep"):
            view = self.client.get("/v1/crew").json()
            self.assertNotIn("join_code", view["team"])
            self.assertTrue(all("email" not in m for m in view["members"]))
            lb = self.client.get("/v1/crew/leaderboard", params={"metric": "commission"}).json()
        self.assertEqual(lb["metric"], "closes")  # reps can't rank by money
        self.assertTrue(all("commission" not in r for r in lb["rows"]))

    def test_manager_view(self):
        with self.as_user("a", "manager"):
            view = self.client.get("/v1/crew").json()
            lb = self.client.get("/v1/crew/leaderboard", params={"metric": "commission", "period": "month"}).json()
        self.assertEqual(view["team"]["join_code"], "ABCD2345")
        self.assertEqual(lb["metric"], "commission")
        self.assertIn("commission", lb["totals"])

    def test_rep_cannot_manage(self):
        with self.as_user("b", "rep"):
            self.assertEqual(self.client.delete("/v1/crew/members/c").status_code, 403)
            self.assertEqual(self.client.post("/v1/crew/code").status_code, 403)
            self.assertEqual(self.client.post("/v1/crew/contests", json={
                "title": "x", "metric": "closes", "starts_on": "2026-11-16", "ends_on": "2026-11-20"}).status_code, 403)

    def test_rep_edits_own_name_but_not_territory(self):
        with self.as_user("b", "rep"), mock.patch.object(crew, "update_member") as upd:
            self.client.put("/v1/crew/members/b", json={"display_name": "Benny", "territory": "Everywhere"})
        upd.assert_called_once_with(SETTINGS, "t1", "b", {"display_name": "Benny"})

    def test_manager_cannot_leave_or_remove_self(self):
        with self.as_user("a", "manager"):
            self.assertEqual(self.client.post("/v1/crew/leave").status_code, 409)
            self.assertEqual(self.client.delete("/v1/crew/members/a").status_code, 409)

    def test_join_with_bad_code(self):
        with self.as_user("z", None), mock.patch.object(crew, "team_by_code", return_value=None):
            r = self.client.post("/v1/crew/join", json={"code": "NOPE1234"})
        self.assertEqual(r.status_code, 404)

    def test_contest_validation(self):
        with self.as_user("a", "manager"):
            r = self.client.post("/v1/crew/contests", json={"title": "x", "metric": "closes",
                                                             "starts_on": "2026-11-20", "ends_on": "2026-11-16"})
            self.assertEqual(r.status_code, 422)
            r = self.client.post("/v1/crew/contests", json={"title": "x", "metric": "bogus",
                                                             "starts_on": "2026-11-16", "ends_on": "2026-11-20"})
            self.assertEqual(r.status_code, 422)

    def test_money_contest_standings_hidden_from_reps(self):
        contest = {"id": 1, "title": "Top earner", "metric": "commission", "starts_on": "2026-11-16",
                   "ends_on": "2099-11-30", "prize": "$200"}
        with self.as_user("b", "rep"), mock.patch.object(crew, "list_contests", return_value=[dict(contest)]):
            c = self.client.get("/v1/crew/contests").json()["contests"][0]
        values = {s["user_id"]: s["value"] for s in c["standings"]}
        self.assertIsNone(values["a"])        # a teammate's dollars: hidden
        self.assertIsNotNone(values["b"])     # your own: shown
        self.assertEqual(c["status"], "live")


if __name__ == "__main__":
    unittest.main()


JOB_TODAY = date(2026, 12, 8)
JOBS = [  # b: one at risk (unscheduled), one cancelled, one installed; c: one installed with an overdue activation
    {"id": 1, "owner_user_id": "b", "customer_name": "Dana Lee", "customer_phone": "555-0101", "customer_email": "d@x.com",
     "address": "1 Elm", "product": "Alarm", "signed_on": "2026-11-20", "cancel_window_ends": "2026-11-24", "install_on": None,
     "installed_on": None, "on_hold": False, "held_at": None, "cancelled_on": None, "last_contact_at": None,
     "customer_request_at": None, "payday_sale_id": 11, "status_code": "a" * 16},
    {"id": 2, "owner_user_id": "b", "customer_name": "Eli Ng", "product": "Alarm", "signed_on": "2026-11-01", "cancelled_on": "2026-11-05",
     "cancel_reason": "Financing fell through", "payday_sale_id": None, "status_code": "b" * 16},
    {"id": 3, "owner_user_id": "b", "customer_name": "Fay Ho", "product": "Alarm", "signed_on": "2026-11-01", "installed_on": "2026-11-05",
     "payday_sale_id": None, "status_code": "c" * 16},
    {"id": 4, "owner_user_id": "c", "customer_name": "Gus Fox", "product": "Alarm", "signed_on": "2026-11-10", "installed_on": "2026-11-20",
     "trade": "security", "steps": {}, "payday_sale_id": 12, "status_code": "d" * 16},
    {"id": 5, "owner_user_id": "x", "customer_name": "Not on team", "signed_on": "2026-12-01", "status_code": "e" * 16},
]
JOB_SALES = [{"id": 11, "owner_user_id": "b", "commission": 400, "status": "pending", "sold_on": "2026-11-20", "clawback_days": 90},
             {"id": 12, "owner_user_id": "c", "commission": 600, "status": "pending", "sold_on": "2026-11-10", "clawback_days": 90}]


@unittest.skipIf(crew is None, "fastapi not installed")
class JobReportTests(unittest.TestCase):
    def test_report(self):
        rep = crew.job_report(MEMBERS, JOBS, JOB_SALES, {}, JOB_TODAY)
        t = rep["totals"]
        self.assertEqual((t["open"], t["at_risk"], t["at_risk_commission"]), (2, 2, 1000.0))
        self.assertEqual((t["signed"], t["cancelled"], t["cancel_rate"]), (4, 1, 0.25))
        self.assertEqual(t["avg_days_to_install"], 7.0)           # (4 + 10) / 2
        ben = next(r for r in rep["reps"] if r["user_id"] == "b")
        self.assertEqual((ben["open"], ben["at_risk"], ben["cancel_rate"], ben["avg_days_to_install"]), (1, 1, round(1 / 3, 3), 4.0))
        self.assertNotIn("a", [r["user_id"] for r in rep["reps"]])  # a manager with no jobs stays off
        self.assertEqual([j["customer_name"] for j in rep["at_risk"]], ["Gus Fox", "Dana Lee"])   # most money first
        self.assertIn("Activated isn't checked off", rep["at_risk"][0]["risks"][0])
        self.assertEqual([j["next_step"] for j in rep["at_risk"]], ["Activated", None])   # no "Next: Installed" on one-step trades
        self.assertTrue(all(k not in j for j in rep["at_risk"] for k in ("customer_phone", "customer_email", "address", "status_code")))
        self.assertEqual(rep["cancel_reasons"], [{"reason": "Financing fell through", "count": 1}])

    def test_uses_each_reps_settings(self):
        rep = crew.job_report(MEMBERS, JOBS[:1], JOB_SALES, {"b": {"unscheduled_days": 30}}, JOB_TODAY)
        self.assertEqual(rep["totals"]["at_risk"], 0)               # Ben flags unscheduled jobs after 30 days

