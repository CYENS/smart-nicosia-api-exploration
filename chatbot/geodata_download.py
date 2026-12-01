"""Small, direct HTTPS client for untrusted geodata URLs."""

from __future__ import annotations

import http.client
import io
import ipaddress
import socket
import ssl
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore
from urllib.parse import quote, urljoin, urlsplit

from chatbot.geodata import MAX_BYTES, limit_error
from chatbot.tool_error import ToolError

MAX_REDIRECTS = 3
DOWNLOAD_SECONDS = 12
CHUNK = 32 * 1024
_RESOLVERS = ThreadPoolExecutor(max_workers=4, thread_name_prefix="geodata-dns")
_DNS_SLOTS = BoundedSemaphore(4)
_TLS = ssl.create_default_context()
_V6_UNICAST = ipaddress.IPv6Network("2000::/3")
_V6_TRANSITION = (ipaddress.IPv6Network("2002::/16"), ipaddress.IPv6Network("2001::/23"))


def _remaining(deadline: float) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError
    return remaining


def _target(url: str):
    try:
        if len(url) > 2048 or any(ord(c) <= 32 or ord(c) == 127 for c in url) or "\\" in url:
            raise ValueError
        target = urlsplit(url)
        if (target.scheme != "https" or not target.hostname or target.username is not None
                or target.password is not None or target.port not in (None, 443)
                or "%" in target.hostname):
            raise ValueError
        return target
    except ValueError:
        raise ToolError("url and every redirect must be a public HTTPS URL on port 443 without credentials.") from None


def _public(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    if not ip.is_global or ip.is_multicast or ip.is_reserved:
        return False
    return ip.version == 4 or (ip in _V6_UNICAST and not any(ip in net for net in _V6_TRANSITION))


def _addresses(host: str, deadline: float) -> list:
    if not _DNS_SLOTS.acquire(timeout=_remaining(deadline)):
        raise TimeoutError
    try:
        job = _RESOLVERS.submit(socket.getaddrinfo, host, 443, type=socket.SOCK_STREAM,
                                proto=socket.IPPROTO_TCP)
    except BaseException:
        _DNS_SLOTS.release()
        raise
    job.add_done_callback(lambda _: _DNS_SLOTS.release())
    found = job.result(timeout=_remaining(deadline))
    addresses = list(dict.fromkeys((family, address) for family, _, _, _, address in found))
    if not addresses or any(not _public(a[0]) for _, a in addresses):
        raise ToolError("url resolves to a non-public address. Use a public HTTPS geodata export.")
    return addresses[:8]


class _DeadlineReader(io.RawIOBase):
    def __init__(self, sock: ssl.SSLSocket, deadline: float):
        self.sock = sock
        self.deadline = deadline
        self.raw = sock.makefile("rb", buffering=0)

    def readable(self):
        return True

    def readinto(self, buf):
        self.sock.settimeout(_remaining(self.deadline))
        return self.raw.readinto(buf)

    def close(self):
        self.raw.close()
        super().close()


class _DeadlineSocket:
    def __init__(self, sock: ssl.SSLSocket, deadline: float):
        self.sock = sock
        self.deadline = deadline

    def makefile(self, mode: str):
        return io.BufferedReader(_DeadlineReader(self.sock, self.deadline))

    def sendall(self, data: bytes):
        self.sock.settimeout(_remaining(self.deadline))
        self.sock.sendall(data)

    def close(self):
        self.sock.close()


class _PublicHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host: str, deadline: float):
        super().__init__(host, port=443, context=_TLS)
        self.deadline = deadline

    def connect(self):
        last_error = None
        # Connect by vetted numeric sockaddr. TLS still verifies the original hostname.
        for family, address in _addresses(self.host, self.deadline):
            sock = socket.socket(family, socket.SOCK_STREAM, socket.IPPROTO_TCP)
            try:
                sock.settimeout(_remaining(self.deadline))
                sock.connect(address)
                if not _public(sock.getpeername()[0]):
                    raise ToolError("url connected to a non-public address.")
                sock.settimeout(_remaining(self.deadline))
                tls = _TLS.wrap_socket(sock, server_hostname=self.host)
                self.sock = _DeadlineSocket(tls, self.deadline)
                return
            except OSError as error:
                last_error = error
                sock.close()
            except BaseException:
                sock.close()
                raise
        raise last_error or OSError("no public address available")


def _body(response: http.client.HTTPResponse, deadline: float) -> bytes:
    declared = response.getheader("Content-Length", "")
    if declared.isdecimal() and (len(declared) > 8 or int(declared) > MAX_BYTES):
        raise limit_error("download", "2 MiB")
    encoding = response.getheader("Content-Encoding", "identity").strip().lower()
    if encoding not in {"identity", "gzip"}:
        raise ToolError("download uses an unsupported content encoding. Use a plain or gzip HTTPS export.")
    decoder = zlib.decompressobj(wbits=31) if encoding == "gzip" else None
    result = bytearray()
    wire_bytes = 0
    while chunk := response.read1(CHUNK):
        _remaining(deadline)
        wire_bytes += len(chunk)
        if wire_bytes > MAX_BYTES:
            raise limit_error("download", "2 MiB of transferred data")
        result.extend(decoder.decompress(chunk, MAX_BYTES + 1 - len(result)) if decoder else chunk)
        if len(result) > MAX_BYTES:
            raise limit_error("download", "2 MiB of decoded data")
        if decoder and decoder.unused_data:
            raise ToolError("download must contain a single gzip stream.")
    _remaining(deadline)
    if decoder and not decoder.eof:
        raise ToolError("download ended before the gzip stream was complete.")
    if response.length not in (0, None):
        raise ToolError("download ended before the declared size was received.")
    return bytes(result)


def download(url: str, user_agent: str) -> tuple[bytes, str, str]:
    """Return the body, final URL and Content-Type. Do not use proxies or automatic redirects."""
    deadline = time.monotonic() + DOWNLOAD_SECONDS
    try:
        for hop in range(MAX_REDIRECTS + 1):
            target = _target(url)
            host = target.hostname.encode("idna").decode("ascii")
            path = quote(target.path or "/", safe="/%:@!$&'()*+,;=-._~")
            if target.query:
                path += "?" + quote(target.query, safe="/?%:@!$&'()*+,;=-._~")
            conn = _PublicHTTPSConnection(host, deadline)
            try:
                conn.request("GET", path, headers={"User-Agent": user_agent, "Accept-Encoding": "gzip, identity",
                                                   "Connection": "close"})
                with conn.getresponse() as response:
                    _remaining(deadline)
                    if response.status in (301, 302, 303, 307, 308):
                        redirect = response.getheader("Location")
                        if not redirect:
                            raise ToolError("url redirected without a destination.")
                        if hop == MAX_REDIRECTS:
                            raise ToolError(f"url exceeds {MAX_REDIRECTS} redirects. Use the final public HTTPS URL.")
                        url = urljoin(url, redirect)
                    elif response.status == 200:
                        return _body(response, deadline), url, response.getheader("Content-Type", "")
                    else:
                        raise ToolError(f"download returned HTTP {response.status}. Check the public export URL.")
            finally:
                conn.close()
    except TimeoutError:
        raise ToolError(f"download exceeded {DOWNLOAD_SECONDS} seconds. Try a smaller export or a faster host.") from None
    except (OSError, ValueError, http.client.HTTPException, zlib.error):
        raise ToolError("download failed. Check the public HTTPS URL, certificate and file encoding.") from None
    raise AssertionError("redirect loop exhausted")
