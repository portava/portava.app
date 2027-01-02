"""Durable recommendation identities and capability rollout, without owner effects.

The enclosing app must supply current authenticated context/catalog. This local
facade cannot establish session authenticity or authenticate upstream sources.
"""
from copy import deepcopy
import json
from pathlib import Path
import sqlite3

from .common import PDEError, canonical, digest
from .ranking import POLICY_VERSION, rank, score_candidates, validate_context


def intent_fingerprint(context):
    # Clock and live readers are refreshed on every retry; intent is immutable.
    material = {k: v for k, v in context.items() if k not in ("now_s", "routes", "seen_ids", "hidden_ids", "blocked_creators")}
    if not context["personalization_consent"]:
        material["history_interests"] = {}
    material["requirements"] = sorted(material["requirements"])
    return digest(material)


def source_material(candidate):
    # Counters and observation timestamps can refresh without changing source terms.
    value = {k: deepcopy(v) for k, v in candidate.items() if k not in ("evidence", "source")}
    for name in ("categories", "allowed_viewers", "verified_requirements"):
        value[name] = sorted(value[name])
    value["source_revision"] = candidate["source"]["revision"]
    return value


def selected_material(scored, context):
    candidate = scored["item"]
    route = context["routes"][candidate["place_id"]]
    return {"source": source_material(candidate), "proposed_start_s": scored["timing"]["start_s"],
            "proposed_end_s": scored["timing"]["end_s"],
            "route": {key: route[key] for key in ("origin_id", "out_s", "return_s", "cost_minor")}}


class DiscoveryService:
    def __init__(self, path, evidence_store, *, ranker=rank):
        self.path = Path(path)
        self.evidence_store = evidence_store
        self.ranker = ranker
        self.last_diagnostic = None

    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA busy_timeout=30000")
        con.executescript('''
          CREATE TABLE IF NOT EXISTS recommendation_requests(
            actor TEXT NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
            result_json TEXT NOT NULL, material_json TEXT NOT NULL,
            evidence_json TEXT NOT NULL, logged INTEGER NOT NULL CHECK(logged IN(0,1)),
            PRIMARY KEY(actor,request_key));
          CREATE TRIGGER IF NOT EXISTS request_immutable BEFORE UPDATE ON recommendation_requests
            WHEN NEW.actor IS NOT OLD.actor OR NEW.request_key IS NOT OLD.request_key
              OR NEW.fingerprint IS NOT OLD.fingerprint OR NEW.result_json IS NOT OLD.result_json
              OR NEW.material_json IS NOT OLD.material_json OR NEW.evidence_json IS NOT OLD.evidence_json
            BEGIN SELECT RAISE(ABORT,'IMMUTABLE_RECOMMENDATION'); END;
        ''')
        return con

    def recommend(self, candidates, context, *, mode="ON", legacy_bytes=b"[]", enrolled=False):
        if mode not in ("OFF", "SHADOW", "COMPARE", "PARTIAL", "ON"):
            raise PDEError("INVALID_MODE")
        if type(legacy_bytes) is not bytes or type(enrolled) is not bool:
            raise PDEError("INVALID_ROLLOUT_INPUT")
        if mode == "OFF" or (mode == "PARTIAL" and not enrolled):
            return legacy_bytes
        if mode in ("SHADOW", "COMPARE"):
            try:
                result = self.ranker(candidates, context)
                self.last_diagnostic = {"mode": mode, "policy_version": result["policy_version"],
                                        "candidate_result_digest": digest(result),
                                        "legacy_bytes_sha256": __import__("hashlib").sha256(legacy_bytes).hexdigest(),
                                        "served": False}
            except Exception as exc:
                self.last_diagnostic = {"mode": mode, "error": getattr(exc, "code", "INVALID_INPUT"), "served": False}
            return legacy_bytes
        validate_context(context)
        fingerprint = intent_fingerprint(context)
        con = self._connect()
        try:
            con.execute("BEGIN IMMEDIATE")
            row = con.execute("SELECT * FROM recommendation_requests WHERE actor=? AND request_key=?",
                              (context["viewer_id"], context["request_id"])).fetchone()
            if row is not None:
                if row["fingerprint"] != fingerprint:
                    raise PDEError("IDEMPOTENCY_CONFLICT")
                current, _ = score_candidates(candidates, context)
                current_by_id = {v["item"]["candidate_id"]: selected_material(v, context) for v in current}
                previous = json.loads(row["material_json"])
                for candidate_id, old in previous.items():
                    if current_by_id.get(candidate_id) != old:
                        raise PDEError("STALE_RESPONSE")
                record = json.loads(row["evidence_json"])
                if context["now_s"] >= record["expires_s"]:
                    raise PDEError("STALE_RESPONSE")
                result_json = row["result_json"]
                logged = row["logged"]
            else:
                result = self.ranker(candidates, context)
                current, _ = score_candidates(candidates, context)
                by_id = {v["item"]["candidate_id"]: v for v in current}
                response_id = "pde-response:" + digest([POLICY_VERSION, context["viewer_id"], context["request_id"]])
                result = deepcopy(result)
                result["response_id"] = response_id
                material = {}
                evidence_items = []
                expires = min(context["now_s"]+300, context["window_end_s"])
                for position, item in enumerate(result["items"], 1):
                    candidate_id = item["candidate_id"]
                    if candidate_id not in by_id:
                        raise PDEError("RANKER_CONTRACT")
                    item["recommendation_id"] = "pde-item:" + digest([response_id, candidate_id, position])
                    item["position"] = position
                    value = by_id[candidate_id]
                    material[candidate_id] = selected_material(value, context)
                    expires = min(expires, value["item"]["source"]["valid_until_s"],
                                  context["routes"][item["place_id"]]["valid_until_s"])
                    evidence_items.append({"recommendation_id": item["recommendation_id"],
                                           "candidate_id": candidate_id, "position": position})
                if expires <= context["now_s"]:
                    raise PDEError("RECOMMENDATION_EXPIRED")
                record = {"response_id": response_id, "actor_id": context["viewer_id"],
                          "session_id": context["session_id"], "surface": context["surface"],
                          "policy_version": POLICY_VERSION, "items": evidence_items,
                          "occurred_s": context["now_s"], "expires_s": expires}
                result["expires_s"] = expires
                result["selection_authority"] = "proposal_only"
                result_json = canonical(result)
                con.execute("INSERT INTO recommendation_requests VALUES(?,?,?,?,?,?,0)",
                            (context["viewer_id"], context["request_id"], fingerprint,
                             result_json, canonical(material), canonical(record)))
                logged = 0
            con.execute("COMMIT")
            # Persisted pending intent survives a crash on either side of this call.
            # EvidenceStore atomically commits response+items and rejects altered replays.
            self.evidence_store.record_response(**record)
            if not logged:
                con.execute("UPDATE recommendation_requests SET logged=1 WHERE actor=? AND request_key=?",
                            (context["viewer_id"], context["request_id"]))
            return result_json.encode("utf-8")
        except BaseException:
            if con.in_transaction:
                con.execute("ROLLBACK")
            raise
        finally:
            con.close()
