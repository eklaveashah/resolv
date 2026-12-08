import os
import sys
from pathlib import Path

os.environ.setdefault("RESOLV_OFFLINE", "1")
os.environ.setdefault("RESOLV_BACKGROUND", "0")
os.environ.setdefault("RESOLV_ALLOWED_HOSTS", "localhost,127.0.0.1,[::1],testserver")  # TestClient uses Host: testserver
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
