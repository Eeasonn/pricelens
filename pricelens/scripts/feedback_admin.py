"""Open the paired PriceAgent inbox on loopback. No cloud private key goes to the browser."""
import argparse
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socket
import ssl
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PAIR = Path.home() / ".local/state/priceagent/feedback-v1"
ASSETS = Path(__file__).resolve().parent / "web"
OPERATIONS = ("/api/feedback/inbox", "/api/feedback/detail", "/api/feedback/update")
MAX_BODY = 32768
MAX_RESPONSE = 4 * 1024 * 1024
TICKET_SECONDS = 300
SESSION_SECONDS = 2 * 3600
CONTENT_TYPES = {".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2", ".html": "text/html"}


def paired_client(folder):
    """The address is a literal IP. SNI identifies the isolated, pinned admin virtual host only."""
    if folder.is_symlink() or folder.stat().st_mode & 0o077 or (folder / "operator.key").stat().st_mode & 0o077:
        raise ValueError("管理凭据目录权限不正确")
    target = json.loads((folder / "server.json").read_text(encoding="utf-8"))
    address = str(ipaddress.IPv4Address(target["address"]))
    server = "priceagent-review.invalid"
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.load_verify_locations(str(folder / "receiver.crt"))
    context.load_cert_chain(str(folder / "operator.crt"), str(folder / "operator.key"))

    def exchange(path, body):
        if path not in OPERATIONS:
            raise ValueError("无效操作")
        with socket.create_connection((address, 443), timeout=6) as raw:
            with context.wrap_socket(raw, server_hostname=server) as sock:
                sock.settimeout(9)
                client = http.client.HTTPSConnection(server, context=context)
                client.sock = sock
                try:
                    client.request("POST", path, body, {"Content-Type": "application/json", "Connection": "close"})
                    response = client.getresponse()
                    raw_body = response.read(MAX_RESPONSE + 1)
                    if len(raw_body) > MAX_RESPONSE or response.status not in (200, 400, 404, 409, 413, 429):
                        raise ValueError("接收端不可用")
                    data = json.loads(raw_body)
                    if not isinstance(data, dict):
                        raise ValueError("反馈格式无效")
                    return response.status, data
                finally:
                    client.close()
    return exchange


def matches(value, secret):
    return isinstance(value, str) and value.isascii() and bool(secret) and secrets.compare_digest(value, secret)


class Console(ThreadingHTTPServer):
    # Avoid the small default accept backlog when a browser opens multiple font files at once.
    request_queue_size = 32
    daemon_threads = True

    def __init__(self, web, exchange):
        self.web = web
        self.exchange = exchange
        self.lock = threading.Lock()
        self.ticket = secrets.token_urlsafe(32)
        self.session = ""
        self.deadline = time.monotonic() + TICKET_SECONDS
        super().__init__(("127.0.0.1", 0), Handler)
        self.host = "127.0.0.1:" + str(self.server_port)
        self.origin = "http://" + self.host
        self.timeout = 1

    def handle_error(self, request, client_address):
        # Never log request data, session tokens or identifying fields.
        pass

    def grant(self, path, data, authorization):
        with self.lock:
            now = time.monotonic()
            if now >= self.deadline:
                return False
            if path == "/api/review/session" and matches(data.get("ticket"), self.ticket):
                self.ticket = ""
                self.session = secrets.token_urlsafe(32)
                self.deadline = now + SESSION_SECONDS
            elif not self.session or not matches(authorization, "Bearer " + self.session):
                return False
            if path == "/api/review/exit":
                self.session = ""
                self.deadline = 0
                return {"closed": True}
            if path == "/api/review/session":
                return {"session": self.session, "expiresIn": int(self.deadline - now)}
            return True

    def run(self):
        while time.monotonic() < self.deadline:
            self.handle_request()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def reply(self, code, value, mime="application/json"):
        if isinstance(value, dict):
            value = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        self.send_response_only(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(value)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' "
                         "'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; "
                         "frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(value)

    def do_GET(self):
        if self.headers.get_all("Host") != [self.server.host]:
            return self.reply(403, {})
        if self.path == "/":
            path = self.server.web / "feedback-admin.html"
        elif re.fullmatch(r"/assets/[A-Za-z0-9_.-]+\.(?:js|css|woff2)", self.path):
            path = self.server.web / self.path[1:]
        else:
            return self.reply(404, {})
        if not path.is_file() or path.is_symlink() or path.parent.is_symlink():
            return self.reply(404, {})
        self.reply(200, path.read_bytes(), CONTENT_TYPES[path.suffix])

    def do_POST(self):
        if self.headers.get_all("Host") != [self.server.host] or self.headers.get_all("Origin") != [self.server.origin]:
            return self.reply(403, {"error": "请从本机管理入口打开"})
        if self.path not in (*OPERATIONS, "/api/review/session", "/api/review/exit"):
            return self.reply(404, {})
        if self.headers.get_content_type() != "application/json" or "Transfer-Encoding" in self.headers:
            return self.reply(415, {})
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not re.fullmatch("[0-9]{1,8}", lengths[0]) or int(lengths[0]) > MAX_BODY:
            return self.reply(413, {})
        try:
            body = self.rfile.read(int(lengths[0]))
            data = json.loads(body.decode("utf-8"))
            if len(body) != int(lengths[0]) or not isinstance(data, dict):
                return self.reply(400, {})
        except (ValueError, RecursionError):
            return self.reply(400, {})
        auth = self.server.grant(self.path, data, self.headers.get("Authorization"))
        if not auth:
            return self.reply(401, {})
        if isinstance(auth, dict):
            return self.reply(200, auth)
        try:
            code, result = self.server.exchange(self.path, body)
            self.reply(code, result)
        except (ValueError, OSError, http.client.HTTPException, RecursionError):
            self.reply(502, {"error": "无法连接云端反馈管理。请检查网络并刷新，确认保存结果后再试。"})


def main():
    parser = argparse.ArgumentParser(description="PriceAgent 私有反馈管理")
    parser.add_argument("--no-browser", action="store_true", help="只在终端显示一次性本机入口")
    parser.add_argument("--serve", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not (ASSETS / "feedback-admin.html").is_file():
        raise FileNotFoundError()
    channel = paired_client(PAIR)
    if not args.no_browser and not args.serve:
        # Keep the console running when the user closes the Terminal window.
        proc = subprocess.Popen([sys.executable, "-I", "-B", "-X", "utf8", str(Path(__file__).resolve()), "--serve"],
                                start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL)
        with proc.stdout:
            if proc.stdout.readline() != b"opened\n":
                raise OSError()
        print("已打开反馈管理。点击页面右上角「退出」即可结束本次管理。")
        return
    with Console(ASSETS, channel) as service:
        url = service.origin + "/#" + service.ticket
        if args.no_browser:
            print(url, flush=True)
        else:
            subprocess.run(["/usr/bin/open", url], check=True)
            print("opened", flush=True)
            sys.stdout.close()
        service.run()


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        sys.exit("无法打开反馈管理。请使用已配对的 Mac，确认本机管理程序与证书完整。")
