import os
import sys
from pathlib import Path

os.environ.setdefault("RESOLV_OFFLINE", "1")
os.environ.setdefault("RESOLV_BACKGROUND", "0")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
