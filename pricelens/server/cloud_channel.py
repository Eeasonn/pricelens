"""One bounded, mutually authenticated file exchange per connection.

Only the operator and the isolated cloud service have a private key. The public
dashboard never connects here. No shell, path arguments, HTTP or user passwords.
"""
import hashlib
import json
import socket
import ssl
import struct
from pathlib import Path

HEADER_LIMIT = 32768
BODY_LIMIT = 48 * 1024 * 1024


def context(folder, receiver=False):
    own, peer = ('receiver', 'operator') if receiver else ('operator', 'receiver')
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER if receiver else ssl.PROTOCOL_TLS_CLIENT)
    tls.minimum_version = ssl.TLSVersion.TLSv1_3
    tls.verify_mode = ssl.CERT_REQUIRED
    tls.load_verify_locations(cafile=str(folder / (peer + '.crt')))
    tls.load_cert_chain(str(folder / (own + '.crt')), str(folder / (own + '.key')))
    if receiver:
        tls.num_tickets = 0
    return tls


def _pin(conn, cert):
    if conn.getpeercert(binary_form=True) != ssl.PEM_cert_to_DER_cert(cert.read_text('ascii')):
        raise ssl.SSLError('发布端身份不一致')


def _read(conn, size):
    result = bytearray()
    while len(result) < size:
        part = conn.recv(min(size - len(result), 65536))
        if not part:
            raise EOFError('云端传输未完成')
        result += part
    return bytes(result)


def send(conn, metadata, body=b''):
    header = json.dumps(dict(metadata, length=len(body), digest=hashlib.sha256(body).hexdigest()),
                        ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()
    if len(header) > HEADER_LIMIT or len(body) > BODY_LIMIT:
        raise ValueError('文件过大，请分批导入')
    conn.sendall(struct.pack('!I', len(header)) + header)
    if body:
        conn.sendall(body)


def receive(conn):
    size, = struct.unpack('!I', _read(conn, 4))
    if not 0 < size <= HEADER_LIMIT:
        raise ValueError('无法识别传输信息')
    meta = json.loads(_read(conn, size))
    if not isinstance(meta, dict):
        raise ValueError('传输信息异常')
    length, checksum = meta.pop('length', None), meta.pop('digest', None)
    if type(length) is not int or not 0 <= length <= BODY_LIMIT:
        raise ValueError('文件大小异常')
    body = _read(conn, length)
    if hashlib.sha256(body).hexdigest() != checksum:
        raise ValueError('文件不完整')
    return meta, body


def exchange(folder, address, request, payload=b''):
    tls = context(folder)
    with socket.create_connection(address, timeout=16) as raw:
        with tls.wrap_socket(raw, server_hostname=address[0]) as conn:
            _pin(conn, folder / 'receiver.crt')
            conn.settimeout(260)
            send(conn, request, payload)
            info, data = receive(conn)
            if info.pop('ok', None) is not True:
                raise ValueError(info.get('error') or '云端未能完成导入')
            return info, data


def serve(raw, folder, handler):
    raw.settimeout(6)
    tls = context(folder, receiver=True)
    with tls.wrap_socket(raw, server_side=True) as conn:
        _pin(conn, folder / 'operator.crt')
        conn.settimeout(100)
        try:
            request, payload = receive(conn)
            if request == {'action': 'probe'} and not payload:
                info, data = {'protocol': 1}, b''
            else:
                info, data = handler(request, payload)
            send(conn, dict(info, ok=True), data)
        except ValueError as exc:
            send(conn, {'ok': False, 'error': str(exc)[:700]})
        except Exception:
            send(conn, {'ok': False, 'error': '云端没有完成校验，线上版本保持不变'})


if __name__ == '__main__':
    # A dedicated systemd Accept=yes socket provides only the connected descriptor.
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))

    def handle(request, payload):
        from cloud_import import handle_file
        return handle_file(Path('/var/lib/priceagent-import/versions'), request, payload)

    try:
        with socket.socket(fileno=0) as channel:
            serve(channel, Path('/etc/priceagent-import'), handle)
    except (OSError, EOFError):
        # Expired connections and failed authentication have no data access.
        pass
