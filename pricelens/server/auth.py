# ============================================================
# 服务端账号与会话（三层 RBAC + 账号管理 + 登录限流）。
# - 账号文件 data/accounts.json（data/ 整体 git 忽略）：
#   [{username, salt, hash, role, displayName, disabled, createdAt, lastLoginAt}]
#   兼容旧 4 键格式（读盘自动补默认字段）；hash = pbkdf2_sha256（200k 次）。
#   文件不存在时生成 4 个初始账号：dickson / admin（管理员）、editor（数据维护员）、viewer（业务访客）。
# - 角色（三层 RBAC）：
#     admin    = 系统管理员（看图 + 数据管理 + 备份恢复 + 账号管理 + 访问运营）
#     operator = 数据维护员（看图 + 数据表/清洁检查读写导出；无备份恢复/账号管理/访问运营）
#     viewer   = 业务访客（看图 + 改自己密码；所有管理台接口 403）
# - 会话：进程内存；token = secrets.token_urlsafe(32)，12 小时过期；Cookie pl_session
#   （HttpOnly; SameSite=Strict; Path=/）。登出 / 停用 / 改角色 / 重置密码立即作废。
# - 防爆破限流：同 (ip, username) 300 秒内连续失败 10 次 → 429 rate_limited。
# ============================================================
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from datetime import datetime

ITERATIONS = 200_000
SESSION_TTL = 12 * 3600
COOKIE = 'pl_session'
ROLES = ('admin', 'operator', 'viewer')
DEFAULT_ACCOUNTS = (
    ('dickson', '123', 'admin', 'Dickson'),
    ('admin', '123', 'admin', '系统管理员'),
    ('editor', '123456', 'operator', '数据维护员'),
    ('viewer', '123456', 'viewer', '业务访客'),
    ('priceagent@agent.com', 'priceagent', 'viewer', '业务访客（PriceAgent）'),
    ('priceagent', '123', 'viewer', '业务访客'),
)

USERNAME_RE = re.compile(r'^[A-Za-z0-9_.@-]{2,64}$')
MIN_PASSWORD_LEN = 6
RATE_LIMIT_MAX_FAILS = 10
RATE_LIMIT_WINDOW_SEC = 300


class AuthError(Exception):
    """带错误码与 HTTP 状态码的认证/账号管理异常。"""

    def __init__(self, code, message, status=400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def _now_iso():
    return datetime.now().strftime('%Y-%m-%d %H:%M:%S')


def _hash(password, salt):
    return hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), ITERATIONS).hex()


def _normalize_account(raw):
    if not isinstance(raw, dict):
        return None
    username = str(raw.get('username') or '').strip()
    role = raw.get('role')
    salt = raw.get('salt')
    pw_hash = raw.get('hash')
    if not username or role not in ROLES or not isinstance(salt, str) or not isinstance(pw_hash, str):
        return None
    last_login = raw.get('lastLoginAt')
    return {
        'username': username,
        'salt': salt,
        'hash': pw_hash,
        'role': role,
        'displayName': str(raw.get('displayName') or ''),
        'disabled': bool(raw.get('disabled', False)),
        'createdAt': str(raw.get('createdAt') or ''),
        'lastLoginAt': str(last_login) if last_login else None,
    }


def _public_user(acct):
    return {
        'username': acct['username'],
        'displayName': acct.get('displayName') or '',
        'role': acct['role'],
        'disabled': bool(acct.get('disabled', False)),
        'createdAt': acct.get('createdAt') or '',
        'lastLoginAt': acct.get('lastLoginAt') or None,
    }


def make_account(username, password, role='admin', display_name='', disabled=False, created_at=None, last_login_at=None):
    if role not in ROLES:
        raise ValueError(f'未知角色：{role}')
    salt = secrets.token_hex(16)
    return {
        'username': username,
        'salt': salt,
        'hash': _hash(password, salt),
        'role': role,
        'displayName': str(display_name or '').strip(),
        'disabled': bool(disabled),
        'createdAt': created_at or _now_iso(),
        'lastLoginAt': last_login_at,
    }


