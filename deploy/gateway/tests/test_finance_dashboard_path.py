"""ADR-0019: the Hub reaches one Finance read, GET /dashboard, through nginx on 9941.

The loopback tests start a real nginx against a stub upstream. They need no root: the
listener and the stub take free ports by rewriting a temporary copy of the config. They
are skipped where no nginx binary exists (``NGINX_BIN``, ``PATH`` or /usr/sbin/nginx).
"""
import http.client
import os
import re
import shutil
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
RAW = (ROOT / "nginx-finance-dashboard.conf").read_text(encoding="utf-8")
CONF = "\n".join(line for line in RAW.splitlines() if not line.lstrip().startswith("#"))

NGINX = os.environ.get("NGINX_BIN") or shutil.which("nginx") or (
    "/usr/sbin/nginx" if os.path.isfile("/usr/sbin/nginx") else None)


def test_only_get_dashboard_is_served():
    assert re.findall(r"listen\s+([^;]+);", CONF) == ["127.0.0.1:9941"]
    assert re.findall(r"location\s+([^{]+?)\s*\{", CONF) == ["= /dashboard", "/"]
    assert re.findall(r"proxy_pass\s+([^;]+);", CONF) == ["http://127.0.0.1:9935/dashboard"]
    assert "if ($request_method != GET) { return 404; }" in CONF
    assert 'proxy_set_header Cookie "";' in CONF and "proxy_cache" not in CONF


def test_only_the_delegation_header_travels_upstream():
    assert "proxy_pass_request_headers off;" in CONF
    assert "proxy_pass_request_body off;" in CONF
    assert 'set $args "";' in CONF
    sent = dict(re.findall(r"proxy_set_header\s+(\S+)\s+([^;]+);", CONF))
    assert sent == {"X-Episteck-Delegation": "$http_x_episteck_delegation",
                    "Cookie": '""', "Content-Length": '""'}


def test_the_figures_are_never_written_to_disk_or_cached():
    assert "proxy_buffering off;" in CONF
    assert "proxy_max_temp_file_size 0;" in CONF
    assert "proxy_store" not in CONF
    assert "proxy_hide_header Cache-Control;" in CONF
    assert 'add_header Cache-Control "no-store" always;' in CONF


def test_the_listener_logs_no_request_and_gives_up_quickly():
    assert re.findall(r"access_log\s+([^;]+);", CONF) == ["off"]
    assert re.findall(r"error_log\s+\S+\s+([^;]+);", CONF) == ["crit"]
    assert "proxy_connect_timeout 3s;" in CONF
    assert "proxy_send_timeout 3s;" in CONF
    assert "proxy_read_timeout 10s;" in CONF


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class _Stub(BaseHTTPRequestHandler):
    def _answer(self):
        self.server.seen.append((self.command, self.path, {k.lower(): v for k, v in self.headers.items()}))
        body = b'{"ok": true}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_HEAD = _answer

    def log_message(self, *args):
        pass


@pytest.fixture
def listener(tmp_path):
    if NGINX is None:
        pytest.skip("nginx binary unavailable")
    stub = ThreadingHTTPServer(("127.0.0.1", 0), _Stub)
    stub.seen = []
    threading.Thread(target=stub.serve_forever, daemon=True).start()
    port = _free_port()

    snippet = RAW
    for old, new in (
        ("listen 127.0.0.1:9941;", f"listen 127.0.0.1:{port};"),
        ("http://127.0.0.1:9935/", f"http://127.0.0.1:{stub.server_port}/"),
        ("/var/log/nginx/error.log", f"{tmp_path.as_posix()}/listener-error.log"),
    ):
        assert old in snippet
        snippet = snippet.replace(old, new)
    (tmp_path / "finance.conf").write_text(snippet, encoding="utf-8")
    temp_paths = "".join(
        f"{name}_temp_path {tmp_path.as_posix()}/{name};"
        for name in ("client_body", "proxy", "fastcgi", "uwsgi", "scgi"))
    (tmp_path / "nginx.conf").write_text(
        f"pid {tmp_path.as_posix()}/nginx.pid;\n"
        "events {}\n"
        f"http {{ {temp_paths} include {tmp_path.as_posix()}/finance.conf; }}\n",
        encoding="utf-8")
    process = subprocess.Popen(
        [NGINX, "-e", str(tmp_path / "main-error.log"), "-p", str(tmp_path),
         "-c", str(tmp_path / "nginx.conf"), "-g", "daemon off;"],
        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        deadline = time.monotonic() + 10
        while True:
            assert process.poll() is None, process.stderr.read().decode()
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                assert time.monotonic() < deadline, "nginx did not listen"
                time.sleep(0.05)
        yield port, stub.seen
    finally:
        process.terminate()
        process.wait(timeout=10)
        stub.shutdown()
        stub.server_close()


def _request(port, method, path, headers=None, body=None):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        connection.request(method, path, body=body, headers=headers or {})
        answer = connection.getresponse()
        answer.read()
        return answer.status, answer.headers.get_all("Cache-Control")
    finally:
        connection.close()


def test_loopback_get_dashboard_forwards_the_delegation_and_nothing_else(listener):
    port, seen = listener
    status, cache = _request(port, "GET", "/dashboard?person=PSN-00001", headers={
        "X-Episteck-Delegation": "synthetic-delegation", "Cookie": "session=synthetic",
        "Authorization": "Bearer synthetic", "X-Actor-ID": "PSN-00001"}, body=b"synthetic")
    assert (status, cache) == (200, ["no-store"])
    [(method, path, headers)] = seen
    assert (method, path) == ("GET", "/dashboard")
    assert headers["x-episteck-delegation"] == "synthetic-delegation"
    assert set(headers) <= {"host", "connection", "x-episteck-delegation"}


@pytest.mark.parametrize("method,path", [
    ("POST", "/dashboard"), ("HEAD", "/dashboard"), ("GET", "/"), ("GET", "/overview"),
    ("GET", "/dashboard/"), ("GET", "/dashboard/../overview"),
    ("GET", "/finance/connect/callback"),
])
def test_loopback_everything_else_is_404_and_never_reaches_finance(listener, method, path):
    port, seen = listener
    assert _request(port, method, path) == (404, ["no-store"])
    assert seen == []
