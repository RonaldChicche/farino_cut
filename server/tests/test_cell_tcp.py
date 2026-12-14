import math
import random

import pytest

from server.cell.table import _mat_mul, _rot_deg, _rpy_deg
from server.cell.tcp import DOWN_RPY, MIN_OBSERVABILITY, solve_tcp

TOOL = [12.0, -30.0, 180.0]
REF = [-600.0, 150.0, 20.0]


def flange_pose(rpy, tool=TOOL, ref=REF, noise=0.0, rng=None):
    r = _rot_deg(*rpy)
    p = [ref[i] - sum(r[i][k] * tool[k] for k in range(3)) for i in range(3)]
    if noise:
        p = [v + rng.uniform(-noise, noise) for v in p]
    return [*p, *rpy]


# Herramienta hacia abajo e inclinada adelante, atrás y a los lados, como se haría con el jog.
TILTS = [(180.0, 0.0, 0.0), (150.0, 0.0, 10.0), (180.0, 30.0, -20.0), (-155.0, -5.0, 40.0), (175.0, -30.0, 90.0)]


def test_recovers_the_offset_and_the_reference_exactly():
    result = solve_tcp([flange_pose(t) for t in TILTS])
    assert result.offset[:3] == pytest.approx(TOOL, abs=1e-3)
    assert result.offset[3:] == [0.0, 0.0, 0.0]
    assert result.reference == pytest.approx(REF, abs=1e-6)
    assert result.residual_max_mm < 1e-6 and result.warnings == []


def test_four_poses_are_enough_and_the_spread_is_reported():
    result = solve_tcp([flange_pose(t) for t in TILTS[:4]])
    assert result.offset[:3] == pytest.approx(TOOL, abs=1e-3)
    assert result.spread_deg > 30


def test_hand_positioning_noise_gives_a_small_error_and_its_residual():
    rng = random.Random(7)
    result = solve_tcp([flange_pose(t, noise=0.3, rng=rng) for t in TILTS])
    assert math.dist(result.offset[:3], TOOL) < 2.0
    assert 0 < result.residual_rms_mm < 1.0


def test_a_badly_touched_pose_is_flagged():
    poses = [flange_pose(t) for t in TILTS]
    poses[2][0] += 4.0
    result = solve_tcp(poses)
    assert result.residual_max_mm > 1.0
    assert any("pose 3" in w for w in result.warnings)


def test_too_few_or_too_similar_poses_are_refused():
    with pytest.raises(ValueError, match="al menos 4"):
        solve_tcp([flange_pose(t) for t in TILTS[:3]])
    similar = [(180.0, 0.0, 0.0), (178.0, 2.0, 0.0), (179.0, -3.0, 5.0), (181.0, 1.0, -4.0)]
    with pytest.raises(ValueError, match="parecidas"):
        solve_tcp([flange_pose(t) for t in similar])


def test_rotating_only_about_one_axis_cannot_see_the_offset_along_it():
    # Girar solo alrededor del eje de la herramienta (Rz con la brida hacia abajo) no mide su largo.
    spin = [(180.0, 0.0, a) for a in (0.0, 60.0, 120.0, 180.0)]
    with pytest.raises(ValueError, match="mismo eje"):
        solve_tcp([flange_pose(t) for t in spin])


def test_a_typical_set_is_well_above_the_observability_threshold():
    from server.cell import tcp

    rots = [_rot_deg(*t) for t in TILTS[:4]]
    n = len(rots)
    mean = [[sum(r[i][j] for r in rots) / n for j in range(3)] for i in range(3)]
    m = [[sum(sum((r[k][i] - mean[k][i]) * (r[k][j] - mean[k][j]) for k in range(3)) for r in rots)
          for j in range(3)] for i in range(3)]
    assert tcp._min_eigenvalue(m) / n > 2 * MIN_OBSERVABILITY


def test_min_eigenvalue_matches_a_diagonal_case():
    from server.cell import tcp

    assert tcp._min_eigenvalue([[3.0, 0, 0], [0, 1.0, 0], [0, 0, 2.0]]) == pytest.approx(1.0)
    assert tcp._min_eigenvalue([[2.0, 1.0, 0], [1.0, 2.0, 0], [0, 0, 5.0]]) == pytest.approx(1.0)


def test_perpendicular_pose_gives_the_tool_rotation_so_its_z_is_the_beam():
    true_rot = (0.0, 35.0, 0.0)  # herramienta montada en diagonal: 35° respecto a la brida
    rt = _rot_deg(*true_rot)
    # Con el haz perpendicular a la mesa, la brida queda en R_abajo·R_tᵀ.
    rs = _mat_mul(_rot_deg(*DOWN_RPY), [[rt[j][i] for j in range(3)] for i in range(3)])
    perpendicular = [0.0, 0.0, 400.0, *_rpy_deg(rs)]
    result = solve_tcp([flange_pose(t) for t in TILTS], perpendicular=perpendicular)
    assert result.offset[3:] == pytest.approx(list(true_rot), abs=1e-3)
    # El eje Z de la herramienta, visto desde la base en la pose perpendicular, apunta hacia abajo.
    tool_in_base = _mat_mul(_rot_deg(*perpendicular[3:]), _rot_deg(*result.offset[3:]))
    assert [tool_in_base[i][2] for i in range(3)] == pytest.approx([0.0, 0.0, -1.0], abs=1e-6)


def test_bad_numbers_are_refused():
    poses = [flange_pose(t) for t in TILTS]
    poses[0][4] = float("nan")
    with pytest.raises(ValueError, match="finitos"):
        solve_tcp(poses)
