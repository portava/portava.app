"""Validate a v2 city model and emit a deployment SQL transaction for owner review."""
import argparse
from datetime import datetime
import hashlib
import json
import math

FIELDS = ("query_match moment_match evidence alignment scored_source known_alignment verified_place_match "
          "verified_other_place meeting_window decision_window post_decision_window party_size published_venue "
          "same_public_peer other_public_peer same_query same_moment same_evidence other_query other_moment "
          "other_evidence relative_query relative_moment fallback_priority").split()

def sql_text(value):
    return "'" + value.replace("'", "''") + "'"

def prepare(doc, expected, city, start, end, tick):
    model=dict(doc)
    stored=model.pop("sha256")
    payload=json.dumps(model,sort_keys=True,ensure_ascii=True,separators=(",",":"),allow_nan=False)
    digest=hashlib.sha256(payload.encode()).hexdigest()
    if digest!=stored or digest!=expected or model["schema"]!="public-citywide-randomized-1" or model["fields"]!=FIELDS or model["status"]!="fit":
        raise ValueError("Model identity or schema mismatch")
    counts=model["counts"]
    if counts["eligible_exposures"]<64 or min(counts["confirmed_yes"],counts["confirmed_no_after_completion"])<10:
        raise ValueError("Insufficient randomized training support")
    if not all(type(n) is int and n>=0 for n in model["support"].values()):
        raise ValueError("Invalid group support")
    for name,width in (("completion",15),("response",21),("yes_given_response",21)):
        h=model["heads"][name]
        for field,size in (("mean",width),("scale",width),("theta",width+1)):
            if len(h[field])!=size or not all(type(v) in (float,int) and math.isfinite(v) for v in h[field]):
                raise ValueError("Invalid fitted head")
        if min(h["scale"])<=0: raise ValueError("Invalid feature scale")
    dates=[datetime.fromisoformat(v) for v in (start,end)]
    if not city.strip() or any(v.tzinfo is None for v in dates) or dates[0]>=dates[1] or not 1<=tick<=86400:
        raise ValueError("Invalid serving scope")
    values=",".join(map(sql_text,[city.strip().lower(),payload,digest,start,end]))+","+str(tick)
    return ("BEGIN;\nSET LOCAL standard_conforming_strings=on;\nINSERT INTO public.roam_city_models"
            "(city,payload,checksum,starts_at,expires_at,tick_seconds) VALUES("+values+") "
            "ON CONFLICT(city) DO UPDATE SET payload=excluded.payload,checksum=excluded.checksum,starts_at=excluded.starts_at,"
            "expires_at=excluded.expires_at,tick_seconds=excluded.tick_seconds;\nCOMMIT;")

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file",type=argparse.FileType())
    for key in ("checksum","city","start","end"):parser.add_argument("--"+key,required=True)
    parser.add_argument("--tick-seconds",required=True,type=int)
    args=parser.parse_args()
    print(prepare(json.load(args.file),args.checksum,args.city,args.start,args.end,args.tick_seconds))
