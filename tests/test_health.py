import unittest
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import health
    from api.auth import get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",),
                        smtp_host="smtp.example", smtp_pass="pw", smtp_from="FirstKnock <noreply@example.com>",
                        digest_secret="s3cret", web_url="https://fk.example", health_alert_email="ops@example.com")
except ImportError:  # API deps are optional for the Streamlit app's CI
    health = None


def boom():
    raise RuntimeError("Palo Alto's file changed")


def checks():
    return [health.Check("Palo Alto permits", lambda: 63, 10, "dashboard 7712"),
            health.Check("San Jose permits", lambda: 2, 5),
            health.Check("Local news", boom, 1, "Google News RSS")]


@unittest.skipIf(health is None, "fastapi not installed")
class HealthTests(unittest.TestCase):
    def test_each_source_gets_a_status(self):
        r = health.run(checks())
        self.assertEqual([(x["source"], x["status"], x["count"]) for x in r],
                         [("Palo Alto permits", "ok", 63), ("San Jose permits", "low", 2), ("Local news", "error", 0)])
        self.assertEqual(r[1]["detail"], "2 found; normally at least 5")
        self.assertIn("file changed", r[2]["detail"])
        self.assertEqual([x["source"] for x in health.problems(r)], ["San Jose permits", "Local news"])

    def test_message_names_the_problems_and_what_to_check(self):
        subject, text, body = health.message(health.run(checks()))
        self.assertEqual(subject, "FirstKnock: 2 lead sources need a look")
        self.assertIn("San Jose permits: too few (2 found; normally at least 5)", text)
        self.assertIn("Local news: ERROR", text)
        self.assertIn("Check: Google News RSS", text)
        self.assertIn("Working normally: Palo Alto permits (63)", text)
        self.assertIn("<b>Local news</b>", body)
        one = health.message(health.run(checks()[1:2]))[0]
        self.assertEqual(one, "FirstKnock: 1 lead source needs a look")

    def test_message_escapes_html(self):
        r = health.run([health.Check("<b>x</b>", lambda: 0, 1)])
        self.assertNotIn("<b><b>x</b></b>", health.message(r)[2])
        self.assertIn("&lt;b&gt;x&lt;/b&gt;", health.message(r)[2])

    def test_report_logs_errors_and_emails(self):
        send = mock.Mock()
        with self.assertLogs("health", "ERROR") as logs:
            out = health.report(health.run(checks()), send)
        self.assertEqual(len(logs.records), 2)
        send.assert_called_once()
        self.assertEqual(out["ok"], 1)
        self.assertEqual(out["problems"], ["San Jose permits", "Local news"])
        self.assertTrue(out["emailed"])

    def test_report_holds_the_email_on_dry_run_or_no_address(self):
        send = mock.Mock()
        with self.assertLogs("health", "ERROR"):
            self.assertFalse(health.report(health.run(checks()), send, dry_run=True)["emailed"])
            self.assertFalse(health.report(health.run(checks()), None)["emailed"])
        send.assert_not_called()

    def test_all_ok_sends_nothing(self):
        send = mock.Mock()
        out = health.report(health.run(checks()[:1]), send)
        send.assert_not_called()
        self.assertEqual(out["problems"], [])
        self.assertFalse(out["emailed"])

    def test_failed_email_is_logged_not_raised(self):
        send = mock.Mock(side_effect=OSError("smtp down"))
        with self.assertLogs("health", "ERROR") as logs:
            out = health.report(health.run(checks()), send)
        self.assertFalse(out["emailed"])
        self.assertIn("alert email failed", logs.output[-1])

    def test_every_source_has_a_check(self):
        names = [c.name for c in main.source_checks()]
        self.assertEqual(len(names), 7)
        self.assertIn("Palo Alto permits", names)


@unittest.skipIf(health is None, "fastapi not installed")
class HealthRouteTests(unittest.TestCase):
    def setUp(self):
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.addCleanup(main.app.dependency_overrides.clear)
        p = mock.patch.object(main, "source_checks", side_effect=checks)
        p.start()
        self.addCleanup(p.stop)
        self.client = TestClient(main.app)

    def test_needs_the_secret(self):
        self.assertEqual(self.client.get("/internal/health/sources").status_code, 403)
        self.assertEqual(self.client.get("/internal/health/sources", headers={"X-Digest-Secret": "no"}).status_code, 403)

    def test_check_now_without_emailing(self):
        with mock.patch.object(main.digest, "send_email") as send, self.assertLogs("health", "ERROR"):
            r = self.client.get("/internal/health/sources", headers={"X-Digest-Secret": "s3cret"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["problems"], ["San Jose permits", "Local news"])
        send.assert_not_called()

    def test_alert_emails_the_set_address(self):
        with mock.patch.object(main.digest, "send_email") as send, self.assertLogs("health", "ERROR"):
            r = self.client.get("/internal/health/sources?alert=1", headers={"X-Digest-Secret": "s3cret"})
        self.assertTrue(r.json()["emailed"])
        self.assertEqual(send.call_args.args[1], "ops@example.com")
        self.assertIn("2 lead sources", send.call_args.args[2])


if __name__ == "__main__":
    unittest.main()
