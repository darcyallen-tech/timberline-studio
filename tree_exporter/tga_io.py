"""Minimal TGA writers (24/32 bpp, uncompressed, bottom-left origin)."""
from __future__ import annotations
import struct
from pathlib import Path
import numpy as np


def _to_uint8(a: np.ndarray) -> np.ndarray:
    if a.dtype != np.uint8:
        a = np.clip(a, 0.0, 1.0)
        a = (a * 255.0 + 0.5).astype(np.uint8)
    return a


def save_tga(path: str | Path, rgba_or_rgb: np.ndarray, *, bpp: int | None = None) -> None:
    """Save HxWx3 or HxWx4 float01 / uint8 array as TGA. bpp 24 or 32; default from channels."""
    path = Path(path)
    a = rgba_or_rgb
    if a.ndim != 3 or a.shape[2] not in (3, 4):
        raise ValueError(f"expected HxWx3/4, got {a.shape}")
    a = _to_uint8(a)
    h, w, c = a.shape
    if bpp is None:
        bpp = 24 if c == 3 else 32
    if bpp == 24:
        # BGR order, bottom-left origin (TGA)
        if c == 4:
            rgb = a[:, :, :3]
        else:
            rgb = a
        # flip vertically for TGA origin
        bgr = rgb[::-1, :, ::-1].copy()
        header = struct.pack("<BBBHHBHHHHBB", 0, 0, 2, 0, 0, 0, 0, 0, w, h, 24, 0)
        path.write_bytes(header + bgr.tobytes())
    elif bpp == 32:
        if c == 3:
            rgba = np.dstack([a, np.full((h, w), 255, np.uint8)])
        else:
            rgba = a
        # BGRA, flip Y
        bgra = rgba[::-1, :, :][:, :, [2, 1, 0, 3]].copy()
        header = struct.pack("<BBBHHBHHHHBB", 0, 0, 2, 0, 0, 0, 0, 0, w, h, 32, 8)
        path.write_bytes(header + bgra.tobytes())
    else:
        raise ValueError(f"unsupported bpp {bpp}")


def load_tga(path: str | Path) -> np.ndarray:
    """Read an uncompressed 24/32 bpp TGA back from disk -> HxWx4 uint8, TOP-DOWN rows, RGBA.

    Honours the header origin bit (bit 5 of the descriptor), so the result is what a
    viewer shows: row 0 = top of the image (UV v = 1).
    """
    b = Path(path).read_bytes()
    id_len, cmap_type, img_type = b[0], b[1], b[2]
    if img_type != 2 or cmap_type != 0:
        raise ValueError(f"unsupported TGA type {img_type} (cmap {cmap_type})")
    w, h, bpp, desc = struct.unpack("<HHBB", b[12:18])
    c = bpp // 8
    off = 18 + id_len
    a = np.frombuffer(b, np.uint8, w * h * c, off).reshape(h, w, c)
    if not (desc & 0x20):  # bottom-left origin -> flip to top-down
        a = a[::-1]
    if c == 3:
        rgba = np.dstack([a[..., 2], a[..., 1], a[..., 0], np.full((h, w), 255, np.uint8)])
    else:
        rgba = a[..., [2, 1, 0, 3]]
    return np.ascontiguousarray(rgba)
