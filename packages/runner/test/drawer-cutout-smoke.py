"""Run with the drawer's Python environment and the pinned isnet-anime.onnx path."""

import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "image/drawer"))
from cutout import rejected


def test_cutout(model):
    with TemporaryDirectory() as scratch:
        directory = Path(scratch)
        image = Image.new("RGB", (192, 256), "#808080")
        icon = Path(__file__).resolve().parents[3] / "assets/avatars/penelope/icons/neutral.webp"
        with Image.open(icon) as source:
            image.paste(source.resize((144, 144)), (24, 56))
        image.save(directory / "input", format="PNG")
        script = Path(__file__).resolve().parents[1] / "image/drawer/cutout.py"
        run = subprocess.run([sys.executable, "-IB", str(script), model, "sample", scratch], check=True, capture_output=True)
        assert json.loads(run.stdout) == {}, run.stdout
        with Image.open(directory / "image.webp") as sample:
            assert sample.format == "WEBP" and sample.mode == "RGBA"
            low, high = sample.getchannel("A").getextrema()
            assert low < 128 < high


def test_head_edge():
    mask = Image.new("L", (192, 256), 0)
    ImageDraw.Draw(mask).rectangle((25, 0, 165, 130), fill=255)
    assert rejected(mask) == "head-edge"


if __name__ == "__main__":
    test_cutout(sys.argv[1])
    test_head_edge()
    print("isnet-anime produced transparent WebP; head-edge validation rejected a clipped mask")
