"""Convert local GeoJSON, KML and GPX bytes without following document references."""

from __future__ import annotations

import json
from xml.etree.ElementTree import Element, TreeBuilder
from xml.parsers import expat

from chatbot.geodata import MAX_FEATURES, limit_error
from chatbot.tool_error import ToolError

MAX_XML_ELEMENTS = 120_000
MAX_XML_DEPTH = 48
_KML_SHAPES = {"Point", "LineString", "Polygon"}


def _xml(body: bytes) -> Element:
    builder = TreeBuilder()
    parser = expat.ParserCreate(namespace_separator="}")
    depth = count = 0

    def start(tag, attrs):
        nonlocal depth, count
        depth += 1
        count += 1
        if depth > MAX_XML_DEPTH or count > MAX_XML_ELEMENTS:
            raise limit_error("XML", f"{MAX_XML_DEPTH} levels or {MAX_XML_ELEMENTS:,} elements")
        builder.start(tag.rsplit("}", 1)[-1], attrs)

    def end(tag):
        nonlocal depth
        builder.end(tag.rsplit("}", 1)[-1])
        depth -= 1

    def forbid(*_):
        raise ToolError("XML document types and entities are disabled. Export a standalone KML or GPX file.")

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = builder.data
    parser.StartDoctypeDeclHandler = forbid
    parser.ExternalEntityRefHandler = forbid
    try:
        parser.Parse(body, True)
    except (expat.ExpatError, LookupError):
        raise ToolError("download is not valid KML or GPX XML. Check the export format.") from None
    return builder.close()


def _feature(kind: str, coordinates: list, properties: dict) -> dict:
    return {"type": "Feature", "geometry": {"type": kind, "coordinates": coordinates}, "properties": properties}


def _fields(node: Element, names: tuple[str, ...]) -> dict:
    return {name: value for name in names if (value := node.findtext(name))}


def _numbers(values, field: str) -> list:
    try:
        return [float(v) for v in values]
    except (ValueError, TypeError):
        raise ToolError(f"{field} contains a missing or invalid coordinate.") from None


def _kml_coordinates(node: Element, path: str = "coordinates") -> list:
    return [_numbers(p.split(","), f"KML {path}[{i}]")
            for i, p in enumerate(node.findtext(path, "").split())]


def _kml_shapes(node: Element):
    for child in node:
        kind = child.tag
        if kind == "MultiGeometry":
            yield from _kml_shapes(child)
        elif kind in _KML_SHAPES:
            if kind == "Polygon":
                path = "LinearRing/coordinates"
                rings = child.findall("outerBoundaryIs") + child.findall("innerBoundaryIs")
                if len(child.findall("outerBoundaryIs")) != 1:
                    raise ToolError("KML Polygon must contain one outerBoundaryIs.")
                yield kind, [_kml_coordinates(ring, path) for ring in rings]
            else:
                coords = _kml_coordinates(child)
                if kind == "Point":
                    if len(coords) != 1:
                        raise ToolError("KML Point coordinates must contain one position.")
                    yield kind, coords[0]
                else:
                    yield kind, coords


def _kml(root: Element):
    for node in root.iter("Placemark"):
        props = _fields(node, ("name", "description"))
        for row in node.findall("ExtendedData/Data"):
            if row.get("name") and (value := row.findtext("value")):
                props.setdefault(row.get("name"), value)
        for row in node.findall("ExtendedData/SchemaData/SimpleData"):
            if row.get("name") and row.text:
                props.setdefault(row.get("name"), row.text)
        for kind, coords in _kml_shapes(node):
            yield _feature(kind, coords, props)


def _gpx_position(node: Element) -> list:
    values = [node.get("lon"), node.get("lat")]
    if (ele := node.findtext("ele")) is not None:
        values.append(ele)
    return _numbers(values, f"GPX {node.tag} lon, lat or ele")


def _gpx(root: Element):
    fields = ("name", "desc", "type", "number")
    for node in root:
        props = _fields(node, (*fields, "time") if node.tag == "wpt" else fields)
        if node.tag == "wpt":
            yield _feature("Point", _gpx_position(node), props)
        elif node.tag == "rte":
            yield _feature("LineString", [_gpx_position(p) for p in node.findall("rtept")], props)
        elif node.tag == "trk":
            segments = [[_gpx_position(p) for p in seg.findall("trkpt")] for seg in node.findall("trkseg")]
            if not segments:
                raise ToolError("GPX trk must contain at least one trkseg.")
            yield _feature("MultiLineString", segments, props)


def convert(body: bytes, format_hint: str | None = None) -> tuple[dict, str, list[str]]:
    if format_hint == "geojson" or (format_hint is None
                                    and body.removeprefix(b"\xef\xbb\xbf").lstrip().startswith((b"{", b"["))):
        try:
            data = json.loads(body)
        except (ValueError, RecursionError):
            raise ToolError("download contains invalid GeoJSON. Check the export and its nesting.") from None
        if not isinstance(data, dict):
            raise ToolError("downloaded GeoJSON must be a Feature or FeatureCollection object.")
        return data, "geojson", []
    root = _xml(body)
    if root.tag not in {"kml", "gpx"} or (format_hint and format_hint != root.tag):
        raise ToolError("download must be GeoJSON, KML or GPX. Check the format and public export URL.")
    features = []
    warnings = []
    if root.tag == "kml":
        warnings.append("KML styles, overlays and external references were ignored.")
        if any(node.find("MultiGeometry") is not None for node in root.iter("Placemark")):
            warnings.append("KML MultiGeometry was split into individual features.")
    else:
        warnings.append("GPX was imported as static geometry. Track timestamps are not used for playback.")
    for feature in (_kml(root) if root.tag == "kml" else _gpx(root)):
        if len(features) == MAX_FEATURES:
            raise limit_error("converted geometry", f"{MAX_FEATURES:,} features")
        features.append(feature)
    if not features:
        raise ToolError(f"download contains no supported {root.tag.upper()} features."
                        " Export points, lines or polygons as a standalone file.")
    return {"type": "FeatureCollection", "features": features}, root.tag, warnings
