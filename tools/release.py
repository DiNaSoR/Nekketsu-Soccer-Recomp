"""Shared desktop and web release. Keep network engine identifiers separate."""
from pathlib import Path
import tomllib

MANIFEST = Path(__file__).resolve().parents[1] / "launcher/app/Cargo.toml"
VERSION = tomllib.loads(MANIFEST.read_text("utf8"))["package"]["version"]
major, minor, patch = VERSION.split(".")
LABEL = f"v{major}.{minor.zfill(2)}" + (f".{patch}" if patch != "0" else "")

if __name__ == "__main__":
    print(LABEL)
