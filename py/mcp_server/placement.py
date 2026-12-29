"""Keep faces and balloons apart (pure geometry, no pictures).

space_hint(): words for the picture prompt, so that the model leaves room where the balloons will be.
move_texts(): after drawing, move balloons off the boxes the caller marked (layout.avoid, e.g. faces).
"""

# Found by trial. "The right half is empty" makes the model cut the picture in two there, "open space" and "simple background"
# leave that side white, "scenery" brings crowds and sound effects, "sky" puts a sky into rooms. A distant view works.
HINTS = {
    "top": "The subject is low in the frame, below the middle, seen from a distance.",
    "bottom": "The subject is high in the frame, above the middle, seen from a distance.",
    "right": "Off-center framing: the subject is on the left side of the frame, seen from a distance.",
    "left": "Off-center framing: the subject is on the right side of the frame, seen from a distance.",
}


def _area(b):
    return max(0, b["w"]) * max(0, b["h"])


def _overlap(a, b):
    w = min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"])
    h = min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"])
    return max(0, w) * max(0, h)


def space_hint(panel, texts):
    """'' or a sentence that keeps heads out of the side of the panel where the balloons are."""
    total = sum(_area(t) for t in texts)
    if not total or total < 0.04 * _area(panel):
        return ""
    best = None
    for side in HINTS:
        # how deep a strip along this side has to be to hold all balloons
        if side == "top":
            depth = max(t["y"] + t["h"] for t in texts) - panel["y"]
        elif side == "bottom":
            depth = panel["y"] + panel["h"] - min(t["y"] for t in texts)
        elif side == "left":
            depth = max(t["x"] + t["w"] for t in texts) - panel["x"]
        else:
            depth = panel["x"] + panel["w"] - min(t["x"] for t in texts)
        depth /= panel["h"] if side in ("top", "bottom") else panel["w"]
        score = depth + (0.15 if side in ("top", "bottom") else 0)      # moving aside looks more natural than moving down
        if best is None or score < best[0]:
            best = (score, side, depth)
    _, side, depth = best
    if depth > 0.7:
        return ""
    return HINTS[side]


def _in_polygon(x, y, pts):
    inside, j = False, len(pts) - 1
    for i in range(len(pts)):
        (xi, yi), (xj, yj) = pts[i], pts[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def _center(b):
    return b["x"] + b["w"] / 2, b["y"] + b["h"] / 2


def _flips(old, new, other):
    """new is on the other side of `other` than old was, i.e. the reading order would change."""
    (ox, oy), (nx, ny), (x, y) = _center(old), _center(new), _center(other)
    if abs(ox - x) * (old["h"] + other["h"]) >= abs(oy - y) * (old["w"] + other["w"]):
        return (ox - x) * (nx - x) <= 0
    return (oy - y) * (ny - y) <= 0


def move_texts(texts, area, polygon, avoid):
    """texts, avoid: boxes {x, y, w, h}; area: box of the panel; polygon: its corners.
    -> {index: new box} for the texts that lie on an avoid box. A box may also shrink (to 70 % at most)."""
    boxes, moved = [{k: t[k] for k in "xywh"} for t in texts], {}
    margin = min(area["w"], area["h"]) * 0.02
    diag = (area["w"] ** 2 + area["h"] ** 2) ** 0.5 or 1
    for i, old in enumerate(list(boxes)):
        if not any(_overlap(old, f) > 0.03 * min(_area(old), _area(f)) for f in avoid):
            continue
        others = [b for k, b in enumerate(boxes) if k != i]
        best = None
        for s in (1, 0.9, 0.8, 0.7):
            w, h = old["w"] * s, old["h"] * s
            fx, fy = area["w"] - w - 2 * margin, area["h"] - h - 2 * margin
            if fx < 0 or fy < 0:
                continue
            for gx in range(17):
                for gy in range(17):
                    b = {"x": area["x"] + margin + fx * gx / 16, "y": area["y"] + margin + fy * gy / 16, "w": w, "h": h}
                    cx, cy = _center(b)
                    if not all(_in_polygon(px, py, polygon) for px, py in
                               ((cx, b["y"]), (cx, b["y"] + h), (b["x"], cy), (b["x"] + w, cy))):
                        continue
                    ox, oy = _center(old)
                    cost = (6 * sum(_overlap(b, f) / min(_area(b), _area(f)) for f in avoid if _area(f))
                            + 6 * sum(_overlap(b, o) for o in others) / _area(b)
                            + ((cx - ox) ** 2 + (cy - oy) ** 2) ** 0.5 / diag + (1 - s) * 1.5
                            + 0.8 * sum(_flips(old, b, o) for o in others))
                    if best is None or cost < best[0]:
                        best = (cost, b)
        stay = 6 * sum(_overlap(old, f) / min(_area(old), _area(f)) for f in avoid if _area(f))
        if best and best[0] < stay:
            boxes[i] = moved[i] = best[1]
    return moved
