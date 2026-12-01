"""Privacy: blur faces and licence plates in every 360 photo before the portal serves it.

Detection runs on the full-resolution cube faces (2048 px) from the survey folder; the raw originals are never
touched, and the served folder is always a real folder of blurred copies (a symlink there is replaced, so nothing
is written through it into another tree). Every served face (photos/<road>/<station>/<k>.jpg, k = cube face, 768 px) is rewritten from the raw
original, blurred where anything was found:

  faces      OpenCV YuNet (score >= 0.8), box padded 60 %
  people     YOLOv8s COCO 'person' (conf >= 0.20): head and shoulders (top 40 % of the box, padded), or the whole
             box when the person is under 120 px tall
  vehicles   YOLOv8s COCO car / truck / bus / motorcycle (conf >= 0.20): the plate band (lower 55 % of the box,
             full width, padded); a plate model is not used, so the band is blurred generously instead
  not        face 4 (sky); the survey van itself (vehicle boxes touching the bottom of faces 0-3, and the centre of
             the down face 5); any detection lying on a known roadside asset's own photo box (signs, mailboxes, poles,
             markers read as people or vehicles), so the assets engineers inspect stay legible; the guard boxes are the
             asset inventory's own photo boxes plus the portal's road-object and sign detectors run on that face

Writes a log of every box to ~/aria-data/reviews/ (never into the portal) and a marker photos/<road>/.blurred.json
that the road adapter reads to set images.blurred on the photo stations.
"""
import json
import time
from concurrent.futures import ProcessPoolExecutor
from datetime import date
from pathlib import Path

import cv2
import numpy as np

MODELS = Path.home() / "aria-data/models"
SERVE_PX = 768
VEH = {2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}


def _pad(b, f, w=2048, h=2048):
    x0, y0, x1, y1 = b
    dx, dy = (x1 - x0) * f, (y1 - y0) * f
    return [max(0, int(x0 - dx)), max(0, int(y0 - dy)), min(w, int(x1 + dx)), min(h, int(y1 + dy))]


def _is_van(k, b):
    x0, y0, x1, y1 = b
    if k == 5:                                     # down face: the van's roof fills the middle
        return x0 < 1400 and x1 > 650 and y0 < 1400 and y1 > 650
    return y1 > 1850 and (x1 - x0) > 350           # the van's body at the bottom edge of a side face


def _on_asset(b, clear):
    x0, y0, x1, y1 = b
    for a0, b0, a1, b1 in clear:
        iw, ih = min(x1, a1) - max(x0, a0), min(y1, b1) - max(y0, b0)
        if iw > 0 and ih > 0 and iw * ih >= 0.3 * min((x1 - x0) * (y1 - y0), (a1 - a0) * (b1 - b0)):
            return True
    return False


def regions(k, faces, objects, clear=()):
    """Detections -> blur boxes (and log rows); `clear` = known asset boxes in this face, left legible."""
    out = []
    for (x, y, w, h, s) in faces:
        if not _on_asset([x, y, x + w, y + h], clear):
            out.append(dict(kind="face", score=round(float(s), 3), box=_pad([x, y, x + w, y + h], 0.6)))
    for (c, s, b) in objects:
        if _on_asset(b, clear):
            continue
        if c == 0:
            x0, y0, x1, y1 = b
            box = _pad(b, 0.12) if y1 - y0 < 120 else _pad([x0, y0, x1, y0 + 0.4 * (y1 - y0)], 0.25)
            out.append(dict(kind="person", score=round(float(s), 3), box=box))
        elif c in VEH and not _is_van(k, b):
            x0, y0, x1, y1 = b
            out.append(dict(kind=f"plate:{VEH[c]}", score=round(float(s), 3), box=_pad([x0, y0 + 0.45 * (y1 - y0), x1, y1], 0.12)))
    return out


