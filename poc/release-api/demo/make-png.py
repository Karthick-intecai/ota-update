"""Writes a valid solid-colour 16x16 PNG: make-png.py <out.png> <seed text>. Colour derives from the seed."""
import hashlib, struct, sys, zlib

out, seed = sys.argv[1], sys.argv[2]
r, g, b = hashlib.sha256(seed.encode()).digest()[:3]
w = h = 16
raw = b''.join(b'\x00' + bytes([r, g, b]) * w for _ in range(h))
def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')
open(out, 'wb').write(png)
