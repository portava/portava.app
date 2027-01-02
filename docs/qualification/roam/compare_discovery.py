"""Replay the exact local catalog and the mid-session changes with native Roam."""
import json
import sys
from dataclasses import replace
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(sys.argv[1])))
from surfaces import Post, Viewer, first_cursor, next_page, surface_list

case = json.loads(Path(sys.argv[2]).read_text())
initial = {row["id"]: Post(**row) for row in case["facts"]}
now = max(row.released for row in initial.values()) + 1
changed = dict(initial)
for key, audience in (("private","self"), ("released","public")):
    item = case[key]
    changed[item] = replace(initial[item], audience=audience)
viewer = Viewer(case["viewer"], follows=frozenset(case["initialFollows"]))
current = replace(viewer, follows=frozenset(case["currentFollows"]))
for trace in case["traces"]:
    cursor = first_cursor(viewer, initial, initial, now, "following")
    ids, cursor = next_page(cursor, viewer, initial, now, trace["limit"], "following")
    while cursor.offset < len(cursor.ids):
        batch, cursor = next_page(cursor, current, changed, now, trace["limit"], "following")
        ids.extend(batch)
    if ids != trace["ids"]:
        raise ValueError("Ordered Following IDs differ from the original Roam source")
print(f"Native Following parity: {len(initial)} concrete posts, all {len(case['traces'])} complete ordered traces matched.")

place = json.loads(Path(sys.argv[2]).with_name("place-comparison.json").read_text())
posts = {row["id"]: Post(**row) for row in place["facts"]}
expected = surface_list(Viewer(place["viewer"]), posts, posts, place["now"], "place")
if [row.id for row in expected] != place["ids"]:
    raise ValueError("Place ordering differs from the original Roam source")
print(f"Native place parity: {len(posts)} mixed known, unknown, future and tied observations matched.")


from ranking import FeedCard, FeedSignals, feed_slate

home = json.loads(Path(sys.argv[2]).with_name("home-ranking-comparison.json").read_text())
cards = [FeedCard(row["key"], FeedSignals(**row["signals"]), row["author"], row["topic"] or "",
                  row["new_contributor"], row["explore_priority"]) for row in home["facts"]]
if feed_slate(cards, len(cards), revised=True) != home["ids"]:
    raise ValueError("Mounted Home ranking differs from the original Roam source")
print(f"Native Home ranking parity: all {len(cards)} cards matched in order with current fixture signals.")