class Auth:
    def __init__(self, data_dir):
        self.path = os.path.join(data_dir, 'accounts.json')
        self.sessions = {}
        self._fail_attempts = {}  # (ip, username) -> [epoch_seconds, ...]
        self.lock = threading.Lock()
        if not os.path.exists(self.path):
            os.makedirs(data_dir, exist_ok=True)
            self._write([make_account(u, p, r, dn) for u, p, r, dn in DEFAULT_ACCOUNTS])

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
        if not isinstance(rows, list):
            return []
        out = []
        for r in rows:
            norm = _normalize_account(r)
            if norm is not None:
                out.append(norm)
        return out

    def _revoke_user_sessions_locked(self, username, except_token=None):
        dead = [tok for tok, s in self.sessions.items() if s['user'] == username and tok != except_token]
        for tok in dead:
            self.sessions.pop(tok, None)

    def _prune_fails_locked(self, key, now):
        cutoff = now - RATE_LIMIT_WINDOW_SEC
        recent = [t for t in self._fail_attempts.get(key, ()) if t >= cutoff]
        if recent:
            self._fail_attempts[key] = recent
        else:
            self._fail_attempts.pop(key, None)
        return recent

    def login(self, username, password, ip=''):
        """成功 → (token, {user, role})；账号或密码错 → None。
        停用账号 → 抛 AuthError('disabled', ..., 403)；
        300s 内连续失败 10 次 → 抛 AuthError('rate_limited', ..., 429)。
        """
        username = str(username or '').strip()
        password = str(password or '')
        rate_key = (str(ip or ''), username)
        now = time.time()

        with self.lock:
            recent = self._prune_fails_locked(rate_key, now)
            if len(recent) >= RATE_LIMIT_MAX_FAILS:
                raise AuthError('rate_limited', '登录失败次数过多，请 5 分钟后再试', 429)
            accounts = self._accounts()
            acct = next((a for a in accounts if a['username'] == username), None)

        if acct is None:
            _hash(password, secrets.token_hex(16))  # 等时：不让响应时间暴露账号是否存在
            with self.lock:
                self._prune_fails_locked(rate_key, time.time())
                self._fail_attempts.setdefault(rate_key, []).append(time.time())
            return None

        pw_ok = hmac.compare_digest(_hash(password, acct['salt']), acct['hash'])
        if not pw_ok:
            with self.lock:
                self._prune_fails_locked(rate_key, time.time())
                self._fail_attempts.setdefault(rate_key, []).append(time.time())
            return None

        with self.lock:
            accounts = self._accounts()
            fresh = next((a for a in accounts if a['username'] == username), None)
            if fresh is None:
                return None
            if fresh['disabled']:
                raise AuthError('disabled', '账号已停用，请联系管理员', 403)
            self._fail_attempts.pop(rate_key, None)
            fresh['lastLoginAt'] = _now_iso()
            self._write(accounts)
            token = secrets.token_urlsafe(32)
            info = {'user': fresh['username'], 'role': fresh['role']}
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
            return self.sessions.pop(token, None)

    def list_users(self):
        with self.lock:
            return [_public_user(a) for a in self._accounts()]

    def users_map(self):
        with self.lock:
            return {a['username']: _public_user(a) for a in self._accounts()}

    def create_user(self, username, password, role, display_name=''):
        username = str(username or '').strip()
        password = str(password or '')
        if not USERNAME_RE.match(username):
            raise ValueError('账号名需为 2-32 位字母、数字或 . _ -')
        if len(password) < MIN_PASSWORD_LEN:
            raise ValueError(f'密码长度不能少于 {MIN_PASSWORD_LEN} 位')
        if role not in ROLES:
            raise ValueError(f'未知角色：{role}')
        new_acct = make_account(username, password, role=role, display_name=display_name)
        with self.lock:
            accounts = self._accounts()
            if any(a['username'] == username for a in accounts):
                raise AuthError('duplicate', f'账号「{username}」已存在', 409)
            accounts.append(new_acct)
            self._write(accounts)
        return _public_user(new_acct)

    def update_user(self, username, role=None, display_name=None, disabled=None, password=None):
        username = str(username or '').strip()
        if role is not None and role not in ROLES:
            raise ValueError(f'未知角色：{role}')
        new_salt = new_hash = None
        if password is not None:
            password = str(password)
            if len(password) < MIN_PASSWORD_LEN:
                raise ValueError(f'密码长度不能少于 {MIN_PASSWORD_LEN} 位')
            new_salt = secrets.token_hex(16)
            new_hash = _hash(password, new_salt)
        if disabled is not None:
            disabled = bool(disabled)

        with self.lock:
            accounts = self._accounts()
            acct = next((a for a in accounts if a['username'] == username), None)
            if acct is None:
                raise AuthError('not_found', f'账号「{username}」不存在', 404)

            old_role = acct['role']
            old_disabled = acct['disabled']
            new_role = role if role is not None else old_role
            new_disabled = disabled if disabled is not None else old_disabled

            if old_role == 'admin' and not old_disabled and (new_role != 'admin' or new_disabled):
                active_admins = [a for a in accounts if a['role'] == 'admin' and not a['disabled']]
                if len(active_admins) <= 1:
                    raise AuthError('last_admin', '系统至少需要保留一个启用的管理员账号', 400)

            revoke = False
            if new_role != old_role:
                acct['role'] = new_role
                revoke = True
            if new_disabled != old_disabled:
                acct['disabled'] = new_disabled
                if new_disabled:
                    revoke = True
            if display_name is not None:
                acct['displayName'] = str(display_name).strip()
            if new_hash is not None:
                acct['salt'] = new_salt
                acct['hash'] = new_hash
                revoke = True

            self._write(accounts)
            if revoke:
                self._revoke_user_sessions_locked(username)
            return _public_user(acct)

    def delete_user(self, username, actor):
        username = str(username or '').strip()
        if username == str(actor or '').strip():
            raise AuthError('self_delete', '不能删除当前登录的账号', 400)
        with self.lock:
            accounts = self._accounts()
            acct = next((a for a in accounts if a['username'] == username), None)
            if acct is None:
                raise AuthError('not_found', f'账号「{username}」不存在', 404)
            if acct['role'] == 'admin' and not acct['disabled']:
                active_admins = [a for a in accounts if a['role'] == 'admin' and not a['disabled']]
                if len(active_admins) <= 1:
                    raise AuthError('last_admin', '不能删除最后一个启用的管理员账号', 400)
            accounts = [a for a in accounts if a['username'] != username]
            self._write(accounts)
            self._revoke_user_sessions_locked(username)
        return True

    def change_own_password(self, username, old_password, new_password, keep_token=None):
        username = str(username or '').strip()
        old_password = str(old_password or '')
        new_password = str(new_password or '')
        if len(new_password) < MIN_PASSWORD_LEN:
            raise ValueError(f'新密码长度不能少于 {MIN_PASSWORD_LEN} 位')

        with self.lock:
            accounts = self._accounts()
            acct = next((a for a in accounts if a['username'] == username), None)
        if acct is None:
            raise AuthError('not_found', '账号不存在', 404)

        if not hmac.compare_digest(_hash(old_password, acct['salt']), acct['hash']):
            raise AuthError('wrong_password', '原密码错误', 400)

        new_salt = secrets.token_hex(16)
        new_hash = _hash(new_password, new_salt)
        with self.lock:
            accounts = self._accounts()
            fresh = next((a for a in accounts if a['username'] == username), None)
            if fresh is None:
                raise AuthError('not_found', '账号不存在', 404)
            fresh['salt'] = new_salt
            fresh['hash'] = new_hash
            self._write(accounts)
            self._revoke_user_sessions_locked(username, except_token=keep_token)
        return True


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
