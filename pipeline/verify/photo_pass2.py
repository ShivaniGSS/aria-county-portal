"""Second photo pass: the PCI (ASTM D6433) distresses the first pass did not look for, plus a stricter re-check of
potholes and patches. Same photos and the same 24-78 ft window as visual_pass1.csv (see adapters/distresses.py).

Types: block cracking, slippage cracking, raveling, weathering, bleeding; potholes and patches re-rated with
definitions that separate an open pothole from a filled one and a patch from crack sealant or a stain, each with its
distance ahead so it can be placed on the road.

Rater: claude-opus-5-5 through the Message Batches API (half price). Usage:
  python verify/photo_pass2.py pilot Blue_T4_1552 Blue_T4_1325   # synchronous, prints answers, usage and cost
  python verify/photo_pass2.py submit                            # one batch over every stop in visual_pass1.csv
  python verify/photo_pass2.py collect <batch_id>                # waits for the batch, writes visual_pass2.csv
"""
import base64
import io
import json
import sys
import time
from pathlib import Path

import anthropic
import pandas as pd
from PIL import Image, ImageDraw

ROAD = "beaverton-rd"
RAW = Path.home() / "aria-data" / "beaverton_raw"
OUT = Path(__file__).resolve().parents[1] / "aria" / "pavement_reviews" / ROAD
MODEL = "claude-opus-5-5"
PRICE = {"in": 4.0, "out": 20.0}               # $ per MTok, standard; the batch is half
FWD_FACE = 3                                   # cube face looking along the drive (south on Beaverton)
F, HORIZON, CAM_H = 1024.0, 1024.0, 7.8        # focal px of a 2048 face, horizon row, camera height ft
TICKS = (24, 40, 60, 78)
CROP = (256, 1080, 1792, 1400)                 # x0, y0, x1, y1 in the 2048 face: ~145 ft down to ~25 ft ahead

row = lambda d: HORIZON + F * CAM_H / d       # image row of the road d ft ahead


def crop(stop):
    im = Image.open(RAW / stop / f"Img_{FWD_FACE}_2048.jpg").convert("RGB").crop(CROP)
    dr = ImageDraw.Draw(im)
    for d in TICKS:
        y = row(d) - CROP[1]
        for x0 in (0, im.width - 40):
            dr.line([(x0, y), (x0 + 40, y)], fill=(255, 220, 0), width=3)
        dr.text((44, y - 14), f"{d} ft", fill=(255, 220, 0))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=92)
    return base64.standard_b64encode(buf.getvalue()).decode()


PROMPT = """This is a forward-looking photo from a survey van on a two-lane rural asphalt road in Illinois, taken in March.
Yellow ticks at the image edges mark the road 24, 40, 60 and 78 ft ahead of the camera. Judge only the pavement
between the 24 ft and 78 ft ticks, both lanes, between the edge lines. Ignore the van hood at the bottom.

Report what you can actually see. If shadow, glare, blur or a vehicle hides the pavement in that window, set
judgeable to false and say why; do not guess.

Definitions (ASTM D6433, asphalt roads):
- Block cracking: interconnected cracks that divide the surface into roughly rectangular pieces about 1 ft to 10 ft
  across, over large areas and not limited to the wheel paths. Small many-sided pieces in a wheel path are alligator
  cracking, not block cracking.
- Slippage cracking: crescent or half-moon shaped cracks, usually where vehicles brake or turn.
- Raveling: aggregate particles dislodged from the surface: a pitted, rough, open texture with missing stones.
- Weathering: binder worn off the surface so the aggregate stands out and the surface looks grey, dry or bleached,
  without stones missing.
- Bleeding: a shiny, black, glass-like film of binder on the surface, usually in the wheel paths.
- Pothole: an open, bowl-shaped hole with depth and sharp edges. A pothole that has been filled is a patch.
- Patch: an area where the pavement was removed and replaced, or new material laid over it, with visible edges.
  Crack sealant (thin dark bands that follow cracks), oil drips and damp or dark stains without edges are not patches;
  list them with kind "sealant" or "stain" so they are not counted.

For each distress give extent: "none", "localized" (one spot or a small part of the window) or "widespread" (much of
the window), and your confidence. For every pothole and patch-like area give its distance ahead in feet (read from the
ticks) and where across the road it is."""

LEVEL = {"type": "string", "enum": ["none", "localized", "widespread"]}
CONF = {"type": "string", "enum": ["low", "medium", "high"]}
ACROSS = {"type": "string", "enum": ["left edge", "left lane", "centre", "right lane", "right edge", "full width"]}
DISTRESS = {"type": "object", "properties": {"extent": LEVEL, "confidence": CONF}, "required": ["extent", "confidence"],
            "additionalProperties": False}
