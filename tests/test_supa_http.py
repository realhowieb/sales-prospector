"""One retry for Supabase hiccups (api/supa_http.py)."""
import unittest
from unittest import mock

import requests as real_requests

from api import supa_http

URL = "https://proj.supabase.co/rest/v1/pipeline_entries"
SERVER = {"apikey": "svc", "Authorization": "Bearer svc", "Content-Type": "application/json"}
USER = {"apikey": "anon", "Authorization": "Bearer user-jwt"}


def resp(status, text=""):
    r = mock.Mock(status_code=status, text=text)
    return r


class SupaHttpTests(unittest.TestCase):
    def setUp(self):
        p = mock.patch.object(supa_http.time, "sleep")
        p.start()
        self.addCleanup(p.stop)

    def run_with(self, *results):
        return mock.patch.object(supa_http._requests, "request", side_effect=list(results))

    def test_server_key_401_is_retried_once_even_for_an_insert(self):
        with self.run_with(resp(401, '{"message":"Invalid API key"}'), resp(201, "[]")) as call, \
                self.assertLogs("supabase", "WARNING") as logs:
            r = supa_http.post(URL, headers=SERVER, json=[{}], timeout=20)
        self.assertEqual(r.status_code, 201)
        self.assertEqual(call.call_count, 2)
        self.assertIn("Invalid API key", logs.output[0])
        self.assertNotIn("owner_user_id", logs.output[0])

    def test_a_users_own_401_is_not_retried(self):
        with self.run_with(resp(401)) as call:
            r = supa_http.get("https://proj.supabase.co/auth/v1/user", headers=USER, timeout=20)
        self.assertEqual(r.status_code, 401)
        self.assertEqual(call.call_count, 1)

    def test_gateway_error_retries_a_read(self):
        with self.run_with(resp(503), resp(200, "[]")) as call:
            r = supa_http.get(URL, headers=SERVER, params={"owner_user_id": "eq.u1"}, timeout=20)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(call.call_count, 2)
        self.assertEqual(call.call_args.kwargs["params"], {"owner_user_id": "eq.u1"})

    def test_gateway_error_retries_an_upsert_but_not_a_plain_insert(self):
        upsert = {**SERVER, "Prefer": "resolution=merge-duplicates,return=representation"}
        with self.run_with(resp(502), resp(201)) as call:
            self.assertEqual(supa_http.post(URL, headers=upsert, json=[{}]).status_code, 201)
        self.assertEqual(call.call_count, 2)
        with self.run_with(resp(502)) as call, self.assertLogs("supabase", "WARNING"):
            self.assertEqual(supa_http.post(URL, headers=SERVER, json=[{}]).status_code, 502)
        self.assertEqual(call.call_count, 1)

    def test_only_one_retry_and_the_final_failure_is_logged(self):
        with self.run_with(resp(401, "bad key"), resp(401, "still bad")) as call, \
                self.assertLogs("supabase", "WARNING") as logs:
            self.assertEqual(supa_http.get(URL, headers=SERVER).status_code, 401)
        self.assertEqual(call.call_count, 2)
        self.assertIn("still bad", logs.output[-1])

    def test_dropped_connection_retries_a_read_not_an_insert(self):
        with self.run_with(real_requests.ConnectionError("reset"), resp(200)) as call:
            self.assertEqual(supa_http.get(URL, headers=SERVER).status_code, 200)
        self.assertEqual(call.call_count, 2)
        with self.run_with(real_requests.ConnectionError("reset")), self.assertRaises(supa_http.RequestException):
            supa_http.post(URL, headers=SERVER, json=[{}])

    def test_client_errors_are_returned_untouched(self):
        with self.run_with(resp(400, "PGRST204 column")) as call:
            self.assertEqual(supa_http.get(URL, headers=SERVER).status_code, 400)
        self.assertEqual(call.call_count, 1)

    def test_other_services_pass_straight_through(self):
        with self.run_with(resp(503)) as call:
            self.assertEqual(supa_http.post("https://api.stripe.com/v1/checkout/sessions", headers=SERVER).status_code, 503)
        self.assertEqual(call.call_count, 1)

    def test_supabase_modules_use_the_retrying_client(self):
        # Read the source rather than import: the smoke job runs without fastapi.
        from pathlib import Path
        api_dir = Path(supa_http.__file__).parent
        for name in ("auth", "pipeline", "spots", "account", "billing", "digest", "miles", "tolls"):
            source = (api_dir / f"{name}.py").read_text()
            self.assertIn("from api import supa_http as requests", source, name)
            self.assertNotIn("\nimport requests\n", source, name)


if __name__ == "__main__":
    unittest.main()
