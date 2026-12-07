import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from onnxruntime import InferenceSession, SessionOptions


def session(model):
    options = SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    return InferenceSession(model, sess_options=options, providers=["CPUExecutionProvider"])


def predict(model, rgb):
    reduced = rgb.resize((1024, 1024), Image.Resampling.LANCZOS)
    pixels = np.asarray(reduced, dtype=np.float32)
    pixels /= max(float(pixels.max()), 1e-6)
    pixels -= np.array([0.485, 0.456, 0.406], dtype=np.float32)
    input_name = model.get_inputs()[0].name
    out = model.run([model.get_outputs()[0].name], {input_name: pixels.transpose(2, 0, 1)[None]})[0][0, 0]
    low, high = float(out.min()), float(out.max())
    if not np.isfinite([low, high]).all() or high <= low:
        return Image.new("L", rgb.size)
    mask = Image.fromarray(((out - low) * (255 / (high - low))).astype(np.uint8))
    return mask.resize(rgb.size, Image.Resampling.LANCZOS)


def large_components(mask):
    small = mask.copy()
    small.thumbnail((256, 256), Image.Resampling.NEAREST)
    width, height = small.size
    points = {(int(x), int(y)) for y, x in np.argwhere(np.asarray(small) >= 128)}
    minimum = max(1, round(width * height * 0.01))
    large = 0
    while points:
        pending = [points.pop()]
        count = 0
        while pending:
            x, y = pending.pop()
            count += 1
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    neighbor = (x + dx, y + dy)
                    if neighbor in points:
                        points.remove(neighbor)
                        pending.append(neighbor)
        if count >= minimum:
            large += 1
            if large == 2:
                break
    return large


def rejected(mask):
    foreground = np.asarray(mask) >= 128
    if not foreground.any():
        return "missing-foreground"
    if mask.getextrema()[0] >= 128:
        return "missing-background"
    if foreground[0].sum() > 100:
        return "head-edge"
    if max(foreground[:, 0].sum(), foreground[:, -1].sum()) > 50:
        return "side-edge"
    if large_components(mask) > 1:
        return "multiple-figures"
    return None


def webp(rgb, mask, destination, sample):
    rgba = rgb.copy()
    rgba.putalpha(mask)
    if sample:
        rgba.thumbnail((768, 768), Image.Resampling.LANCZOS)
    rgba.save(destination, format="WEBP", quality=90, alpha_quality=100, method=4)
    limit = 512 * 1024 if sample else 8 * 1024 * 1024
    return destination.stat().st_size <= limit


def crop(rgb, foreground, fraction, aspect, destination):
    _, y, _, bottom = foreground.getbbox()
    person = bottom - y
    margin = max(1, round(person * 0.05))
    top = max(0, y - margin)
    bottom = y + max(1, round(person * fraction))
    left, _, right, _ = foreground.crop((0, top, rgb.width, bottom)).getbbox()
    width = min(rgb.width, max(round((bottom - top) * aspect), right - left + margin * 2))
    left = max(0, min((left + right - width) // 2, rgb.width - width))
    result = rgb.crop((left, top, left + width, bottom))
    height = max(result.height, (width * 1152 + 2047) // 2048)
    if height > result.height:
        padded = Image.new("RGB", (width, height), (128, 128, 128))
        padded.paste(result, (0, height - result.height))
        result = padded
    result.save(destination, format="PNG")
    return result.size


def cut(model, mode, directory):
    with Image.open(directory / "input") as source:
        if max(source.size) > 2048:
            return {"rejected": "frame-size"}
        rgb = source.convert("RGB")
    mask = predict(model, rgb)
    reason = rejected(mask)
    if reason:
        return {"rejected": reason}
    if mode == "check":
        return {}
    if not webp(rgb, mask, directory / "image.webp", mode == "sample"):
        return {"rejected": "frame-size"}
    if mode != "crops":
        return {}
    foreground = mask.point(lambda alpha: 255 if alpha >= 128 else 0)
    return {
        "knee": crop(rgb, foreground, 0.64, 896 / 1152, directory / "knee.png"),
        "bust": crop(rgb, foreground, 0.36, 4 / 5, directory / "bust.png"),
    }


if __name__ == "__main__":
    model = session(sys.argv[1])
    mode = sys.argv[2]
    if mode != "probe":
        print(json.dumps(cut(model, mode, Path(sys.argv[3]))))
