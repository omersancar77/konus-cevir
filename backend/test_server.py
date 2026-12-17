from http.client import HTTPResponse
from io import BytesIO
import json
from threading import Lock
from types import SimpleNamespace
import unittest

import server


ORIGIN = "chrome-extension://" + "a" * 32
SECRET = "only-test"


class FakeSocket:
    """Run the actual HTTP handler against an independent in-memory socket."""
    def __init__(self, payload):
        self.payload = payload
        self.written = bytearray()

    def makefile(self, mode, _buffering=None):
        assert mode == "rb"
        return BytesIO(self.payload)

    def sendall(self, data):
        self.written.extend(data)

    def settimeout(self, _value):
        pass


class ReadResponse:
    def __init__(self, data):
        self.data = data

    def makefile(self, _mode):
        return BytesIO(self.data)


class EndpointTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.runtime = SimpleNamespace(
            origin=ORIGIN, server_port=8766, token=SECRET.encode(), inference=Lock(),
            last_started=-60_000, translate=self.translate
        )

    def translate(self, body):
        self.calls.append(body)
        return "Merhaba."

    def send(self, overrides=None, method="POST", url="/translate",
             body=server.EBML + b"opus"):
        defaults = {
            "Host": "127.0.0.1:8766", "Origin": ORIGIN, "X-Yerel-Token": SECRET,
            "Content-Type": "audio/webm;codecs=opus", "Content-Length": str(len(body)),
        }
        for key, value in (overrides or {}).items():
            if value is None:
                defaults.pop(key, None)
            else:
                defaults[key] = value
        lines = "\r\n".join(f"{k}: {v}" for k, v in defaults.items())
        wire = f"{method} {url} HTTP/1.1\r\n{lines}\r\n\r\n".encode("ascii") + body
        connection = FakeSocket(wire)
        server.Handler(connection, ("127.0.0.1", 40000), self.runtime)
        response = HTTPResponse(ReadResponse(connection.written))
        response.begin()
        payload = response.read()
        return response.status, response.headers, json.loads(payload) if payload else None

    def test_post_passes_raw_body_and_returns_turkish_json(self):
        status, headers, data = self.send()
        self.assertEqual((status, data), (200, {"text": "Merhaba."}))
        self.assertEqual(headers["Access-Control-Allow-Origin"], ORIGIN)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(self.calls, [server.EBML + b"opus"])

    def test_rejects_wrong_origin_token_host_without_reading_body(self):
        checks = (
            (403, {"Origin": "https://example.org"}),
            (403, {"Origin": None}),
            (403, {"Host": "example.org:8766"}),
            (401, {"X-Yerel-Token": "invalid"}),
            (401, {"X-Yerel-Token": None}),
        )
        for wanted, headers in checks:
            with self.subTest(headers=headers):
                from unittest.mock import patch
                with patch.object(server.Handler, "read_body", side_effect=AssertionError):
                    status, _, payload = self.send(headers)
                self.assertEqual(status, wanted)
                self.assertIn("error", payload)
        self.assertFalse(self.calls)

    def test_rejects_invalid_size_and_type(self):
        for headers, expected in (
            ({"Content-Type": "video/webm"}, 415),
            ({"Content-Length": None}, 411),
            ({"Content-Length": "0"}, 413),
            ({"Content-Length": str(server.LIMIT + 1)}, 413),
            ({"Transfer-Encoding": "chunked"}, 400),
        ):
            self.assertEqual(self.send(headers)[0], expected)
        self.assertFalse(self.calls)
        self.assertEqual(self.send(body=b"x")[0], 400)

    def test_rate_limit_and_single_inference(self):
        with self.runtime.inference:
            self.assertEqual(self.send()[0], 429)
        self.assertEqual(self.send()[0], 200)
        self.assertEqual(self.send()[0], 429)

    def test_preflight_for_exact_origin(self):
        headers = {
            "X-Yerel-Token": None,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, x-yerel-token",
            "Access-Control-Request-Private-Network": "true",
        }
        status, reply, data = self.send(headers, method="OPTIONS", body=b"")
        self.assertEqual(status, 204)
        self.assertIsNone(data)
        self.assertEqual(reply["Access-Control-Allow-Private-Network"], "true")
        headers["Origin"] = "https://example.org"
        self.assertNotIn("Access-Control-Allow-Origin", self.send(headers, method="OPTIONS")[1])

    def test_unexpected_model_error_not_revealed(self):
        def crash(_body):
            raise RuntimeError("sensitive underlying detail")
        self.runtime.translate = crash
        status, _, payload = self.send()
        self.assertEqual(status, 500)
        self.assertNotIn("sensitive", payload["error"])


if __name__ == "__main__":
    unittest.main()
