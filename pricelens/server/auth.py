# ============================================================
# 服务端账号与会话（B0，2026-12-01）。
# - 账号文件 data/accounts.json（data/ 整体 git 忽略）：[{username, salt, hash, role}]，
#   hash = pbkdf2_sha256（200k 次）。文件不存在时生成两个初始管理员 dickson / admin（密码 123）。
# - 角色：admin = 管理台读写；viewer = 预留的只读用户（能登录，写接口 403）。
# - 会话：进程内存；token = secrets.token_urlsafe(32)，12 小时过期；Cookie pl_session
#   （HttpOnly; SameSite=Strict; Path=/）。登出立即作废。服务器重启 = 全部会话失效。
# ============================================================
import hashlib
import hmac
import json
import os
import secrets
import threading
import time

ITERATIONS = 200_000
SESSION_TTL = 12 * 3600
COOKIE = 'pl_session'
ROLES = ('admin', 'viewer')
DEFAULT_ACCOUNTS = (('dickson', '123', 'admin'), ('admin', '123', 'admin'))


def _hash(password, salt):
    return hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), ITERATIONS).hex()


def make_account(username, password, role='admin'):
    if role not in ROLES:
        raise ValueError(f'未知角色：{role}')
    salt = secrets.token_hex(16)
    return {'username': username, 'salt': salt, 'hash': _hash(password, salt), 'role': role}


class Auth:
    def __init__(self, data_dir):
        self.path = os.path.join(data_dir, 'accounts.json')
        self.sessions = {}
        self.lock = threading.Lock()
        if not os.path.exists(self.path):
            os.makedirs(data_dir, exist_ok=True)
            self._write([make_account(u, p, r) for u, p, r in DEFAULT_ACCOUNTS])

    def _write(self, accounts):
        tmp = self.path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(accounts, f, ensure_ascii=False, indent=1)
        os.replace(tmp, self.path)

    def _accounts(self):
        try:
            with open(self.path, encoding='utf-8') as f:
                rows = json.load(f)
        except (OSError, ValueError):
            return []
        return [r for r in rows if isinstance(r, dict) and r.get('username') and r.get('role') in ROLES]

    def login(self, username, password):
        """成功 → (token, {user, role})；失败 → None。账号不存在与密码错误同一返回（不泄露账号是否存在）。"""
        username = str(username or '').strip()
        password = str(password or '')
        acct = next((a for a in self._accounts() if a['username'] == username), None)
        if acct is None:
            _hash(password, secrets.token_hex(16))  # 等时：不让响应时间暴露账号是否存在
            return None
        if not hmac.compare_digest(_hash(password, acct['salt']), acct['hash']):
            return None
        token = secrets.token_urlsafe(32)
        info = {'user': acct['username'], 'role': acct['role']}
        with self.lock:
            self.sessions[token] = {**info, 'expires': time.time() + SESSION_TTL}
        return token, info

    def session(self, token):
        if not token:
            return None
        with self.lock:
            s = self.sessions.get(token)
            if s is None:
                return None
            if s['expires'] < time.time():
                self.sessions.pop(token, None)
                return None
            return {'user': s['user'], 'role': s['role']}

    def logout(self, token):
        with self.lock:
            self.sessions.pop(token, None)


def token_from_cookie(header):
    for part in (header or '').split(';'):
        k, _, v = part.strip().partition('=')
        if k == COOKIE:
            return v
    return None


def set_cookie(token, max_age=SESSION_TTL):
    return f'{COOKIE}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age}'


def clear_cookie():
    return f'{COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
