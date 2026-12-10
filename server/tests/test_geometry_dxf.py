import io

import ezdxf
import pytest

from server.geometry.dxf import read_dxf
from server.geometry.model import segment_length


def _add(msp, kind):
    attrs = {"layer": "CORTE"}
    if kind == "line":
        msp.add_line((0, 0), (10, 0), dxfattribs=attrs)
    elif kind == "arc":
        msp.add_arc((0, 0), 5, 0, 90, dxfattribs=attrs)
    elif kind == "circle":
        msp.add_circle((0, 0), 5, dxfattribs=attrs)
    elif kind == "lwpolyline":
        msp.add_lwpolyline([(0, 0, 0.5), (10, 0, 0)], format="xyb", dxfattribs=attrs)
    elif kind == "polyline":
        msp.add_polyline2d([(0, 0), (10, 0), (10, 10)], close=True, dxfattribs=attrs)
    elif kind == "spline":
        msp.add_spline(fit_points=[(0, 0), (10, 5), (20, 0)], dxfattribs=attrs)
    elif kind == "ellipse":
        msp.add_ellipse((0, 0), major_axis=(10, 0), ratio=0.5, dxfattribs=attrs)


def _read(tmp_path, build):
    dwg = ezdxf.new("R2010", units=ezdxf.units.MM)
    build(dwg)
    path = tmp_path / "pieza.dxf"
    dwg.saveas(path)
    return read_dxf(path)


@pytest.mark.parametrize(
    "kind, closed, approx, types",
    [
        ("line", False, False, ["line"]),
        ("arc", False, False, ["arc"]),
        ("circle", True, False, ["circle"]),
        ("lwpolyline", False, False, ["arc"]),
        ("polyline", True, False, ["line", "line", "line"]),
        ("spline", False, True, None),
        ("ellipse", True, True, None),
    ],
)
def test_read_entity_kinds(tmp_path, kind, closed, approx, types):
    def build(dwg):
        _add(dwg.modelspace(), kind)
        dwg.modelspace().add_text("nota", dxfattribs={"layer": "TEXTO"})

    doc = _read(tmp_path, build)

    assert doc.layers == ["CORTE"]
    (contour,) = doc.contours
    assert (contour.closed, contour.approx, contour.layer) == (closed, approx, "CORTE")
    if types is not None:
        assert [s.type for s in contour.segments] == types
    else:
        assert all(s.type == "line" for s in contour.segments)


def test_degenerate_entities_are_dropped(tmp_path):
    doc = _read(tmp_path, lambda d: (d.modelspace().add_lwpolyline([(0, 0)]), d.modelspace().add_line((5, 5), (5, 5))))
    assert doc.contours == []


def test_arc_with_negative_extrusion_is_read_in_wcs(tmp_path):
    doc = _read(tmp_path, lambda d: d.modelspace().add_arc((10, 0), 5, 0, 90, dxfattribs={"extrusion": (0, 0, -1)}))
    arc = doc.contours[0].segments[0]
    assert arc.c == pytest.approx((-10, 0)) and (arc.start, arc.end) == pytest.approx((90, 180))


def test_insert_block_is_expanded_into_its_layer(tmp_path):
    def build(d):
        d.blocks.new("B").add_circle((0, 0), 2)
        d.modelspace().add_blockref("B", (10, 10), dxfattribs={"layer": "CORTE"})

    (contour,) = _read(tmp_path, build).contours
    assert contour.layer == "CORTE" and contour.segments[0].type == "circle"


def test_hidden_entities_are_skipped_and_counted(tmp_path):
    def build(d):
        d.layers.add("APAGADA").off()
        d.layers.add("CONGELADA").freeze()
        m = d.modelspace()
        m.add_line((0, 0), (10, 0), dxfattribs={"layer": "APAGADA"})
        m.add_line((0, 5), (10, 5), dxfattribs={"layer": "CONGELADA"})
        m.add_line((0, 9), (10, 9), dxfattribs={"invisible": 1})

    doc = _read(tmp_path, build)
    assert doc.contours == [] and doc.skipped == 3


def test_insunits_inches_are_converted_to_mm():
    dwg = ezdxf.new("R2010", units=ezdxf.units.IN)
    dwg.modelspace().add_line((0, 0), (10, 0))
    stream = io.StringIO()
    dwg.write(stream)

    doc = read_dxf(stream.getvalue().encode())

    assert doc.units == "in"
    assert segment_length(doc.contours[0].segments[0]) == pytest.approx(254)


def test_minsert_imports_every_copy(tmp_path):
    def build(d):
        d.blocks.new("B").add_circle((0, 0), 2)
        d.modelspace().add_blockref("B", (0, 0), dxfattribs={"row_count": 2, "column_count": 3, "row_spacing": 10, "column_spacing": 10})

    assert len(_read(tmp_path, build).contours) == 6
