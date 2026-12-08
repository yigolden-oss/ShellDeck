"""Destructive lifecycle probes for a disposable, local ShellDeck test service.

TLS verification stays enabled. Credentials are read from a protected JSON file.
No cookies, terminal output, or credentials are printed. Service-stop modes must
be explicitly selected and require the name of the disposable systemd unit.
"""
import argparse
import base64
import http.cookiejar
import json
import os
from pathlib import Path
import re
import socket
import ssl
import struct
import subprocess
import time
import urllib.parse
import urllib.request


class Terminal:
    def __init__(self, args):
        origin = args.origin.rstrip('/')
        url = urllib.parse.urlsplit(origin)
        if url.scheme != 'https':
            raise ValueError('An HTTPS test origin is required')
        context = ssl.create_default_context(cafile=args.ca)
        jar = http.cookiejar.CookieJar()
        client = urllib.request.build_opener(
            urllib.request.HTTPSHandler(context=context), urllib.request.HTTPCookieProcessor(jar))
        with client.open(origin + '/api/auth/csrf', timeout=10) as response:
            csrf = json.load(response)['token']
        credentials = json.loads(Path(args.credentials).read_text())
        request = urllib.request.Request(origin + '/api/auth/login',
            data=json.dumps(credentials).encode(), headers={
                'Content-Type': 'application/json', 'Origin': origin, 'X-CSRF-TOKEN': csrf})
        client.open(request, timeout=10).close()
        with client.open(origin + '/api/auth/csrf', timeout=10) as response:
            csrf = json.load(response)['token']
        self.client, self.origin, self.csrf = client, origin, csrf
        request = urllib.request.Request(origin + '/api/terminals',
            data=b'{"rows":24,"cols":80}', headers={
                'Content-Type': 'application/json', 'Origin': origin, 'X-CSRF-TOKEN': csrf})
        with client.open(request, timeout=10) as response:
            self.id = json.load(response)['id']
        cookies = '; '.join(cookie.name + '=' + cookie.value for cookie in jar)
        self.socket = context.wrap_socket(socket.create_connection((url.hostname, url.port or 443), timeout=10), server_hostname=url.hostname)
        self.socket.settimeout(40)
        self.pending = b''
        headers = ('GET /api/terminals/' + self.id + '/stream HTTP/1.1\r\nHost: ' + url.netloc
            + '\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: '
            + base64.b64encode(os.urandom(16)).decode()
            + '\r\nSec-WebSocket-Protocol: shelldeck.terminal.v3\r\nOrigin: ' + origin
            + '\r\nCookie: ' + cookies + '\r\n\r\n')
        self.socket.sendall(headers.encode())
        while b'\r\n\r\n' not in self.pending:
            data = self.socket.recv(4096)
            if not data:
                raise EOFError('Upgrade ended unexpectedly')
            self.pending += data
            if len(self.pending) > 16384:
                raise ValueError('Oversized upgrade response')
        head, self.pending = self.pending.split(b'\r\n\r\n', 1)
        if b'101' not in head.split(b'\r\n')[0]:
            self.socket.close()
            raise RuntimeError('Terminal upgrade rejected; wait for any previous terminal cleanup before retrying')
        self.send(1, b'{"type":"attach","cols":80,"rows":24}')

    def sessions(self):
        with self.client.open(self.origin + '/api/terminals', timeout=10) as response:
            return json.load(response)

    def end(self):
        request = urllib.request.Request(self.origin + '/api/terminals/' + self.id,
            method='DELETE', headers={'Origin': self.origin, 'X-CSRF-TOKEN': self.csrf})
        self.client.open(request, timeout=10).close()

    def send(self, opcode, payload):
        mask = os.urandom(4)
        size = len(payload)
        header = bytes([0x80 | opcode, 0x80 | size]) if size < 126 else bytes([0x80 | opcode, 0xfe]) + struct.pack('!H', size)
        self.socket.sendall(header + mask + bytes(value ^ mask[index % 4] for index, value in enumerate(payload)))

    def read(self, count):
        while len(self.pending) < count:
            data = self.socket.recv(4096)
            if not data:
                raise EOFError()
            self.pending += data
        value, self.pending = self.pending[:count], self.pending[count:]
        return value

    def frame(self):
        first, second = self.read(2)
        size = second & 127
        if size == 126:
            size = struct.unpack('!H', self.read(2))[0]
        elif size == 127:
            size = struct.unpack('!Q', self.read(8))[0]
        if size > 16384:
            raise ValueError('Oversized terminal frame')
        return first & 15, self.read(size)

    def command_pids(self, command, count):
        output, identifiers = b'', {}
        while len(identifiers) < count:
            opcode, payload = self.frame()
            if opcode == 1 and b'"restore_complete"' in payload:
                self.send(2, command)
            if opcode == 9:
                self.send(10, payload)
            if opcode == 2:
                self.send(1, json.dumps({'type': 'ack', 'bytes': len(payload)}).encode())
                output = (output + payload)[-16384:]
                for kind, pid in re.findall(rb'(SHELL|BG|FG)_PID=(\d+)', output):
                    identifiers[kind] = int(pid)
        return identifiers


