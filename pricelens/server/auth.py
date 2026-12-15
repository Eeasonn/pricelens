# ============================================================
# 服务端账号与会话（三层 RBAC + 账号管理 + 登录限流）。
# - 账号文件 data/accounts.json（data/ 整体 git 忽略）：
#   [{username, salt, hash, role, displayName, disabled, createdAt, lastLoginAt}]
#   兼容旧 4 键格式（读盘自动补默认字段）；hash = pbkdf2_sha256（200k 次）。
#   文件不存在时生成 6 个初始账号（见 DEFAULT_ACCOUNTS）。初始口令是源码常量、没有首登强制改密——
#   2026-12-04 审计 F-41：是否改成随机初始口令 / 加「须改密」标记，等 Eason 定；本轮未改。
# - 角色（三层 RBAC）：
#     admin    = 系统管理员（看图 + 数据管理 + 备份恢复 + 账号管理 + 访问运营）
#     operator = 数据维护员（看图 + 数据表/清洁检查读写导出；无备份恢复/账号管理/访问运营）
#     viewer   = 业务访客（看图 + 改自己密码；所有管理台接口 403）
# - 会话：进程内存；token = secrets.token_urlsafe(32)，12 小时过期；Cookie pl_session
#   （HttpOnly; SameSite=Strict; Path=/）。登出 / 停用 / 改角色 / 重置密码立即作废。
#   Cookie 不带 Secure：服务器只有明文 HTTP（--lan 模式下口令与会话在局域网里明文传输，审计 F-44）。
# - 防爆破限流（300 秒窗口）：
#     · 同 (ip, username) 连续失败 10 次 → 429；
#     · 同一个 IP 不论用户名失败 50 次 → 429（审计 F-43：换个用户名不能重新计数；IPv6 按 /64 算同一个 IP）。
#     失败表有全局上限（RATE_LIMIT_MAX_TRACKED），超了先清过期的、再淘汰最久没动的键。
# ============================================================
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import threading
import time
from collections import Counter
from datetime import datetime

from storage import CsvStorage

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
MAX_PASSWORD_LEN = 1024
RATE_LIMIT_MAX_FAILS = 10            # 同 (ip, username)
RATE_LIMIT_IP_MAX_FAILS = 50         # 同 ip（不论用户名）
RATE_LIMIT_WINDOW_SEC = 300
RATE_LIMIT_MAX_TRACKED = 10_000      # 失败表最多记多少个键（防随机用户名把表撑大）
MAX_AUTH_SESSIONS = 2000             # 已登录实名会话配额（与访客配额严格隔离）
MAX_GUEST_SESSIONS = 500             # 访客免密会话独立配额（满额只淘汰旧访客，绝不挤出实名会话）
GUEST_RATE_LIMIT_MAX = 60            # 同 IP 60 秒内最多申请访客会话次数
GUEST_RATE_LIMIT_WINDOW_SEC = 60
SELF_UNDO_WINDOW_SEC = 7200          # operator 允许 2 小时内撤销本人刚执行的写入备份


def can_access_admin(role):
    """是否允许进入数据管理台 / DataTool（admin 或 operator）。"""
    return role in ('admin', 'operator')


def can_edit_tables(role):
    """是否允许编辑业务数据表、执行导入与清洗（admin 或 operator）。"""
    return role in ('admin', 'operator')


def can_manage_system(role):
    """是否系统管理员（账号管理、全量备份列表与跨人/历史恢复、访问运营统计）。"""
    return role == 'admin'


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


def _is_lock_busy(lk):
    if lk is None:
        return False
    acq = getattr(lk, 'acquire', None)
    if callable(acq):
        if acq(blocking=False):
            lk.release()
            return False
        return True
    locked_fn = getattr(lk, 'locked', None)
    return bool(locked_fn()) if callable(locked_fn) else False


