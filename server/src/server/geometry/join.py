import math
from collections.abc import Sequence

from server.geometry.model import (
    Contour,
    Segment,
    reversed_contour,
    segment_end,
    segment_start,
)

DEFAULT_TOLERANCE_MM = 0.05


def join_contours(
    contours: Sequence[Contour], tol: float = DEFAULT_TOLERANCE_MM
) -> list[Contour]:
    joined: list[Contour] = []
    for layer in dict.fromkeys(c.layer for c in contours):
        remaining = [c for c in contours if c.layer == layer]
        while remaining:
            chain = remaining.pop(0)
            joined.append(_grow(chain, remaining, tol) if not chain.closed else chain)
    return joined


def _grow(chain: Contour, remaining: list[Contour], tol: float) -> Contour:
    segments = list(chain.segments)
    approx = chain.approx
    while True:
        head = segment_start(segments[0])
        tail = segment_end(segments[-1])
        if len(segments) >= 2 and math.dist(head, tail) <= tol:
            return _build(chain, segments, True, approx)
        for i, piece in enumerate(remaining):
            if piece.closed:
                continue
            attached = _attach(segments, piece, head, tail, tol)
            if attached is not None:
                segments = attached
                approx = approx or piece.approx
                del remaining[i]
                break
        else:
            return _build(chain, segments, False, approx)


def _attach(
    segments: list[Segment], piece: Contour, head: tuple[float, float], tail: tuple[float, float], tol: float
) -> list[Segment] | None:
    p_start = segment_start(piece.segments[0])
    p_end = segment_end(piece.segments[-1])
    if math.dist(p_start, tail) <= tol:
        return segments + piece.segments
    if math.dist(p_end, tail) <= tol:
        return segments + reversed_contour(piece).segments
    if math.dist(p_end, head) <= tol:
        return piece.segments + segments
    if math.dist(p_start, head) <= tol:
        return reversed_contour(piece).segments + segments
    return None


def _build(chain: Contour, segments: list[Segment], closed: bool, approx: bool) -> Contour:
    return Contour(id=chain.id, layer=chain.layer, closed=closed, segments=segments, approx=approx)