SCHEMA = {
    "type": "object",
    "properties": {
        "judgeable": {"type": "boolean"},
        "not_judgeable_reason": {"type": "string"},
        "block_cracking": DISTRESS, "slippage_cracking": DISTRESS, "raveling": DISTRESS,
        "weathering": DISTRESS, "bleeding": DISTRESS,
        "potholes": {"type": "array", "items": {"type": "object", "properties": {
            "from_ft": {"type": "number"}, "to_ft": {"type": "number"}, "across": ACROSS, "confidence": CONF},
            "required": ["from_ft", "to_ft", "across", "confidence"], "additionalProperties": False}},
        "patch_like": {"type": "array", "items": {"type": "object", "properties": {
            "kind": {"type": "string", "enum": ["patch", "filled pothole", "sealant", "stain", "unsure"]},
            "from_ft": {"type": "number"}, "to_ft": {"type": "number"}, "across": ACROSS, "confidence": CONF},
            "required": ["kind", "from_ft", "to_ft", "across", "confidence"], "additionalProperties": False}},
        "note": {"type": "string"},
    },
    "required": ["judgeable", "not_judgeable_reason", "block_cracking", "slippage_cracking", "raveling", "weathering",
                 "bleeding", "potholes", "patch_like", "note"],
    "additionalProperties": False,
}


def params(stop):
    return {"model": MODEL, "max_tokens": 16000, "thinking": {"type": "adaptive"},
            "output_config": {"effort": "high", "format": {"type": "json_schema", "schema": SCHEMA}},
            "messages": [{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": crop(stop)}},
                {"type": "text", "text": PROMPT}]}]}


def answer(msg):
    if msg.stop_reason == "refusal":
        return {"error": "refusal"}
    if msg.stop_reason == "max_tokens":
        return {"error": "max_tokens"}
    return json.loads(next(b.text for b in msg.content if b.type == "text"))


def cost(usage, batch):
    c = (usage.input_tokens * PRICE["in"] + usage.output_tokens * PRICE["out"]) / 1e6
    return c / 2 if batch else c


def stops():
    return pd.read_csv(OUT / "visual_pass1.csv")[["stop", "station_ft"]]


def pilot(names):
    client = anthropic.Anthropic()
    total = 0.0
    for s in names:
        msg = client.messages.create(**params(s))
        total += cost(msg.usage, False)
        print(s, json.dumps(answer(msg), indent=1))
        print(f"  usage in {msg.usage.input_tokens} out {msg.usage.output_tokens}  ${cost(msg.usage, False):.4f}")
    per = total / len(names)
    n = len(stops())
    print(f"\npilot ${total:.3f}; full run of {n} stops by batch ~ ${per * n / 2:.2f} (at this pilot's average)")


def submit():
    from anthropic.types.message_create_params import MessageCreateParamsNonStreaming
    from anthropic.types.messages.batch_create_params import Request
    client = anthropic.Anthropic()
    reqs = [Request(custom_id=s, params=MessageCreateParamsNonStreaming(**params(s))) for s in stops().stop]
    b = client.messages.batches.create(requests=reqs)
    (OUT / "visual_pass2_batch.txt").write_text(b.id + "\n")
    print(b.id, b.processing_status, len(reqs), "requests")


def collect(batch_id):
    client = anthropic.Anthropic()
    while (b := client.messages.batches.retrieve(batch_id)).processing_status != "ended":
        print(time.strftime("%H:%M"), b.processing_status, b.request_counts, flush=True)
        time.sleep(120)
    st = stops().set_index("stop").station_ft
    rows, raw, spent = [], [], 0.0
    for r in client.messages.batches.results(batch_id):
        if r.result.type != "succeeded":
            rows.append({"stop": r.custom_id, "error": r.result.type})
            continue
        m = r.result.message
        spent += cost(m.usage, True)
        a = answer(m)
        raw.append({"stop": r.custom_id, **a})
        if "error" in a:
            rows.append({"stop": r.custom_id, "error": a["error"]})
            continue
        row_ = {"stop": r.custom_id, "station_ft": st[r.custom_id], "judgeable": a["judgeable"],
                "why_not": a["not_judgeable_reason"], "note": a["note"]}
        for k in ("block_cracking", "slippage_cracking", "raveling", "weathering", "bleeding"):
            row_[k] = a[k]["extent"]
            row_[f"{k}_conf"] = a[k]["confidence"]
        row_["potholes"] = len(a["potholes"])
        row_["patches"] = sum(p["kind"] in ("patch", "filled pothole") for p in a["patch_like"])
        row_["sealant_or_stain"] = sum(p["kind"] in ("sealant", "stain") for p in a["patch_like"])
        rows.append(row_)
    pd.DataFrame(rows).sort_values("stop").to_csv(OUT / "visual_pass2.csv", index=False)
    with open(OUT / "visual_pass2.jsonl", "w") as f:
        for x in sorted(raw, key=lambda x: x["stop"]):
            f.write(json.dumps(x) + "\n")
    print(f"done: {len(rows)} stops, ${spent:.2f}; wrote visual_pass2.csv and visual_pass2.jsonl")


if __name__ == "__main__":
    {"pilot": lambda: pilot(sys.argv[2:]), "submit": submit, "collect": lambda: collect(sys.argv[2])}[sys.argv[1]]()