def ip_bucket(ip):
    """限流用的 IP 桶：IPv4 按完整地址，IPv6 按 /64（前 4 段）——一个 /64 里可以随便换地址，按单个地址计数
    等于没有限制。IPv4 映射的 IPv6（::ffff:1.2.3.4）按 IPv4 算；解析不了的原样返回（空串、异常的头）。"""
    text = str(ip or '').strip()
    try:
        addr = ipaddress.ip_address(text)
    except ValueError:
        return text
    if addr.version == 6:
        if addr.ipv4_mapped:
            return addr.ipv4_mapped.compressed
        return str(ipaddress.ip_network((addr, 64), strict=False).network_address)
    return addr.compressed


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
        'mustChangePassword': bool(raw.get('mustChangePassword', False)),
        'createdAt': str(raw.get('createdAt') or ''),
        'lastLoginAt': str(last_login) if last_login else None,
    }


def _public_user(acct):
    out = {
        'username': acct['username'],
        'displayName': acct.get('displayName') or '',
        'role': acct['role'],
        'disabled': bool(acct.get('disabled', False)),
        'createdAt': acct.get('createdAt') or '',
        'lastLoginAt': acct.get('lastLoginAt') or None,
    }
    if acct.get('mustChangePassword'):
        out['mustChangePassword'] = True
    return out


def make_account(username, password, role='admin', display_name='', disabled=False, created_at=None, last_login_at=None, must_change_password=False):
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
        'mustChangePassword': bool(must_change_password),
        'createdAt': created_at or _now_iso(),
        'lastLoginAt': last_login_at,
    }


