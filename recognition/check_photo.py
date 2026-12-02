"""Exercise the WinML helper against a local copy of TensorFlow's MobileNet cup photo."""

import hashlib
from pathlib import Path
import sys

from local import identify, is_available


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python recognition/check_photo.py path-to-coffee.jpg")
    photo = Path(sys.argv[1]).read_bytes()
    if hashlib.sha256(photo).hexdigest() != "84b3e46185474c6067fac8c8db30d7c2a15367d231b5c72d8cf525e321248d9b":
        raise SystemExit("Choose the unmodified TensorFlow demo photo linked in the recognition README.")
    if not is_available():
        raise SystemExit("On-device identification is unavailable on this PC.")
    result = identify(photo)
    if result["source"] != "local" or result["item"]["category"] != "Cup":
        raise SystemExit(f"Unexpected prediction: {result}")
    if any(result["item"][key] for key in ("brand", "model", "color", "condition")):
        raise SystemExit("Local classification populated an unsupported field.")
    print("PASS: the local model classified the photo as Cup and left seller details blank.")


if __name__ == "__main__":
    main()

