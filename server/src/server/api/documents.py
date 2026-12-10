import re
from typing import Annotated, Literal, Union
from uuid import uuid4

from ezdxf.lldxf.const import DXFStructureError
from fastapi import APIRouter, Body, Depends, Form, HTTPException, Response, UploadFile
from pydantic import AfterValidator, BaseModel, Field, model_validator

from server.api.jobs import PlacementIn
from server.api.state import Services, get_services
from server.geometry import drawing
from server.geometry.dxf import read_dxf
from server.geometry.drawing import export_dxf
from server.geometry.model import Contour, Document, bounds_of, contour_bounds, make_document
from server.geometry.placement import Placement, fits_table, place_contours

MAX_DXF_BYTES = 20 * 1024 * 1024
DEFAULT_DOCUMENT_NAME = "Documento nuevo"
_UNSAFE_NAME_CHARS = re.compile(r"[^A-Za-z0-9_-]")


def _no_control_chars(value: str) -> str:
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise ValueError("la capa no puede contener caracteres de control")
    return value


Num = Annotated[float, Field(ge=-1e6, le=1e6, allow_inf_nan=False)]
Pos = Annotated[float, Field(gt=0, le=1e6, allow_inf_nan=False)]
Ang = Annotated[float, Field(ge=-3600, le=3600, allow_inf_nan=False)]
Layer = Annotated[str, Field(min_length=1, max_length=100), AfterValidator(_no_control_chars)]
Pt = tuple[Num, Num]

router = APIRouter(prefix="/api/documents")


class LineDraw(BaseModel):
    kind: Literal["line"]
    a: Pt
    b: Pt
    layer: Layer = "0"

    @model_validator(mode="after")
    def not_zero_length(self) -> "LineDraw":
        if self.a == self.b:
            raise ValueError("la línea no puede tener longitud cero")
        return self


class RectDraw(BaseModel):
    kind: Literal["rect"]
    x: Num
    y: Num
    w: Pos
    h: Pos
    radius: Annotated[float, Field(ge=0, le=1e6)] = 0.0
    layer: Layer = "0"

    @model_validator(mode="after")
    def radius_fits(self) -> "RectDraw":
        if self.radius > min(self.w, self.h) / 2:
            raise ValueError("el radio no puede superar la mitad del lado menor")
        return self


class CircleDraw(BaseModel):
    kind: Literal["circle"]
    c: Pt
    r: Pos
    layer: Layer = "0"


class ArcDraw(BaseModel):
    kind: Literal["arc"]
    c: Pt
    r: Pos
    start: Ang
    end: Ang
    ccw: bool = True
    layer: Layer = "0"

    @model_validator(mode="after")
    def has_sweep(self) -> "ArcDraw":
        sweep = abs(self.end - self.start)
        if sweep < 1e-9:
            raise ValueError("el arco no puede tener ángulo cero")
        if sweep > 360 + 1e-9:
            raise ValueError("el arco no puede barrer más de 360°")
        return self


class PolylineDraw(BaseModel):
    kind: Literal["polyline"]
    points: list[Pt] = Field(min_length=2, max_length=10_000)
    closed: bool = False
    layer: Layer = "0"

    @model_validator(mode="after")
    def has_length(self) -> "PolylineDraw":
        if all(p == self.points[0] for p in self.points):
            raise ValueError("la polilínea no puede ser un solo punto")
        return self


DrawIn = Annotated[
    Union[LineDraw, RectDraw, CircleDraw, ArcDraw, PolylineDraw],
    Field(discriminator="kind"),
]


class PatchIn(BaseModel):
    move: Pt | None = None
    rotate_deg: Ang | None = None
    layer: Layer | None = None
    delete: bool = False


def _next_id(contours: list[Contour]) -> str:
    taken = {c.id for c in contours}
    n = len(contours) + 1
    while f"c{n}" in taken:
        n += 1
    return f"c{n}"


def _build(draw, contour_id: str) -> Contour:
    if isinstance(draw, LineDraw):
        return drawing.line(contour_id, draw.a, draw.b, draw.layer)
    if isinstance(draw, RectDraw):
        return drawing.rect(contour_id, draw.x, draw.y, draw.w, draw.h, draw.radius, draw.layer)
    if isinstance(draw, CircleDraw):
        return drawing.circle(contour_id, draw.c, draw.r, draw.layer)
    if isinstance(draw, ArcDraw):
        return drawing.arc(contour_id, draw.c, draw.r, draw.start, draw.end, draw.ccw, draw.layer)
    return drawing.polyline(contour_id, draw.points, draw.closed, draw.layer)


def _rotate_about_center(contour: Contour, deg: float) -> Contour:
    x0, y0, x1, y1 = contour_bounds(contour)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    moved = place_contours([contour], Placement(dx=-cx, dy=-cy))
    turned = place_contours(moved, Placement(rot_deg=deg))
    return place_contours(turned, Placement(dx=cx, dy=cy))[0]


