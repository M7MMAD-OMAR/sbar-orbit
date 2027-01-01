"""Correlate a normal startup activation token with its actual Wayland surface."""
from contextlib import contextmanager
import json
import re

from .session import SessionError


class OpeningIdentity:
    supported = True

    def __init__(self, transport, token):
        if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{32}", token):
            raise SessionError("Invalid opening token identity")
        self.transport, self.token = transport, token
        self.placed = set()

    def request(self, operation):
        return self.transport._exchange(f"ghost-opening {operation} {self.token}").strip()

    def prepare(self, workspace, fitted):
        response = self.transport._exchange(f"ghost-opening prepare {self.token} {workspace} {fitted['width']} {fitted['height']}").strip()
        if response != "ok pre-map-fresh-v1":
            raise SessionError("Native pre-map opening protection is unavailable; no application was launched. Update the prepared plugin or hand off an existing window")

    def bind(self, root, scope):
        response = self.transport._exchange(f"ghost-opening bind {self.token} {root[0]} {root[1]} {scope}").strip()
        if response != "ok":
            raise SessionError("Native pre-map launch identity was not acknowledged; the application executable was not released")

    def windows(self):
        self.placed = set()
        value = json.loads(self.request("info"))
        if (not isinstance(value, dict) or value.get("schema") != 1 or value.get("token") != self.token
                or type(value.get("ambiguous")) is not bool or not isinstance(value.get("windows"), list)
                or len(value["windows"]) > 64):
            raise SessionError("Invalid opening activation identity response")
        if value["ambiguous"]:
            raise SessionError("Opening token activated different surfaces; inspect candidates without relaunching")
        result = set()
        for window in value["windows"]:
            if (not isinstance(window, dict)
                    or not re.fullmatch(r"0x[0-9a-f]{1,16}", str(window.get("address")))
                    or not re.fullmatch(r"[0-9a-f]{1,16}", str(window.get("stableId")))):
                raise SessionError("Invalid activation-bound window identity")
            result.add((window["address"], window["stableId"]))
        placed = value.get("placed", [])
        if not isinstance(placed, list) or len(placed) > 64:
            raise SessionError("Invalid pre-map placement receipt")
        receipts = set()
        for window in placed:
            if (not isinstance(window, dict)
                    or not re.fullmatch(r"0x[0-9a-f]{1,16}", str(window.get("address")))
                    or not re.fullmatch(r"[0-9a-f]{1,16}", str(window.get("stableId")))
                    or type(window.get("pid")) is not int or window["pid"] <= 0):
                raise SessionError("Invalid pre-map placement receipt")
            receipts.add((window["address"], window["stableId"], window["pid"]))
        self.placed = receipts
        return result

    def close(self):
        if self.request("forget") != "ok":
            raise SessionError("Opening token cleanup was not acknowledged")


@contextmanager
def opening_identity(transport, token):
    identity = OpeningIdentity(transport, token)
    reply = identity.request("register")
    if reply == "unknown request":
        raise SessionError("Native pre-map opening protection is unavailable; no application was launched. Hand off an existing window instead")
    if reply != "ok":
        raise SessionError("Native opening token registration was not acknowledged")
    try:
        yield identity
    except BaseException as primary:
        try:
            identity.close()
        except BaseException as cleanup:
            raise BaseExceptionGroup("Opening and token cleanup failed", [primary, cleanup])
        raise
    else:
        identity.close()
