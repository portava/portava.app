"""Strict JSON and cross-language integer primitives for the offline contract."""
import hashlib
import json


class PDEError(ValueError):
    def __init__(self, code, detail=""):
        self.code = code
        self.detail = detail
        super().__init__(code + (": " + detail if detail else ""))


def canonical(value):
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError, OverflowError) as exc:
        raise PDEError("INVALID_JSON") from exc


def digest(value):
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def integer(value, name="integer", minimum=0, maximum=2**53-1):
    if type(value) is not int or not minimum <= value <= maximum:
        raise PDEError("INVALID_INTEGER", name)
    return value


def identifier(value, name="identifier"):
    if not isinstance(value, str) or not value or len(value)>128 or any(ord(c)<32 or 127<=ord(c)<=159 or 0xD800<=ord(c)<=0xDFFF for c in value):
        raise PDEError("INVALID_IDENTIFIER", name)
    return value
