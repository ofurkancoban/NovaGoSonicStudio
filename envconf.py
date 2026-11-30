"""Settings from ./.env (or the process environment), so service details stay out of the code."""
import os
from pathlib import Path

_ROOT = Path(__file__).resolve().parent
_cache = None


def _load() -> dict:
    global _cache
    if _cache is None:
        _cache = {}
        f = _ROOT / ".env"
        if f.exists():
            for line in f.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                name, _, value = line.partition("=")
                _cache[name.strip()] = value.strip().strip('"').strip("'")
    return _cache


def get(name: str, default: str = "") -> str:
    """Environment variable first, then .env, then the default."""
    return (os.environ.get(name) or _load().get(name) or default).strip()


def need(name: str) -> str:
    value = get(name)
    if not value:
        raise RuntimeError(f"{name} is missing. Add {name}=... to EnyaHack/.env (see .env.example) and restart.")
    return value
