import unittest
from datetime import date
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import limits, route_plan as rp, spots
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    rp = None

TODAY = date(2026, 12, 1)
HERE = {"lat": 37.3177, "lon": -121.9695}


def lead(i, **o):
    return {"id": f"node/{i}", "name": f"Lead {i}", "stage": "New lead", "lat": 37.3177, "lon": -121.9695 + i * 0.01, **o}


@unittest.skipIf(rp is None, "fastapi not installed")
class PlanTests(unittest.TestCase):
    def test_priority(self):
        s = lambda **o: rp.priority(lead(1, **o), TODAY)[0]
        self.assertGreater(s(booking_time="10:30 AM"), s(next_follow_up="2026-11-20"))      # bookings first
        self.assertGreater(s(next_follow_up="2026-11-20"), s(next_follow_up="2026-12-01"))  # overdue beats due today
        self.assertGreater(s(next_follow_up="2026-12-01"), s(stage="Qualified"))            # due beats cold
        self.assertGreater(s(stage="Qualified"), s())
        self.assertEqual(s(outcome="Not interested"), -100)
        self.assertLess(s(next_follow_up="2026-11-20", hours_today="closed"), s())                 # closed today: not worth the trip
        self.assertEqual(rp.priority(lead(1, open_now="Closed for the day"), TODAY)[1], "Closed now: knock another day")
        self.assertGreater(s(outcome="Call: come by", last_contacted="2026-12-01"), s(next_follow_up="2026-12-01"))   # called ahead: they're expecting you
        self.assertEqual(rp.priority(lead(1, outcome="Call: come by", last_contacted="2026-12-01"), TODAY)[1], "Said come by on the phone today")
        self.assertEqual(rp.priority(lead(1, next_follow_up="2026-11-28"), TODAY)[1], "Follow-up 3 days overdue")

    def test_fallback_orders_by_importance_then_distance(self):
        cands = [lead(1), lead(2, next_follow_up="2026-11-30"), lead(3, booking_time="02:00 PM"), lead(4, booking_time="09:30 AM"),
                 lead(5, outcome="Not interested"), lead(6, stage="Qualified"), lead(7, next_follow_up="2026-11-25")]
        out = rp.plan(cands, 5, TODAY, start=HERE, use_ai=False)
        ids = [s["id"] for s in out["stops"]]
        self.assertEqual(ids[:2], ["node/4", "node/3"])                 # bookings by time
        self.assertEqual(set(ids[2:4]), {"node/2", "node/7"})            # then overdue follow-ups
        self.assertNotIn("node/5", ids)
        self.assertEqual(len(ids), 5)
        self.assertEqual(out["by"], "score")

    def test_ai_plan_is_checked(self):
        cands = [lead(1), lead(2, booking_time="09:30 AM"), lead(3, outcome="Not interested"), lead(4)]
        got = {"stops": [{"id": "node/1", "reason": "Fresh", "tier": "normal"}, {"id": "made-up", "reason": "x", "tier": "high"},
                         {"id": "node/3", "reason": "x", "tier": "high"}, {"id": "node/1", "reason": "dupe", "tier": "normal"}],
               "summary": "Close stops first."}
        with mock.patch.object(rp, "ai_plan", return_value=got):
            out = rp.plan(cands, 3, TODAY, start=HERE)
        ids = [s["id"] for s in out["stops"]]
        self.assertEqual(ids[0], "node/2")                               # the dropped booking is put back first
        self.assertEqual(ids.count("node/1"), 1)
        self.assertNotIn("made-up", ids)
        self.assertNotIn("node/3", ids)                                  # not interested, even if the model picks it
        self.assertEqual(len(ids), 3)                                    # topped up from the score
        self.assertEqual(out["by"], "ai")

    def test_ai_failure_falls_back(self):
        with mock.patch.object(rp, "ai_plan", return_value=None):
            self.assertEqual(rp.plan([lead(1), lead(2)], 2, TODAY)["by"], "score")


@unittest.skipIf(rp is None, "fastapi not installed")
class PlanRouteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_route(self):
        body = {"stops": 2, "start": HERE, "today": "2026-12-01", "now": "09:05",
                "candidates": [lead(1), lead(2, next_follow_up="2026-11-30"), lead(3, booking_time="10:30 AM")]}
        with mock.patch.object(spots, "ai_available", return_value=False):
            r = self.client.post("/v1/route-plan", json=body)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual([s["id"] for s in r.json()["stops"]], ["node/3", "node/2"])
        self.assertEqual(self.client.post("/v1/route-plan", json={"candidates": []}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