def _require(s: Services, doc_id: str) -> Document:
    doc = s.documents.get(doc_id)
    if doc is None:
        raise HTTPException(404, "Documento no encontrado.")
    return doc


@router.post("")
def upload(
    file: UploadFile,
    units: Annotated[str | None, Form()] = None,
    s: Services = Depends(get_services),
) -> Document:
    data = file.file.read(MAX_DXF_BYTES + 1)
    if len(data) > MAX_DXF_BYTES:
        raise HTTPException(413, "El DXF supera el límite de 20 MB.")
    try:
        doc = read_dxf(data, doc_id=uuid4().hex, name=file.filename or "", units=units or None)
    except UnicodeDecodeError as exc:
        raise HTTPException(422, "El archivo no es un DXF de texto válido.") from exc
    except ValueError as exc:
        if isinstance(exc.__cause__, DXFStructureError):
            raise HTTPException(422, "El archivo DXF no es válido.") from exc
        raise HTTPException(422, str(exc)) from exc
    s.documents.save(doc)
    return doc


class EmptyIn(BaseModel):
    name: str = Field(default=DEFAULT_DOCUMENT_NAME, max_length=200)


@router.post("/empty")
def create_empty(body: EmptyIn | None = Body(default=None), s: Services = Depends(get_services)) -> Document:
    name = body.name if body is not None else DEFAULT_DOCUMENT_NAME
    doc = make_document(uuid4().hex, name, [], "mm", 0)
    s.documents.save(doc)
    return doc


@router.delete("/{doc_id}")
def delete_document(doc_id: str, s: Services = Depends(get_services)) -> dict[str, bool]:
    if not s.documents.delete(doc_id):
        raise HTTPException(404, "Documento no encontrado.")
    return {"ok": True}


@router.get("/{doc_id}")
def get_document(doc_id: str, s: Services = Depends(get_services)) -> Document:
    return _require(s, doc_id)


class PlacedIn(BaseModel):
    placement: PlacementIn = Field(default_factory=PlacementIn)
    # Capa -> material. Si viene, fits_cut solo mira esas capas (lo que el plan corta); si no, es igual a fits_table.
    layer_recipes: dict[str, str] | None = None


@router.post("/{doc_id}/placed")
def placed(doc_id: str, body: PlacedIn, s: Services = Depends(get_services)) -> dict:
    # Misma colocación y mismo ajuste que usa el plan: el cliente no repite esa matemática.
    doc = _require(s, doc_id)
    placement = Placement(**body.placement.model_dump())
    contours = place_contours(doc.contours, placement)
    bounds = bounds_of(contours)
    size = s.table.get().size_mm
    all_fit = fits_table(doc.contours, size, placement)
    cut_fit = all_fit if body.layer_recipes is None else fits_table(
        [c for c in doc.contours if c.layer in body.layer_recipes], size, placement)
    return {
        "contours": [c.model_dump() for c in contours],
        "bounds": list(bounds) if bounds is not None else None,
        "fits_table": all_fit,
        "fits_cut": cut_fit,
    }


@router.post("/{doc_id}/contours")
def add_contour(doc_id: str, draw: DrawIn, s: Services = Depends(get_services)) -> Document:
    def change(doc: Document) -> Document:
        try:
            contour = _build(draw, _next_id(doc.contours))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        return make_document(doc.id, doc.name, [*doc.contours, contour], doc.units, doc.skipped)

    return _update(s, doc_id, change)


@router.patch("/{doc_id}/contours/{contour_id}")
def patch_contour(
    doc_id: str, contour_id: str, body: PatchIn, s: Services = Depends(get_services)
) -> Document:
    def change(doc: Document) -> Document:
        index = next((i for i, c in enumerate(doc.contours) if c.id == contour_id), None)
        if index is None:
            raise HTTPException(404, "Contorno no encontrado.")
        contours = list(doc.contours)
        if body.delete:
            del contours[index]
        else:
            c = contours[index]
            if body.move is not None:
                c = place_contours([c], Placement(dx=body.move[0], dy=body.move[1]))[0]
            if body.rotate_deg is not None:
                c = _rotate_about_center(c, body.rotate_deg)
            if body.layer is not None:
                c = c.model_copy(update={"layer": body.layer})
            contours[index] = c
        return make_document(doc.id, doc.name, contours, doc.units, doc.skipped)

    return _update(s, doc_id, change)


@router.get("/{doc_id}/export.dxf")
def export(doc_id: str, s: Services = Depends(get_services)) -> Response:
    doc = _require(s, doc_id)
    # Solo ASCII: las cabeceras HTTP van en latin-1 y el nombre no puede romper la respuesta.
    stem = _UNSAFE_NAME_CHARS.sub("", doc.name) or doc.id
    return Response(
        content=export_dxf(doc),
        media_type="application/dxf",
        headers={"Content-Disposition": f'attachment; filename="{stem}.dxf"'},
    )


def _update(s: Services, doc_id: str, change) -> Document:
    doc = s.documents.update(doc_id, change)
    if doc is None:
        raise HTTPException(404, "Documento no encontrado.")
    return doc