def wait_gone(pids, start, limit):
    while any(Path('/proc/' + str(pid)).exists() for pid in pids):
        if time.monotonic() - start >= limit:
            raise TimeoutError('Owned test processes survived the cleanup deadline')
        time.sleep(.05)
    return round(time.monotonic() - start, 3)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['liveness', 'flood', 'graceful', 'forced'])
    parser.add_argument('--origin', default='https://localhost:8443')
    parser.add_argument('--credentials', required=True)
    parser.add_argument('--ca', help='PEM CA certificate; otherwise use the system trust store')
    parser.add_argument('--service-unit', help='Disposable systemd unit to stop/kill for service cleanup probes')
    parser.add_argument('--sudo', action='store_true', help='Use sudo -n for the selected service operation')
    args = parser.parse_args()
    if args.mode in ('graceful', 'forced') and not args.service_unit:
        parser.error('Service cleanup probes require --service-unit')
    terminal = Terminal(args)
    try:
        if args.mode == 'liveness':
            start = time.monotonic()
            pid = terminal.command_pids(b'echo SHELL_PID=$$\n', 1)[b'SHELL']
            ping_at = None
            try:
                while True:
                    opcode, payload = terminal.frame()
                    if opcode == 2:
                        terminal.send(1, json.dumps({'type': 'ack', 'bytes': len(payload)}).encode())
                    if opcode == 9:
                        ping_at = round(time.monotonic() - start, 3)  # Deliberately withhold pong.
                    if opcode == 8:
                        break
            except EOFError:
                pass
            disconnected = round(time.monotonic() - start, 3)
            assert ping_at is not None and disconnected <= 35, f"ping_seconds={ping_at}, disconnect_seconds={disconnected}"
            assert Path('/proc/' + str(pid)).exists(), 'Disconnect terminated the shell'
            terminal.end()
            elapsed = wait_gone([pid], time.monotonic(), 8)
            result = {'ping_seconds': ping_at, 'disconnect_seconds': disconnected, 'shell_survived': True, 'end_cleanup_seconds': elapsed}
        elif args.mode == 'flood':
            pid = terminal.command_pids(b'echo SHELL_PID=$$; sleep .2; yes output\n', 1)[b'SHELL']
            # Stop reading the socket while the shell continuously produces output.
            time.sleep(8)
            assert Path('/proc/' + str(pid)).exists(), 'Output flood terminated the shell'
            sessions = terminal.sessions()
            assert len(sessions) == 1 and not sessions[0]['attached']
            terminal.end()
            result = {'shell_survived': True, 'slow_client_detached': True,
                      'end_cleanup_seconds': wait_gone([pid], time.monotonic(), 8)}
        else:
            identifiers = terminal.command_pids(b'''stty -echo; echo SHELL_PID=$$; bash -c 'trap "" HUP TERM; echo BG_PID=$$; while :; do sleep 1; done' & bash -c 'trap "" HUP TERM; echo FG_PID=$$; while :; do sleep 1; done'\n''', 3)
            owned = []
            for entry in Path('/proc').iterdir():
                if entry.name.isdigit():
                    try:
                        fields = (entry / 'stat').read_text().rsplit(')', 1)[1].strip().split()
                        if int(fields[3]) == identifiers[b'SHELL']:
                            owned.append(int(entry.name))
                    except (OSError, ValueError):
                        pass
            start = time.monotonic()
            command = ['sudo', '-n'] if args.sudo else []
            command += ['systemctl', 'stop'] if args.mode == 'graceful' else ['systemctl', 'kill', '--kill-whom=main', '--signal=KILL']
            subprocess.run([*command, args.service_unit], check=True, timeout=25)
            elapsed = wait_gone(owned, start, 25)
            close_code = None
            try:
                while True:
                    opcode, payload = terminal.frame()
                    if opcode == 8:
                        close_code = struct.unpack('!H', payload[:2])[0]
                        break
            except (EOFError, ssl.SSLError):
                pass
            if args.mode == 'graceful':
                assert close_code == 1001, f"Shutdown close code was {close_code}"
            result = {'processes': len(owned), 'cleanup_seconds': elapsed, 'close_code': close_code}
        print(json.dumps({'mode': args.mode, **result}))
    finally:
        terminal.socket.close()
        if args.mode in ('liveness', 'flood'):
            terminal.end()


if __name__ == '__main__':
    main()
