"""Collect redacted evidence from a single approved pilot run. Performs no network writes."""
import argparse
from datetime import datetime
from hashlib import sha256
from pathlib import Path
import json
from uuid import uuid4

GAP = ("gap_consent", "fresh_source", "provider_acceptance", "booking_receipt", "payment", "trip_projection",
       "verified_service", "recovery_consent", "recovery_receipt")
INTRO = ("introduction_request", "nomination", "sharing_consent", "recipient_acceptance", "thread")
TIERS = ("local", "provider-test", "deployed")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def stamp(value):
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(t.tzinfo is not None, "Timestamp needs an explicit offset")
    return t


def verify(run, stage):
    rows = {}
    expected = GAP if stage == "gap" else GAP + INTRO
    manifest = json.loads((run / "run.json").read_text())
    for name in expected:
        file = run / (name + ".json")
        require(file.is_file(), "Missing " + name)
        row = json.loads(file.read_text())
        require(row["runId"] == manifest["runId"] and row["tier"] == manifest["tier"], name + " has a different run or tier")
        require(isinstance(row["ownerReceipt"], str) and row["ownerReceipt"].strip(), name + " needs an owner receipt reference")
        stamp(row["at"])
        raw = file.with_suffix(".receipt")
        require(raw.is_file() and sha256(raw.read_bytes()).hexdigest() == row["sha256"], name + " receipt changed")
        rows[name] = row
    def facts(key):
        return rows[key]["facts"]
    def ordered(*names):
        times = [stamp(rows[n]["at"]) for n in names]
        require(times == sorted(times), "Out-of-order evidence: " + ", ".join(names))
    def same(field, *names):
        values = [facts(n)[field] for n in names]
        require(all(isinstance(v,str) and v.strip() and v == values[0] for v in values), "Inconsistent " + field)
    ordered("gap_consent","provider_acceptance","booking_receipt","verified_service")
    ordered("booking_receipt","trip_projection")
    ordered("fresh_source","booking_receipt")
    same("termsDigest","gap_consent","provider_acceptance","booking_receipt","fresh_source")
    same("bookingId","booking_receipt","payment","trip_projection","verified_service")
    same("traveler","gap_consent","booking_receipt","verified_service","recovery_consent")
    same("buddy","provider_acceptance","booking_receipt","verified_service")
    same("tripId","gap_consent","trip_projection")
    g,b,src,p,tr = map(facts,("gap_consent","booking_receipt","fresh_source","payment","trip_projection"))
    require(stamp(rows["provider_acceptance"]["at"]) <= stamp(g["priceApprovedAt"]) <= stamp(rows["booking_receipt"]["at"]), "Final price consent out of order")
    require(g["approved"] is True and g["sharedFieldsReviewed"] is True, "Missing gap consent")
    require(facts("provider_acceptance")["accepted"] is True and b["confirmed"] is True, "Missing offer acceptance or booking confirmation")
    require(stamp(src["issuedAt"]) <= stamp(rows["booking_receipt"]["at"]) < stamp(src["expiresAt"]), "Stale booking source")
    require(src["version"] == b["sourceVersion"] and src["nextCommitmentVersion"] == b["nextCommitmentVersion"], "Source version changed")
    require(stamp(g["returnBy"]) <= stamp(src["requiredArrival"]) and stamp(b["end"]) <= stamp(g["returnBy"])
            and stamp(b["start"]) < stamp(b["end"]) and stamp(b["start"]) >= stamp(g["start"]), "Outing outside approved gap")
    require(g["amountMinor"] == b["amountMinor"] and type(b["amountMinor"]) is int and b["amountMinor"] > 0
            and g["currency"] == b["currency"] == p["currency"], "Booking price or currency changed")
    require(p["outcome"] == "captured" and p["capturedMinor"] == p["reviewedPaymentMinor"]
            and p["serviceMinor"] == b["amountMinor"] and p["capturedMinor"] >= p["serviceMinor"]
            and p["processorReceipt"] and p["ledgerTransaction"], "Payment needs verified collection and ledger reconciliation")
    authority = p.get("payerGrant")
    require(isinstance(authority, dict) and authority.get("payer") == p.get("payer")
            and isinstance(p.get("payer"), str) and p["payer"].strip()
            and authority.get("bookingId") == b["bookingId"] and authority.get("termsDigest") == b["termsDigest"]
            and authority.get("currency") == p["currency"] and type(authority.get("amountMinor")) is int
            and authority["amountMinor"] == p["reviewedPaymentMinor"] and authority.get("ownerReceipt")
            and authority.get("acceptedBy") == p["payer"], "Missing independent payer approval for the collected terms")
    require(stamp(authority["acceptedAt"]) <= stamp(p["authorizationUsedAt"]) < stamp(authority["expiresAt"])
            and stamp(p["authorizationUsedAt"]) <= stamp(rows["payment"]["at"]),
            "Payer authority unavailable when used")
    route = src.get("returnRoute")
    require(isinstance(route, dict) and route.get("ownerReceipt")
            and type(route.get("travelSeconds")) is int and route["travelSeconds"] >= 0
            and type(route.get("allowanceSeconds")) is int and route["allowanceSeconds"] >= 0
            and stamp(route["issuedAt"]) <= stamp(rows["booking_receipt"]["at"]) < stamp(route["expiresAt"])
            and route.get("from") == b.get("finishPlace") and route.get("to") == g.get("returnPlace")
            and all(isinstance(route.get(k),str) and route[k].strip() for k in ("from","to"))
            and (stamp(g["returnBy"])-stamp(b["end"])).total_seconds() >= route["travelSeconds"]+route["allowanceSeconds"],
            "Missing feasible sourced return to the firm commitment")
    require(tr["itemId"] and tr["itemId"] == tr["replayedItemId"] and tr["itemCount"] == 1
            and stamp(tr["end"]) == stamp(b["end"]), "Trips projection changed")
    require(stamp(rows["verified_service"]["at"]) >= stamp(b["start"]), "Service verified before the outing")
    require(facts("verified_service")["verified"] is True, "Verified service missing")
    ordered("recovery_consent","recovery_receipt")
    same("canceledBooking","recovery_consent","recovery_receipt")
    rc,rr = facts("recovery_consent"),facts("recovery_receipt")
    require(rc["approved"] is True and rc["canceledBooking"] != b["bookingId"] and rr["originalReceiptPreserved"] is True
            and rr["requestId"] and rr["requestId"] == rr["replayedRequestId"] and rr["requestsCreated"]==1
            and rr["sharedBeforeConsent"] is False, "Missing independent recovery proof")
    if stage == "gap":
        return
    ordered("verified_service", *INTRO)
    same("bookingId","verified_service","introduction_request","nomination")
    same("traveler","verified_service","introduction_request","sharing_consent","thread")
    same("buddy","verified_service","nomination")
    same("recipient","nomination","sharing_consent","recipient_acceptance","thread")
    same("briefDigest","sharing_consent","recipient_acceptance","thread")
    same("introductionId","nomination","sharing_consent","recipient_acceptance","thread")
    require(facts("introduction_request")["requested"] is True and facts("nomination")["qualified"] is True
            and facts("nomination")["nextCity"] != b["market"] and facts("sharing_consent")["approved"] is True
            and facts("recipient_acceptance")["accepted"] is True and facts("thread")["threadId"]
            and facts("thread")["threadId"] == facts("thread")["replayedThreadId"] and facts("thread")["threadCount"] == 1
            and facts("thread")["openedBeforeConsent"] is False and facts("thread")["automaticBookings"]==0
            and facts("thread").get("automaticPayments") == 0 and facts("thread").get("sharedFullItinerary") is False
            and facts("nomination").get("recipientMarket") == facts("nomination")["nextCity"]
            and facts("nomination").get("eligibilityReceipt")
            and stamp(facts("nomination")["eligibilityIssuedAt"]) <= stamp(rows["recipient_acceptance"]["at"])
            < stamp(facts("nomination")["eligibilityExpiresAt"]),
            "Missing next-city consent or qualified destination")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    init = sub.add_parser("init")
    init.add_argument("run", type=Path)
    init.add_argument("--tier", choices=TIERS, required=True)
    init.add_argument("--build", required=True)
    init.add_argument("--environment", required=True)
    init.add_argument("--approval", required=True)
    record = sub.add_parser("record")
    record.add_argument("run", type=Path)
    record.add_argument("step", choices=GAP+INTRO)
    record.add_argument("facts", type=Path, help="JSON with at, ownerReceipt and facts")
    record.add_argument("receipt", type=Path, help="Redacted owner export")
    check = sub.add_parser("check")
    check.add_argument("run", type=Path)
    check.add_argument("stage", choices=("gap","introduction"))
    args = parser.parse_args()
    if args.cmd == "init":
        args.run.mkdir(mode=0o700, parents=True, exist_ok=False)
        (args.run/"run.json").write_text(json.dumps(dict(runId=str(uuid4()),tier=args.tier,build=args.build,
            environment=args.environment,approval=args.approval), indent=2))
    elif args.cmd == "record":
        if args.step in INTRO:
            verify(args.run,"gap")
        data=json.loads(args.facts.read_text())
        require(set(data)=={"at","ownerReceipt","facts"} and isinstance(data["facts"],dict), "Invalid observation envelope")
        m=json.loads((args.run/"run.json").read_text())
        raw=args.receipt.read_bytes()
        require(bool(raw.strip()), "Receipt is empty")
        path=args.run/(args.step+".receipt")
        # Identical interrupted writes can resume. Conflicting evidence requires a separate run.
        if path.exists():
            require(path.read_bytes()==raw, "Conflicting receipt")
        else:
            with path.open("xb") as f:
                f.write(raw)
        row=dict(**data,runId=m["runId"],tier=m["tier"],sha256=sha256(raw).hexdigest())
        dest=path.with_suffix(".json")
        if dest.exists():
            require(json.loads(dest.read_text())==row,"Conflicting observation")
        else:
            with dest.open("x") as f:
                json.dump(row,f,indent=2)
    else:
        verify(args.run,args.stage)
        print(json.dumps(dict(stage=args.stage,tier=json.loads((args.run/"run.json").read_text())["tier"],
                              evidence="complete",releaseApproval="requires owner verification")))

if __name__=="__main__":
    main()
