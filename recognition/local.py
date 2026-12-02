"""Local product-category suggestions from the bundled SqueezeNet image classifier."""

import hashlib
import math
import os
from pathlib import Path
import subprocess
import tempfile
import threading


ROOT = Path(__file__).resolve().parent
MODEL = ROOT / "squeezenet.onnx"
MODEL_SHA256 = "d95e2191e056f1912a9b8f6000da3b9c7818441b9eb48137033c2adbf6398bc8"
MAX_BYTES = 8 * 1024 * 1024
MIN_SCORE = 0.65
MIN_MARGIN = 0.15

# Selected ImageNet class indices with seller-friendly labels. The highest-scoring
# class must be supported, even if a lower-ranked class is on this list.
CATEGORIES = {
    401: "Accordion", 402: "Acoustic guitar", 409: "Analog clock", 414: "Backpack",
    420: "Banjo", 422: "Barbell", 429: "Baseball", 430: "Basketball",
    447: "Binoculars", 453: "Bookcase", 473: "Can opener", 485: "CD player",
    486: "Cello", 487: "Cell phone", 491: "Chainsaw", 503: "Cocktail shaker",
    504: "Coffee mug", 505: "Coffee pot", 508: "Computer keyboard", 521: "Slow cooker",
    526: "Desk", 527: "Desktop computer", 530: "Digital clock", 531: "Digital watch",
    534: "Dishwasher", 543: "Dumbbell", 544: "Dutch oven", 545: "Electric fan",
    546: "Electric guitar", 550: "Espresso machine", 558: "Flute", 559: "Folding chair",
    567: "Frying pan", 587: "Hammer", 589: "Hair dryer", 606: "Clothes iron",
    611: "Jigsaw puzzle", 613: "Joystick", 620: "Laptop", 621: "Lawn mower",
    632: "Loudspeaker", 647: "Measuring cup", 650: "Microphone", 651: "Microwave",
    659: "Mixing bowl", 662: "Modem", 664: "Monitor", 671: "Mountain bike",
    673: "Computer mouse", 681: "Laptop", 732: "Instant camera", 740: "Power drill",
    742: "Printer", 745: "Projector", 748: "Purse", 752: "Racket", 754: "Radio",
    759: "SLR camera", 760: "Refrigerator", 761: "Remote control", 770: "Running shoe",
    784: "Screwdriver", 786: "Sewing machine", 797: "Sleeping bag", 805: "Soccer ball",
    809: "Soup bowl", 811: "Space heater", 846: "Table lamp", 849: "Teapot",
    850: "Teddy bear", 851: "Television", 852: "Tennis ball", 859: "Toaster",
    872: "Tripod", 879: "Umbrella", 882: "Vacuum cleaner", 883: "Vase",
    889: "Violin", 890: "Volleyball", 891: "Waffle iron", 892: "Wall clock",
    893: "Wallet", 898: "Water bottle", 899: "Water jug", 909: "Wok", 968: "Cup",
}

_build_lock = threading.Lock()
_slots = threading.BoundedSemaphore(2)
_checked = False
_build_dir = None
_helper = None


def _run(command, data=b"", timeout=15):
    return subprocess.run(command, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          timeout=timeout, creationflags=subprocess.CREATE_NO_WINDOW, check=False)


def _build_helper():
    global _build_dir
    windows = Path(os.environ.get("SystemRoot", r"C:\Windows"))
    framework = windows / "Microsoft.NET" / "Framework64" / "v4.0.30319"
    metadata = windows / "System32" / "WinMetadata"
    compiler = framework / "csc.exe"
    if not compiler.is_file() or not MODEL.is_file():
        return None
    if hashlib.sha256(MODEL.read_bytes()).hexdigest() != MODEL_SHA256:
        return None
    # Only this process can reuse this private build. No uploaded content is written to disk.
    _build_dir = tempfile.TemporaryDirectory(prefix="resellio-winml-")
    helper = Path(_build_dir.name) / "Classifier.exe"
    references = [framework / "System.Runtime.dll", framework / "System.Runtime.WindowsRuntime.dll"]
    references.extend(metadata / f"Windows.{name}.winmd"
                      for name in ("AI", "Foundation", "Graphics", "Media", "Storage"))
    command = [str(compiler), "/nologo", "/platform:x64", f"/out:{helper}",
               *(f"/r:{reference}" for reference in references), str(ROOT / "WindowsClassifier.cs")]
    if _run(command, timeout=25).returncode != 0:
        return None
    if _run([str(helper), str(MODEL), "probe"]).returncode != 0:
        return None
    return helper


def is_available():
    """Compile and probe once per process. No SDK, downloads, API keys or Python packages."""
    global _checked, _helper
    if os.name != "nt":
        return False
    with _build_lock:
        if not _checked:
            try:
                _helper = _build_helper()
            except (OSError, subprocess.SubprocessError):
                _helper = None
            _checked = True
    return _helper is not None


def identify(image_bytes):
    """Return a reviewable result, or raise ValueError for an unreadable photo / RuntimeError for an unavailable engine."""
    if not isinstance(image_bytes, bytes) or not 0 < len(image_bytes) <= MAX_BYTES:
        raise ValueError("Choose a JPEG, PNG or WebP photo up to 8 MiB.")
    if not is_available():
        raise RuntimeError("On-device identification is unavailable.")
    if not _slots.acquire(timeout=2):
        raise RuntimeError("On-device identification is busy. Try again.")
    try:
        result = _run([str(_helper), str(MODEL), "identify"], image_bytes)
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError("On-device identification could not finish.") from None
    finally:
        _slots.release()
    if result.returncode == 2:
        raise ValueError("Choose a readable JPEG, PNG or WebP photo up to 48 megapixels.")
    if result.returncode:
        raise RuntimeError("On-device identification could not finish.")
    try:
        (first, first_score), (second, second_score) = (line.split() for line in result.stdout.splitlines())
        winner, runner = int(first), int(second)
        score, next_score = float(first_score), float(second_score)
        if (not math.isfinite(score) or not math.isfinite(next_score)
                or not 0 <= next_score <= score <= 1 or winner == runner
                or not 0 <= winner < 1000 or not 0 <= runner < 1000):
            raise ValueError
    except (TypeError, ValueError):
        raise RuntimeError("On-device identification returned an unreadable result.") from None
    category = CATEGORIES.get(winner, "") if score >= MIN_SCORE and score - next_score >= MIN_MARGIN else ""
    if category:
        flags = ["Verify the suggested category and check the product label for its brand and model."]
    else:
        flags = ["No clear supported category. Retake a photo with one item centered against a plain background."]
    return {"source": "local", "item": {"category": category, "brand": "", "model": "",
                                        "color": "", "condition": ""}, "reviewFlags": flags}

