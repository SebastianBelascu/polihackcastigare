"""Floor plan photo -> room geometry, read by a vision model.

The client photographs a plan (sketch, apartment plan, PDF screenshot); the model returns the
room outline with doors and windows in the same shape the room editor uses. Nothing is saved:
the result fills the editor and the client still confirms it (human in the loop)."""

import base64
import json

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from openai import AsyncOpenAI

from app.core.config import settings
from app.core.security import Actor, current_actor

router = APIRouter()

PROMPT = """You read architectural floor plans (photos, sketches, screenshots).
Extract ONE room as a polygon so a furniture configurator can use it.

Which room: the kitchen if one is labelled (bucătărie / kitchen / living+kitchen); otherwise the
room the dimensions refer to; otherwise the largest room.

Coordinates, all in millimetres:
- x grows to the RIGHT of the image, z grows DOWN the image.
- outline_mm starts at the top-left corner of the room and goes CLOCKWISE as seen in the image,
  so wall 0 is the top wall. Wall i runs from outline_mm[i] to outline_mm[i+1] (last wraps to 0).
- Use the dimensions written on the plan (cm or m; convert to mm). Interior dimensions if both.
  If a side has no number, infer it from the drawn proportions of a side that has one.
- Most walls are axis-aligned: keep right angles exact unless the plan clearly shows a slant.
- height_mm: the ceiling height if written, else 2600.

Openings (doors and windows of this room only):
- wall_index: the wall it sits on; offset_mm: distance from the START corner of that wall
  (outline_mm[wall_index]) to the near edge of the opening; width_mm: its width.
- Doors: height_mm 2100, sill_mm 0 unless written. Windows: height_mm 1400, sill_mm 900 unless written.

notes: one short sentence in Romanian about what you read and what you had to guess."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["outline_mm", "height_mm", "openings", "notes"],
    "properties": {
        "outline_mm": {"type": "array", "items": {"type": "array", "items": {"type": "number"}}},
        "height_mm": {"type": "number"},
        "openings": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["type", "wall_index", "offset_mm", "width_mm", "height_mm", "sill_mm"],
                "properties": {
                    "type": {"type": "string", "enum": ["door", "window"]},
                    "wall_index": {"type": "integer"},
                    "offset_mm": {"type": "number"},
                    "width_mm": {"type": "number"},
                    "height_mm": {"type": "number"},
                    "sill_mm": {"type": "number"},
                },
            },
        },
        "notes": {"type": "string"},
    },
}


def r10(v: float) -> int:
    return int(round(v / 10) * 10)


def tidy(raw: dict) -> dict:
    """Snap to 10 mm, move the outline to the origin, drop openings that do not fit their wall."""
    pts = [p for p in raw.get("outline_mm", []) if len(p) >= 2]
    if len(pts) < 3:
        raise HTTPException(422, "Nu am găsit conturul camerei în imagine. Încearcă o poză mai clară.")
    x0, z0 = min(p[0] for p in pts), min(p[1] for p in pts)
    outline = [[r10(p[0] - x0), r10(p[1] - z0)] for p in pts]
    # drop repeated corners (the model sometimes closes the polygon)
    outline = [p for i, p in enumerate(outline) if i == 0 or p != outline[i - 1]]
    if len(outline) > 3 and outline[-1] == outline[0]:
        outline.pop()
    n = len(outline)
    lengths = [((outline[(i + 1) % n][0] - outline[i][0]) ** 2 + (outline[(i + 1) % n][1] - outline[i][1]) ** 2) ** 0.5
               for i in range(n)]
    height = r10(raw.get("height_mm") or 2600)
    openings = []
    for k, o in enumerate(raw.get("openings", [])):
        wall = int(o["wall_index"]) % n
        width = r10(max(300, o["width_mm"]))
        if width > lengths[wall]:
            continue
        offset = r10(min(max(0, o["offset_mm"]), lengths[wall] - width))
        door = o["type"] == "door"
        sill = 0 if door else r10(o.get("sill_mm") or 900)
        h = r10(min(o.get("height_mm") or (2100 if door else 1400), height - sill))
        item = {"id": f"{o['type']}_plan_{k}", "type": o["type"], "wall_index": wall,
                "offset_mm": offset, "width_mm": width, "height_mm": h}
        if not door:
            item["sill_mm"] = sill
        openings.append(item)
    return {"outline_mm": outline, "height_mm": height, "openings": openings, "notes": raw.get("notes", "")}


@router.post("/room/from-plan")
async def room_from_plan(file: UploadFile, actor: Actor = Depends(current_actor)):
    cfg = settings()
    if not cfg.openai_api_key:
        raise HTTPException(503, "Citirea planului nu e configurată (lipsește OPENAI_API_KEY).")
    if not (file.content_type or "").startswith("image/"):
        raise HTTPException(415, "Trimite o imagine (JPG sau PNG) cu planul.")
    data = await file.read()
    if len(data) > 15_000_000:
        raise HTTPException(413, "Imaginea are peste 15 MB.")
    url = f"data:{file.content_type};base64,{base64.b64encode(data).decode()}"
    model = cfg.design_model
    extra = {"reasoning_effort": "low"} if model.startswith(("gpt-5", "o1", "o3", "o4")) else {}
    client = AsyncOpenAI(api_key=cfg.openai_api_key, timeout=120)
    res = await client.chat.completions.create(
        model=model,
        messages=[
            {"role": "system", "content": PROMPT},
            {"role": "user", "content": [
                {"type": "text", "text": "Citește camera din acest plan."},
                {"type": "image_url", "image_url": {"url": url, "detail": "high"}},
            ]},
        ],
        response_format={"type": "json_schema", "json_schema": {"name": "room", "strict": True, "schema": SCHEMA}},
        **extra,
    )
    try:
        raw = json.loads(res.choices[0].message.content or "{}")
    except json.JSONDecodeError:
        raise HTTPException(502, "Modelul nu a răspuns cu un plan valid. Încearcă din nou.")
    return tidy(raw)