class Auth:
    def __init__(self, data_dir, lan_mode=False, storage=None):
        self.path = os.path.join(data_dir, 'accounts.json')
        self.storage = storage or CsvStorage(data_dir)
        self.lan_mode = bool(lan_mode)
        self.generated_passwords = []
        self.sessions = {}
        self._acct_cache = None
        self._acct_ts = 0.0
        self._fail_attempts = {}  # (ip, username) -> [epoch_seconds, ...]
        self._guest_attempts = {}  # ip_bucket -> [epoch_seconds, ...]
        self._inflight_fails = Counter()  # 锁外跑 PBKDF2 期间占住限流名额，防并发突发绕过
        self.lock = threading.Lock()
        if not self.storage.has_accounts():
            if self.storage.mode == 'csv':
                os.makedirs(data_dir, exist_ok=True)
            use_random = os.environ.get('PRICLENS_RANDOM_INIT_PASSWORD') == '1'
            seeded = []
            for u, p, r, dn in DEFAULT_ACCOUNTS:
                if use_random:
                    pwd = secrets.token_urlsafe(9)
                    self.generated_passwords.append((u, r, pwd))
                    seeded.append(make_account(u, pwd, r, dn, must_change_password=False))
                else:
                    seeded.append(make_account(u, p, r, dn, must_change_password=False))
            self._write(seeded)

    @property
    def _acct_cache_at(self):
        return self._acct_ts

    @_acct_cache_at.setter
    def _acct_cache_at(self, val):
        self._acct_ts = float(val)

    def _write(self, accounts):
        self.storage.save_accounts(accounts)
        self._acct_cache = {a['username']: a for a in accounts if isinstance(a, dict) and a.get('username')}
        self._acct_ts = time.monotonic()

    def _accounts(self, strict=False):
        try:
            rows = self.storage.load_accounts(strict=strict)
        except ValueError as e:
            msg = str(e)
            if msg.startswith('accounts_corrupt:'):
                raise AuthError('accounts_corrupt', msg.split(':', 1)[1], 500) from e
            raise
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

    def _record_fail_locked(self, keys, now):
        """记一次登录失败：每个键（(ip, username) 与 ip 桶）各记一笔；失败表太大会先清过期的键、再淘汰最久没动的。"""
        for key in keys:
            recent = self._prune_fails_locked(key, now)
            recent.append(now)
            self._fail_attempts[key] = recent
        if len(self._fail_attempts) > RATE_LIMIT_MAX_TRACKED:
            for key in list(self._fail_attempts):
                self._prune_fails_locked(key, now)
            if len(self._fail_attempts) > RATE_LIMIT_MAX_TRACKED:
                oldest = sorted(self._fail_attempts, key=lambda k: self._fail_attempts[k][-1])
                for key in oldest[:len(self._fail_attempts) - RATE_LIMIT_MAX_TRACKED]:
                    self._fail_attempts.pop(key, None)

    def login(self, username, password, ip=''):
        """成功 → (token, {user, role})；账号或密码错 → None。
        停用账号 → 抛 AuthError('disabled', ..., 403)；
        300 秒内同 (ip, username) 失败 10 次、或同 ip（不论用户名）失败 50 次 → 抛 AuthError('rate_limited', ..., 429)。
        """
        username = str(username or '').strip()
        bad_pw_input = not isinstance(password, str) or len(password) > MAX_PASSWORD_LEN
        bucket = ip_bucket(ip)
        rate_key = (bucket, username)
        ip_key = ('ip', bucket)
        now = time.time()

        with self.lock:
            recent = self._prune_fails_locked(rate_key, now)
            ip_recent = self._prune_fails_locked(ip_key, now)
            if (len(recent) + self._inflight_fails[rate_key] >= RATE_LIMIT_MAX_FAILS
                    or len(ip_recent) + self._inflight_fails[ip_key] >= RATE_LIMIT_IP_MAX_FAILS):
                raise AuthError('rate_limited', '登录失败次数过多，请 5 分钟后再试', 429)
            self._inflight_fails[rate_key] += 1
            self._inflight_fails[ip_key] += 1
            accounts = self._accounts()
            acct = next((a for a in accounts if a['username'] == username), None)

        try:
            if bad_pw_input or acct is None:
                _hash('', secrets.token_hex(16)) if bad_pw_input else _hash(password, secrets.token_hex(16))  # 等时：不让响应时间暴露账号是否存在
                with self.lock:
                    self._record_fail_locked((rate_key, ip_key), time.time())
                return None

            pw_ok = hmac.compare_digest(_hash(password, acct['salt']), acct['hash'])
            if not pw_ok:
                with self.lock:
                    self._record_fail_locked((rate_key, ip_key), time.time())
                return None

            with self.lock:
                accounts = self._accounts(strict=True)
                fresh = next((a for a in accounts if a['username'] == username), None)
                if fresh is None:
                    return None
                if fresh['disabled']:
                    raise AuthError('disabled', '账号已停用，请联系管理员', 403)
                # 登录成功只清自己这个键；同 IP 的总量计数不清（否则换着正确口令的账号登录就能把计数洗掉）
                self._fail_attempts.pop(rate_key, None)
                now_ts = time.time()
                expired = [tok for tok, s in self.sessions.items() if s['expires'] < now_ts]
                for tok in expired:
                    self.sessions.pop(tok, None)
                user_toks = [tok for tok, s in self.sessions.items() if s['user'] == fresh['username']]
                if len(user_toks) >= 50:
                    user_toks.sort(key=lambda t: self.sessions[t].get('createdAt', 0))
                    for tok in user_toks[:len(user_toks) - 49]:
                        self.sessions.pop(tok, None)
                auth_toks = [tok for tok, s in self.sessions.items() if not s.get('guest')]
                if len(auth_toks) >= MAX_AUTH_SESSIONS:
                    auth_toks.sort(key=lambda t: self.sessions[t].get('createdAt', 0))
                    for tok in auth_toks[:len(auth_toks) - MAX_AUTH_SESSIONS + 1]:
                        self.sessions.pop(tok, None)
                fresh['lastLoginAt'] = _now_iso()
                self._write(accounts)
                token = secrets.token_urlsafe(32)
                info = {'user': fresh['username'], 'role': fresh['role']}
                self.sessions[token] = {
                    **info,
                    'pwHash': fresh.get('hash', ''),
                    'expires': now_ts + SESSION_TTL,
                    'createdAt': now_ts,
                }
            return token, info
        finally:
            with self.lock:
                for k in (rate_key, ip_key):
                    if self._inflight_fails[k] <= 1:
                        self._inflight_fails.pop(k, None)
                    else:
                        self._inflight_fails[k] -= 1

    def login_guest(self, ip='', tier='normal'):
        """访客免密只读会话：不查 accounts.json，仅授予 viewer 角色（可浏览看板，管理台接口一律 403，禁止改密）。
        tier 支持 'normal'（默认普通版：仅产品组选品与产品组图表/分页签明细）与 'pro'（Pro 版：全量看板视图与选品器）。
        访客配额与实名会话严格隔离（最多 MAX_GUEST_SESSIONS 个，只淘汰旧访客、绝不挤出 admin/operator/viewer 实名会话）；
        传入 ip 时启用同 IP 频控（GUEST_RATE_LIMIT_MAX 次 / GUEST_RATE_LIMIT_WINDOW_SEC 秒）。"""
        guest_tier = 'pro' if str(tier or '').strip().lower() == 'pro' else 'normal'
        guest_user = '访客 Pro' if guest_tier == 'pro' else '访客'
        now_ts = time.time()
        bucket = ip_bucket(ip) if str(ip or '').strip() else ''
        with self.lock:
            if bucket:
                cutoff = now_ts - GUEST_RATE_LIMIT_WINDOW_SEC
                recent = [t for t in self._guest_attempts.get(bucket, ()) if t >= cutoff]
                if len(recent) >= GUEST_RATE_LIMIT_MAX:
                    self._guest_attempts[bucket] = recent
                    raise AuthError('rate_limited', '访客会话请求过于频繁，请稍后再试', 429)
                recent.append(now_ts)
                self._guest_attempts[bucket] = recent
                if len(self._guest_attempts) > RATE_LIMIT_MAX_TRACKED:
                    for k in list(self._guest_attempts):
                        kept = [t for t in self._guest_attempts[k] if t >= cutoff]
                        if kept:
                            self._guest_attempts[k] = kept
                        else:
                            self._guest_attempts.pop(k, None)
                    if len(self._guest_attempts) > RATE_LIMIT_MAX_TRACKED:
                        oldest = sorted(self._guest_attempts, key=lambda k: self._guest_attempts[k][-1])
                        for k in oldest[:len(self._guest_attempts) - RATE_LIMIT_MAX_TRACKED]:
                            self._guest_attempts.pop(k, None)
            expired = [tok for tok, s in self.sessions.items() if s['expires'] < now_ts]
            for tok in expired:
                self.sessions.pop(tok, None)
            guest_toks = [tok for tok, s in self.sessions.items() if s.get('guest')]
            if len(guest_toks) >= MAX_GUEST_SESSIONS:
                guest_toks.sort(key=lambda t: self.sessions[t].get('createdAt', 0))
                for tok in guest_toks[:len(guest_toks) - MAX_GUEST_SESSIONS + 1]:
                    self.sessions.pop(tok, None)
            token = secrets.token_urlsafe(32)
            info = {'user': guest_user, 'role': 'viewer', 'guest': True, 'guestTier': guest_tier}
            self.sessions[token] = {
                **info,
                'expires': now_ts + SESSION_TTL,
                'createdAt': now_ts,
            }
        return token, info

    def session(self, token):
        if not token:
            return None
        now_ts = time.time()
        now_mono = time.monotonic()
        need_refresh = False
        has_non_empty_cache = False
        prev_ts = 0.0
        with self.lock:
            s = self.sessions.get(token)
            if s is None:
                return None
            if s['expires'] < now_ts:
                self.sessions.pop(token, None)
                return None
            if s.get('guest'):
                guest_tier = 'pro' if s.get('guestTier') == 'pro' else 'normal'
                return {'user': s['user'], 'role': 'viewer', 'guest': True, 'guestTier': guest_tier}
            has_non_empty_cache = isinstance(self._acct_cache, dict) and bool(self._acct_cache)
            prev_ts = self._acct_ts
            if self._acct_cache is None or (now_mono - self._acct_ts) > 5.0:
                need_refresh = True

        if need_refresh:
            storage_lock = getattr(self.storage, '_lock', None)
            if not (has_non_empty_cache and _is_lock_busy(storage_lock)):
                loaded_map = None
                try:
                    raw_rows = self.storage.load_accounts(strict=True)
                    parsed = {}
                    for r in (raw_rows or ()):
                        norm = _normalize_account(r)
                        if norm is not None:
                            parsed[norm['username']] = norm
                    loaded_map = parsed
                except Exception:
                    loaded_map = None
                if loaded_map is not None:
                    refreshed_at = time.monotonic()
                    with self.lock:
                        if self._acct_ts <= prev_ts:
                            self._acct_cache = loaded_map
                            self._acct_ts = refreshed_at

        with self.lock:
            s = self.sessions.get(token)
            if s is None:
                return None
            if s['expires'] < time.time():
                self.sessions.pop(token, None)
                return None
            if isinstance(self._acct_cache, dict):
                acct = self._acct_cache.get(s['user'])
                if acct is None or acct.get('disabled'):
                    self.sessions.pop(token, None)
                    return None
                if acct.get('hash') and s.get('pwHash') and acct['hash'] != s['pwHash']:
                    self.sessions.pop(token, None)
                    return None
                s['role'] = acct['role']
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

    def create_user(self, username, password, role, display_name='', must_change_password=False):
        username = str(username or '').strip()
        if not isinstance(password, str) or not password.strip():
            raise ValueError('密码不能全为空白字符')
        if not USERNAME_RE.match(username):
            raise ValueError('账号名需为 2-64 位字母、数字或 . _ - @')
        if len(password) < MIN_PASSWORD_LEN:
            raise ValueError(f'密码长度不能少于 {MIN_PASSWORD_LEN} 位')
        if len(password) > MAX_PASSWORD_LEN:
            raise ValueError(f'密码长度不能超过 {MAX_PASSWORD_LEN} 位')
        if role not in ROLES:
            raise ValueError(f'未知角色：{role}')
        clean_dn = str(display_name or '').strip()
        if len(clean_dn) > 120:
            raise ValueError('显示名称不能超过 120 个字符')
        new_acct = make_account(username, password, role=role, display_name=clean_dn, must_change_password=must_change_password)
        with self.lock:
            accounts = self._accounts(strict=True)
            if any(a['username'].lower() == username.lower() for a in accounts):
                raise AuthError('duplicate', f'账号「{username}」已存在', 409)
            accounts.append(new_acct)
            self._write(accounts)
        return _public_user(new_acct)

    def update_user(self, username, role=None, display_name=None, disabled=None, password=None, actor=None, must_change_password=None):
        """管理员编辑账号。actor = 操作者（2026-12-04 审计 F-42）：操作者不能改自己的角色、停用自己、
        给自己重置口令——前两个会立刻吊销自己的会话，之后再想恢复只能找另一个管理员；改自己口令走
        change_own_password。值没变的字段（管理台整行提交时带着原样的角色 / 状态）不算「改」。"""
        username = str(username or '').strip()
        if role is not None and role not in ROLES:
            raise ValueError(f'未知角色：{role}')
        new_salt = new_hash = None
        if password is not None:
            if not isinstance(password, str) or not password.strip():
                raise ValueError('密码不能全为空白字符')
            if len(password) < MIN_PASSWORD_LEN:
                raise ValueError(f'密码长度不能少于 {MIN_PASSWORD_LEN} 位')
            if len(password) > MAX_PASSWORD_LEN:
                raise ValueError(f'密码长度不能超过 {MAX_PASSWORD_LEN} 位')
            new_salt = secrets.token_hex(16)
            new_hash = _hash(password, new_salt)
        if disabled is not None:
            disabled = bool(disabled)
        is_self = actor is not None and str(actor or '').strip() == username

        with self.lock:
            accounts = self._accounts(strict=True)
            acct = next((a for a in accounts if a['username'] == username), None)
            if acct is None:
                raise AuthError('not_found', f'账号「{username}」不存在', 404)

            old_role = acct['role']
            old_disabled = acct['disabled']
            new_role = role if role is not None else old_role
            new_disabled = disabled if disabled is not None else old_disabled
            if is_self and new_role != old_role:
                raise AuthError('self_role', '不能修改自己的角色：请让另一个管理员来改', 400)
            if is_self and new_disabled and not old_disabled:
                raise AuthError('self_disable', '不能停用自己的账号', 400)
            if is_self and new_hash is not None:
                raise AuthError('self_password', '不能在这里重置自己的密码：请用「修改密码」', 400)
            if new_hash is not None and hmac.compare_digest(_hash(password, acct['salt']), acct['hash']):
                raise ValueError('新密码不能与原密码相同')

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
                clean_dn = str(display_name).strip()
                if len(clean_dn) > 120:
                    raise ValueError('显示名称不能超过 120 个字符')
                acct['displayName'] = clean_dn
            if new_hash is not None:
                acct['salt'] = new_salt
                acct['hash'] = new_hash
                revoke = True
            if must_change_password is not None:
                acct['mustChangePassword'] = bool(must_change_password)

            self._write(accounts)
            if revoke:
                self._revoke_user_sessions_locked(username)
            return _public_user(acct)

    def delete_user(self, username, actor):
        username = str(username or '').strip()
        if username == str(actor or '').strip():
            raise AuthError('self_delete', '不能删除当前登录的账号', 400)
        with self.lock:
            accounts = self._accounts(strict=True)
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
        old_pw_bad = (old_password is not None and not isinstance(old_password, str)) or (
            isinstance(old_password, str) and len(old_password) > MAX_PASSWORD_LEN
        )
        old_pw_str = '' if old_pw_bad else str(old_password or '')
        if not isinstance(new_password, str) or not new_password.strip():
            raise ValueError('新密码不能全为空白字符')
        if len(new_password) < MIN_PASSWORD_LEN:
            raise ValueError(f'新密码长度不能少于 {MIN_PASSWORD_LEN} 位')
        if len(new_password) > MAX_PASSWORD_LEN:
            raise ValueError(f'新密码长度不能超过 {MAX_PASSWORD_LEN} 位')
        if not old_pw_bad and new_password == old_pw_str:
            raise ValueError('新密码不能与原密码相同')
        if new_password == username or new_password.strip() == username:
            raise ValueError('新密码不能与账号名相同')

        with self.lock:
            accounts = self._accounts()
            acct = next((a for a in accounts if a['username'] == username), None)
        if acct is None:
            raise AuthError('not_found', '账号不存在', 404)

        if old_pw_bad:
            _hash('', acct['salt'])
            raise AuthError('wrong_password', '原密码错误', 400)
        if not hmac.compare_digest(_hash(old_pw_str, acct['salt']), acct['hash']):
            raise AuthError('wrong_password', '原密码错误', 400)

        new_salt = secrets.token_hex(16)
        new_hash = _hash(new_password, new_salt)
        with self.lock:
            accounts = self._accounts(strict=True)
            fresh = next((a for a in accounts if a['username'] == username), None)
            if fresh is None:
                raise AuthError('not_found', '账号不存在', 404)
            fresh['salt'] = new_salt
            fresh['hash'] = new_hash
            fresh['mustChangePassword'] = False
            self._write(accounts)
            self._revoke_user_sessions_locked(username, except_token=keep_token)
            if keep_token and keep_token in self.sessions:
                self.sessions[keep_token]['pwHash'] = new_hash
                self.sessions[keep_token].pop('mustChangePassword', None)
        return True

    change_password = change_own_password


def cookie_name_for_port(port=None):
    try:
        p = int(port) if port is not None else 0
    except (TypeError, ValueError):
        p = 0
    return f'{COOKIE}_{p}' if p > 0 else COOKIE


def token_from_cookie(header, port=None):
    if not header:
        return None
    target = cookie_name_for_port(port)
    fallback = None
    for part in (header or '').split(';'):
        k, _, v = part.strip().partition('=')
        if k == target and v:
            return v
        if k == COOKIE and v and fallback is None:
            fallback = v
    return fallback


def set_cookie(token, max_age=SESSION_TTL, secure=False, port=None):
    """会话 Cookie。按端口分命名空间（防同主机双端口实例互相冲掉会话）；HTTPS 或启用 Secure 时附加 Secure。"""
    cname = cookie_name_for_port(port)
    sec = '; Secure' if secure else ''
    return f'{cname}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age}{sec}'


def clear_cookie(secure=False, port=None):
    cname = cookie_name_for_port(port)
    sec = '; Secure' if secure else ''
    return f'{cname}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0{sec}'