def blur_box(img, box):
    x0, y0, x1, y1 = box
    roi = img[y0:y1, x0:x1]
    if roi.size == 0:
        return
    k = max(15, (max(x1 - x0, y1 - y0) // 4) | 1)
    small = cv2.resize(roi, (max(1, (x1 - x0) // 12), max(1, (y1 - y0) // 12)), interpolation=cv2.INTER_AREA)
    img[y0:y1, x0:x1] = cv2.GaussianBlur(cv2.resize(small, (x1 - x0, y1 - y0), interpolation=cv2.INTER_LINEAR), (k, k), 0)


def _write(job):
    src, dst, boxes = job
    img = cv2.imread(src)
    for b in boxes:
        blur_box(img, b)
    Path(dst).parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(dst, cv2.resize(img, (SERVE_PX, SERVE_PX), interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 86])
    return dst


def run(road_id, src, out, county, stations, workers=8, clear=None):
    from ultralytics import YOLO
    t0 = time.time()
    src = Path(src)
    serve = Path(out) / county / "photos" / road_id
    if serve.is_symlink():          # never write through a link into another tree (the old portal's photos are tracked)
        serve.unlink()
    serve.mkdir(parents=True, exist_ok=True)
    yolo = YOLO(str(MODELS / "yolov8s.pt"))
    lidar_models = Path.home() / "aria-data/lidar/models"
    guards = [(YOLO(str(lidar_models / n)), z) for n, z in (("road_objects.pt", 1536), ("signs_coarse.pt", 1024)) if (lidar_models / n).exists()]
    yunet = cv2.FaceDetectorYN.create(str(MODELS / "face_detection_yunet_2023mar.onnx"), "", (2048, 2048), 0.8, 0.3, 5000)
    log, jobs = [], []
    for st in stations:
        for k in range(6):
            f = src / st / f"Img_{k}_2048.jpg"
            if not f.exists():
                continue
            boxes = []
            if k != 4:
                img = cv2.imread(str(f))
                faces = []
                if k != 5:
                    _, fd = yunet.detect(img)
                    faces = [] if fd is None else [(*r[:4], r[-1]) for r in fd]
                r = yolo.predict(img, imgsz=1280, conf=0.2, classes=[0, *VEH], device="mps", verbose=False)[0]
                objs = [(int(c), float(s), b) for b, c, s in zip(r.boxes.xyxy.tolist(), r.boxes.cls.tolist(), r.boxes.conf.tolist())]
                guard = list((clear or {}).get((st.lower(), k), ()))
                if objs or faces:                          # only where something would be blurred
                    for g, z in guards:
                        gr = g.predict(img, imgsz=z, conf=0.25, device="mps", verbose=False)[0]
                        guard += gr.boxes.xyxy.tolist()
                for reg in regions(k, faces, objs, guard):
                    log.append(dict(station=st, face=k, **reg))
                    boxes.append(reg["box"])
            jobs.append((str(f), str(serve / st / f"{k}.jpg"), boxes))
    t1 = time.time()
    with ProcessPoolExecutor(workers) as ex:
        list(ex.map(_write, jobs, chunksize=16))
    t2 = time.time()
    day = date.today().isoformat()
    rev = Path.home() / "aria-data/reviews" / f"{road_id}_blur_{day}.json"
    summary = {"road": road_id, "date": day, "images": len(jobs), "regions": len(log),
               "by_kind": {k: sum(1 for r in log if r["kind"].split(":")[0] == k) for k in ("face", "person", "plate")},
               "stations_with_blur": len({r["station"] for r in log}), "detect_s": round(t1 - t0), "write_s": round(t2 - t1)}
    rev.write_text(json.dumps({"summary": summary, "regions": log}, indent=1))
    (serve / ".blurred.json").write_text(json.dumps({"date": day, "method": "faces (YuNet) and licence-plate bands of vehicles (YOLOv8s) blurred", "regions": len(log)}))
    return summary, rev
