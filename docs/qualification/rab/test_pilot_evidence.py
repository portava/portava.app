"""Synthetic collector regression. No network, provider or deployed pilot evidence."""
import json
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from pilot_evidence import verify

class PilotEvidenceTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.run = Path(tmp.name)
        self.write("run", {"tier":"local","runId":"example"})
        g = dict(termsDigest="terms",traveler="T",tripId="trip",start="2040-01-03T09:00Z",returnBy="2040-01-03T10:00Z",
                 currency="USD",amountMinor=4000,priceApprovedAt="2040-01-02T00:02:30Z",approved=True,sharedFieldsReviewed=True)
        cases = {
            "gap_consent":g,
            "fresh_source":dict(termsDigest="terms",issuedAt="2040-01-01T00:00Z",expiresAt="2040-01-03T09:00Z",requiredArrival=g["returnBy"],version=2,nextCommitmentVersion=1),
            "provider_acceptance":dict(termsDigest="terms",accepted=True,buddy="B"),
            "booking_receipt":dict(**g,buddy="B",bookingId="book",confirmed=True,sourceVersion=2,nextCommitmentVersion=1,end=g["returnBy"],market="A"),
            "payment":dict(bookingId="book",outcome="captured",serviceMinor=4000,reviewedPaymentMinor=4400,capturedMinor=4400,currency="USD",processorReceipt="pay",ledgerTransaction="tx"),
            "trip_projection":dict(bookingId="book",tripId="trip",itemId="item",replayedItemId="item",itemCount=1,end=g["returnBy"]),
            "verified_service":dict(bookingId="book",traveler="T",buddy="B",verified=True),
            "recovery_consent":dict(traveler="T",canceledBooking="other-book",approved=True),
            "recovery_receipt":dict(canceledBooking="other-book",originalReceiptPreserved=True,requestId="new",replayedRequestId="new",requestsCreated=1,sharedBeforeConsent=False),
            "introduction_request":dict(bookingId="book",traveler="T",requested=True),
            "nomination":dict(bookingId="book",buddy="B",recipient="C",qualified=True,nextCity="B"),
            "sharing_consent":dict(traveler="T",recipient="C",briefDigest="brief",approved=True),
            "recipient_acceptance":dict(recipient="C",briefDigest="brief",accepted=True),
            "thread":dict(traveler="T",recipient="C",briefDigest="brief",threadId="thread",replayedThreadId="thread",threadCount=1,openedBeforeConsent=False,automaticBookings=0),
        }
        for i,(step,facts) in enumerate(cases.items()):
            if step in ("nomination","sharing_consent","recipient_acceptance","thread"): facts["introductionId"]="intro"
            receipt=("synthetic "+step).encode()
            (self.run/(step+".receipt")).write_bytes(receipt)
            day=4 if i>=6 else 2
            self.write(step,dict(runId="example",tier="local",ownerReceipt=step,at=f"2040-01-{day:02}T00:{i:02}Z",facts=facts,sha256=sha256(receipt).hexdigest()))

    def write(self, name, data):
        (self.run/(name+".json")).write_text(json.dumps(data))

    def change(self,name,**changes):
        row=json.loads((self.run/(name+".json")).read_text())
        row["facts"].update(changes)
        self.write(name,row)

    def test_complete_in_order(self):
        verify(self.run,"gap")
        verify(self.run,"introduction")

    def test_unknown_money(self):
        self.change("payment",outcome="processing")
        with self.assertRaises(ValueError): verify(self.run,"gap")

    def test_exact_source_expiry(self):
        self.change("fresh_source",expiresAt="2040-01-02T00:03Z")
        with self.assertRaises(ValueError): verify(self.run,"gap")

    def test_material_return_changed(self):
        self.change("booking_receipt",end="2040-01-03T10:01Z")
        with self.assertRaises(ValueError): verify(self.run,"gap")

    def test_changed_brief(self):
        self.change("recipient_acceptance",briefDigest="changed")
        with self.assertRaises(ValueError): verify(self.run,"introduction")

    def test_changed_raw_receipt(self):
        (self.run/"thread.receipt").write_text("different receipt")
        with self.assertRaises(ValueError): verify(self.run,"introduction")
