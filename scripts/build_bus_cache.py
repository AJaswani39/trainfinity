"""Build independently loadable bus data from the official MARTA GTFS archive."""
import argparse
from collections import defaultdict
import csv
import gzip
import hashlib
import io
import json
from pathlib import Path
import tempfile
import urllib.request
import zipfile

from build_rail_cache import SOURCE, WEEKDAYS, seconds, simplify

OUTPUT = Path(__file__).resolve().parents[1] / "src" / "data"


def write(name, data, compressed=False):
    content = (json.dumps(data, separators=(",", ":")) + "\n").encode()
    with tempfile.NamedTemporaryFile(dir=OUTPUT, delete=False) as payload:
        cache = Path(payload.name)
        payload.write(gzip.compress(content, compresslevel=9, mtime=0) if compressed else content)
    try:
        cache.replace(OUTPUT / name)
    finally:
        cache.unlink(missing_ok=True)


def build(archive, archive_hash):
    def rows(name):
        with io.TextIOWrapper(archive.open(name + ".txt"), encoding="utf-8-sig", newline="") as stream:
            yield from csv.DictReader(stream)

    routes = {row["route_id"]: [row["route_short_name"], row["route_long_name"]]
              for row in rows("routes") if row["route_type"] == "3"}
    trips = {row["trip_id"]: row for row in rows("trips") if row["route_id"] in routes}
    shapes = {row["shape_id"] for row in trips.values() if row["shape_id"]}
    stops, stop_routes = defaultdict(list), defaultdict(set)
    for row in rows("stop_times"):
        trip_id = row["trip_id"]
        if trip_id in trips:
            stop_id = row["stop_id"]
            stop_routes[stop_id].add(trips[trip_id]["route_id"])
            stops[trip_id].append((int(row["stop_sequence"]), stop_id, seconds(row["arrival_time"]),
                seconds(row["departure_time"]), row.get("pickup_type", "") in ("", "0"),
                row.get("drop_off_type", "") in ("", "0")))

    patterns = defaultdict(list)
    for trip_id, row in trips.items():
        calls = sorted(stops[trip_id])
        first = next((arrival if arrival is not None else departure
                      for _, _, arrival, departure, _, _ in calls if arrival is not None or departure is not None), None)
        if first is None:
            continue
        relative = tuple((seq, stop, None if arr is None else arr - first,
                          None if dep is None else dep - first, int(pickup) + 2 * int(drop))
                         for seq, stop, arr, dep, pickup, drop in calls)
        patterns[(row["route_id"], row["trip_headsign"], row["shape_id"], relative)].append(
            (trip_id, row["service_id"], first))

    vertices = defaultdict(list)
    for row in rows("shapes"):
        if row["shape_id"] in shapes:
            vertices[row["shape_id"]].append((int(row["shape_pt_sequence"]),
                float(row["shape_pt_lat"]), float(row["shape_pt_lon"])))
    services = {row["service_id"] for row in trips.values()}
    calendar = {row["service_id"]: [row["start_date"], row["end_date"],
                [day for day, field in enumerate(WEEKDAYS) if row[field] == "1"]]
                for row in rows("calendar") if row["service_id"] in services}
    exceptions = {row["date"] + "/" + row["service_id"]: row["exception_type"] == "1"
                  for row in rows("calendar_dates") if row["service_id"] in services}
    stations = {row["stop_id"]: [row["stop_name"], float(row["stop_lat"]), float(row["stop_lon"]),
                sorted(stop_routes[row["stop_id"]]), row.get("parent_station") or None,
                int(row.get("wheelchair_boarding") or "0")]
                for row in rows("stops") if row["stop_id"] in stop_routes}
    metadata = {"source": SOURCE, "sha256": archive_hash}
    write("martaBusCatalog.json", {**metadata, "routes": routes, "stops": stations})
    write("martaBusSchedule.json.gz", {**metadata, "calendar": calendar, "exceptions": exceptions,
          "patterns": [[*pattern, runs] for pattern, runs in patterns.items()],
          "shapes": {key: simplify([(lat, lon) for _, lat, lon in sorted(points)])
                     for key, points in vertices.items() if len(points) >= 2}}, compressed=True)
    print(f"Wrote {len(routes)} bus routes, {len(stations)} stops, and {len(patterns)} schedule patterns")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", nargs="?", type=Path)
    args = parser.parse_args()
    if args.archive:
        data = args.archive.read_bytes()
    else:
        req = urllib.request.Request(SOURCE, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=60) as response:
            data = response.read()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        build(archive, hashlib.sha256(data).hexdigest())
