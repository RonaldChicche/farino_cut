"""Calibración del TCP de la herramienta a partir de poses de la brida.

Posición: la punta (foco del láser) toca la misma referencia fija desde varias orientaciones. Para cada
pose de brida (R_i, p_i) en la base, R_i·t + p_i = q, con t el offset en el marco de la brida y q la
referencia. Se resuelve por mínimos cuadrados eliminando q; el residuo dice cuánto se fió el operador.

Orientación: con el haz perpendicular a la mesa (apuntando hacia abajo) se lee la brida R_s. La rotación
de la herramienta R_t cumple R_s·R_t = R_abajo, así el eje Z de la herramienta es el haz.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass, field

from server.cell.table import _mat_mul, _rot_deg, _rpy_deg

MIN_POINTS = 4
MAX_POINTS = 12
MIN_SPREAD_DEG = 30.0  # entre la pareja de poses más distintas
# Observabilidad del offset: autovalor mínimo de Σ(R_i - R̄)ᵀ(R_i - R̄) por pose. Con todas las
# orientaciones girando sobre un mismo eje, el offset a lo largo de ese eje no se puede medir.
MIN_OBSERVABILITY = 0.05
WARN_MAX_RESIDUAL_MM = 1.0
DOWN_RPY = (180.0, 0.0, 0.0)  # orientación con la que se corta: Z de la herramienta hacia abajo


@dataclass(frozen=True)
class TcpResult:
    offset: list[float]  # [x, y, z, rx, ry, rz]: TCP respecto a la brida, mm y grados
    reference: list[float]  # punto de referencia en la base (mm)
    residual_rms_mm: float
    residual_max_mm: float
    residuals_mm: list[float]
    spread_deg: float
    warnings: list[str] = field(default_factory=list)


Mat = list[list[float]]


def solve_tcp(flange_poses: Sequence[Sequence[float]], perpendicular: Sequence[float] | None = None,
              down_rpy: Sequence[float] = DOWN_RPY) -> TcpResult:
    """Offset del TCP (posición por mínimos cuadrados y, si hay pose perpendicular, rotación)."""
    if len(flange_poses) < MIN_POINTS:
        raise ValueError(f"Hacen falta al menos {MIN_POINTS} poses tocando la referencia.")
    if len(flange_poses) > MAX_POINTS:
        raise ValueError(f"Como mucho {MAX_POINTS} poses.")
    poses = [_pose(p) for p in flange_poses]
    rots = [_rot_deg(*p[3:6]) for p in poses]
    pos = [p[:3] for p in poses]
    n = len(poses)

    spread = max(_angle_deg(rots[i], rots[j]) for i in range(n) for j in range(i + 1, n))
    if spread < MIN_SPREAD_DEG:
        raise ValueError(
            f"Las orientaciones son demasiado parecidas ({spread:.0f}° como mucho): incline la herramienta "
            f"al menos {MIN_SPREAD_DEG:.0f}° entre poses."
        )

    r_mean = [[sum(r[i][j] for r in rots) / n for j in range(3)] for i in range(3)]
    p_mean = [sum(p[k] for p in pos) / n for k in range(3)]
    m = [[0.0] * 3 for _ in range(3)]
    b = [0.0] * 3
    for r, p in zip(rots, pos):
        d = [[r[i][j] - r_mean[i][j] for j in range(3)] for i in range(3)]
        e = [p_mean[k] - p[k] for k in range(3)]  # (R_i - R̄)·t = p̄ - p_i
        for i in range(3):
            for j in range(3):
                m[i][j] += sum(d[k][i] * d[k][j] for k in range(3))
            b[i] += sum(d[k][i] * e[k] for k in range(3))
    if _min_eigenvalue(m) / n < MIN_OBSERVABILITY:
        raise ValueError(
            "Las poses giran casi siempre sobre el mismo eje: incline la herramienta en direcciones distintas "
            "(adelante, atrás y a los lados)."
        )
    t = _solve3(m, b)

    tips = [[sum(r[i][k] * t[k] for k in range(3)) + p[i] for i in range(3)] for r, p in zip(rots, pos)]
    q = [sum(tip[i] for tip in tips) / n for i in range(3)]
    residuals = [math.dist(tip, q) for tip in tips]
    rms = math.sqrt(sum(v * v for v in residuals) / n)
    worst = max(residuals)

    warnings: list[str] = []
    if worst > WARN_MAX_RESIDUAL_MM:
        bad = residuals.index(worst) + 1
        warnings.append(
            f"La pose {bad} se aleja {worst:.2f} mm de la referencia: repítala o capture más poses."
        )

    rotation = [0.0, 0.0, 0.0]
    if perpendicular is not None:
        rs = _rot_deg(*_pose(perpendicular)[3:6])
        rt = _mat_mul(_transpose(rs), _rot_deg(*down_rpy))
        rotation = [_clean(v) for v in _rpy_deg(rt)]
    return TcpResult(
        offset=[*(_clean(v) for v in t), *rotation],
        reference=q,
        residual_rms_mm=rms,
        residual_max_mm=worst,
        residuals_mm=residuals,
        spread_deg=spread,
        warnings=warnings,
    )


def _pose(p: Sequence[float]) -> list[float]:
    values = [float(v) for v in p]
    if len(values) != 6 or not all(math.isfinite(v) for v in values):
        raise ValueError("Cada pose son 6 números finitos: x, y, z, rx, ry, rz.")
    return values


def _clean(v: float) -> float:
    r = round(v, 3)
    return 0.0 if r == 0 else r  # sin «-0.0»


def _transpose(r: Mat) -> Mat:
    return [[r[j][i] for j in range(3)] for i in range(3)]


def _angle_deg(a: Mat, b: Mat) -> float:
    trace = sum(a[k][i] * b[k][i] for i in range(3) for k in range(3))
    return math.degrees(math.acos(max(-1.0, min(1.0, (trace - 1.0) / 2.0))))


def _det(m: Mat) -> float:
    return (m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]))


def _solve3(m: Mat, b: list[float]) -> list[float]:
    det = _det(m)
    out = []
    for c in range(3):
        mc = [[b[i] if j == c else m[i][j] for j in range(3)] for i in range(3)]
        out.append(_det(mc) / det)
    return out


def _min_eigenvalue(m: Mat) -> float:
    """Autovalor mínimo de una matriz simétrica 3×3 (método trigonométrico)."""
    p1 = m[0][1] ** 2 + m[0][2] ** 2 + m[1][2] ** 2
    q = (m[0][0] + m[1][1] + m[2][2]) / 3.0
    if p1 == 0:
        return min(m[0][0], m[1][1], m[2][2])
    p2 = sum((m[i][i] - q) ** 2 for i in range(3)) + 2 * p1
    p = math.sqrt(p2 / 6.0)
    bm = [[(m[i][j] - (q if i == j else 0.0)) / p for j in range(3)] for i in range(3)]
    r = max(-1.0, min(1.0, _det(bm) / 2.0))
    phi = math.acos(r) / 3.0
    return q + 2 * p * math.cos(phi + 2 * math.pi / 3)
