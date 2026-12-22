"""Compare an actual reviewed slate returned by the mounted app with the frozen Roam source."""
import json
import sys

sys.path.insert(0, sys.argv[1])
from ranking import CurrentFact, SearchCard, SearchQuery, search_result, search_score
from moment_evidence import ReviewedMoment, apply_review

for sample in json.load(sys.stdin):
    terms = sample["input"]
    scope = terms["contract"]
    query = SearchQuery(scope["exactPlace"], scope["currentFacet"], scope["needsDirect"], scope["factKey"])
    cards = []
    for row in terms["cards"]:
        card = SearchCard(row["asset"], row["semantic"], row["moment"], row["evidence"], row["reliability"],
                          row["confirmedPlace"], row["superseded"], CurrentFact(**row["fact"]) if row["fact"] else None)
        review = row["review"]
        proof = ReviewedMoment(review["asset"], review["assetRevision"], review["queryKey"], review["source"],
                               review["start"], review["end"], review["alignment"], review["reliability"]) if review else None
        cards.append(apply_review(card, proof, terms["query"], row["assetRevision"]))
    scores = {c.key: search_score(c, revised=True, needs_direct=query.needs_direct) for c in cards}
    for lane, expected in zip(("direct", "related"), search_result(query, cards, revised=True)):
        actual = sample["result"][lane]
        assert [row["asset"] for row in actual] == expected
        assert all(abs(row["score"] - scores[row["asset"]]) < 1e-12 for row in actual)
print("Native media score and ordered Direct/Related lanes matched.")
