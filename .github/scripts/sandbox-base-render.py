import json
import os
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageOps

assert os.getuid() == 1000
assert os.environ["PENELOPE_VERSION"] == "current"
os.chdir("/tmp")
Path("widget.json").write_text(json.dumps({
    "title": "伝言板",
    "components": [{"id": "root", "component": "Text", "text": "お茶が入りました。"}],
    "data": {},
}))
subprocess.run(["house", "widget", "preview", "widget.json", "preview.png"], check=True)
with Image.open("preview.png") as preview:
    assert preview.format == "PNG" and preview.width == 360
    assert preview.convert("L").getextrema()[0] < 128

with Image.open("/portrait.webp") as portrait:
    ImageOps.expand(portrait.convert("RGB"), border=128, fill="white").save("input", "PNG")
subprocess.run([
    sys.executable, "-IB", "/opt/penelope/drawer/cutout.py",
    "/opt/penelope/models/isnet-anime.onnx", "crops", ".",
], check=True)
with Image.open("image.webp") as cutout:
    low, high = cutout.getchannel("A").getextrema()
    assert low < 128 <= high
for path in ["bust.png", "knee.png"]:
    with Image.open(path) as crop:
        crop.load()
print("UID 1000: rendered widget and cut out portrait")
