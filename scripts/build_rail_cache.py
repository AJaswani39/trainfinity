"""Build the local rail map cache from MARTA's official static GTFS ZIP."""
import argparse
from collections import defaultdict
import csv
import hashlib
import io
import json
import math
from pathlib import Path
import tempfile
import urllib.request
import zipfile

SOURCE = "https://itsmarta.com/google_transit_feed/google_transit.zip"
LINES = ("RED", "GOLD", "BLUE", "GREEN")
SIMPLIFY_METRES = 3
OUTPUT = Path(__file__).resolve().parents[1] / "src" / "data" / "martaRail.json"
SCHEDULE = OUTPUT.with_name("martaSchedule.json")
ALERT_INDEX = OUTPUT.with_name("martaAlertIndex.json")
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


def seconds(value):
    if not value.strip():
        return None
    hour, minute, second = map(int, value.strip().split(":"))
    return hour * 3600 + minute * 60 + second


def simplify(points):
    # Run Douglas–Peucker in a local metre grid, retaining original GTFS vertices.
    reference_lat = math.radians(points[0][0])
    scale_x = 111_320 * math.cos(reference_lat)
    grid = [(lon * scale_x, lat * 111_320) for lat, lon in points]
    kept = {0, len(points) - 1}
    ranges = [(0, len(points) - 1)]
    while ranges:
        start, end = ranges.pop()
        ax, ay = grid[start]
        bx, by = grid[end]
        dx, dy = bx - ax, by - ay
        length_squared = dx * dx + dy * dy
        furthest = None
        limit = SIMPLIFY_METRES ** 2
        for index in range(start + 1, end):
            x, y = grid[index]
            fraction = ((x - ax) * dx + (y - ay) * dy) / length_squared if length_squared else 0
            fraction = max(0, min(1, fraction))
            distance = (x - ax - fraction * dx) ** 2 + (y - ay - fraction * dy) ** 2
            if distance > limit:
                furthest, limit = index, distance
        if furthest is not None:
            kept.add(furthest)
            ranges.extend(((start, furthest), (furthest, end)))
    return [points[index] for index in sorted(kept)]


def build(archive):
    def rows(table):
        with io.TextIOWrapper(archive.open(table + ".txt"), encoding="utf-8-sig", newline="") as stream:
            yield from csv.DictReader(stream)

    routes = {
        row["route_id"]: row["route_short_name"].upper()
        for row in rows("routes")
        if row["route_type"] == "1" and row["route_short_name"].upper() in LINES
    }
    if set(routes.values()) != set(LINES):
        raise ValueError("Missing MARTA rail route in routes.txt")
    trips = {row["trip_id"]: row for row in rows("trips") if row["route_id"] in routes}
    line_shapes = defaultdict(set)
    for trip in trips.values():
        if trip["shape_id"]:
            line_shapes[routes[trip["route_id"]]].add(trip["shape_id"])
    shape_ids = set().union(*line_shapes.values())
    points = defaultdict(list)
    for row in rows("shapes"):
        if row["shape_id"] in shape_ids:
            points[row["shape_id"]].append((
                int(row["shape_pt_sequence"]),
                float(row["shape_pt_lat"]), float(row["shape_pt_lon"]),
            ))

    lines = {}
    for line in LINES:
        lines[line] = []
        for shape_id in sorted(line_shapes[line]):
            shape = [(lat, lon) for _, lat, lon in sorted(points[shape_id])]
            if len(shape) < 2:
                raise ValueError(f"Missing vertices for shape {shape_id}")
            lines[line].append({"id": shape_id, "points": simplify(shape)})
        if not lines[line]:
            raise ValueError(f"No geometry for {line}")

    stops = {row["stop_id"]: row for row in rows("stops")}
    stations_by_id = defaultdict(set)
    trip_stops = defaultdict(list)
    for row in rows("stop_times"):
        trip = trips.get(row["trip_id"])
        if trip:
            stop = stops[row["stop_id"]]
            station_id = stop["parent_station"] or row["stop_id"]
            stations_by_id[station_id].add(routes[trip["route_id"]])
            trip_stops[row["trip_id"]].append((int(row["stop_sequence"]), station_id,
                row["arrival_time"], row["departure_time"], row["pickup_type"], row["stop_id"], row.get("drop_off_type", "")))
    if not stations_by_id:
        raise ValueError("No rail stations linked by stop_times.txt")
    stations = []
    for station_id, serving in sorted(stations_by_id.items()):
        stop = stops[station_id]
        stations.append({
            "id": station_id,
            "name": stop["stop_name"],
            "position": [float(stop["stop_lat"]), float(stop["stop_lon"])],
            "lines": [line for line in LINES if line in serving],
            "wheelchair": int(stop.get("wheelchair_boarding") or "0"),
        })

    services = {trip["service_id"] for trip in trips.values()}
    calendar = [row for row in rows("calendar") if row["service_id"] in services]
    network = {"lines": lines, "stations": stations}
    if calendar:
        network["serviceDates"] = {
            "start": min(row["start_date"] for row in calendar),
            "end": max(row["end_date"] for row in calendar),
        }
    # Merge identical calls across service IDs. Route patterns supply the destination
    # even when a short-turn trip has a blank headsign.
    patterns = defaultdict(lambda: defaultdict(set))
    alert_trips = {}
    for trip_id, calls in trip_stops.items():
        trip = trips[trip_id]
        calls.sort()
        destination = calls[-1][1]
        line = routes[trip["route_id"]]
        direction = ("EW" if line in ("BLUE", "GREEN") else "NS")[int(trip["direction_id"])]
        alert_trips[trip_id] = [line, direction, trip["service_id"], destination, trip["shape_id"],
            [[sequence, platform, station, seconds(arrival), seconds(departure), pickup in ("", "0"), drop_off in ("", "0")]
             for sequence, station, arrival, departure, pickup, platform, drop_off in calls]]
        for _, station, arrival, departure, pickup, _, _ in calls[:-1]:
            if pickup not in ("", "0") or station == destination:
                continue
            departure = seconds(departure)
            if departure is not None:
                patterns[station][(departure, seconds(arrival), line, direction, destination)].add(trip["service_id"])
    schedule = {
        "calendar": {row["service_id"]: [row["start_date"], row["end_date"],
            [day for day, name in enumerate(WEEKDAYS) if row[name] == "1"]] for row in calendar},
        "exceptions": {f'{row["date"]}/{row["service_id"]}': row["exception_type"] == "1"
            for row in rows("calendar_dates") if row["service_id"] in services},
        "stations": {station: [[*entry, sorted(ids)] for entry, ids in sorted(calls.items(), key=lambda item: (
            item[0][0], -1 if item[0][1] is None else item[0][1], *item[0][2:]))]
            for station, calls in sorted(patterns.items())},
    }
    alert_index = {
        "routes": routes,
        "stops": {identifier: row["parent_station"] or identifier for identifier, row in stops.items()
            if (row["parent_station"] or identifier) in stations_by_id},
        "trips": alert_trips,
    }
    return network, schedule, alert_index


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", nargs="?", type=Path, help="Use a downloaded official GTFS ZIP")
    args = parser.parse_args()
    if args.archive:
        data = args.archive.read_bytes()
    else:
        request = urllib.request.Request(SOURCE, headers={
            "User-Agent": "Mozilla/5.0",
            "Referer": "https://itsmarta.com/app-developer-resources.aspx",
        })
        with urllib.request.urlopen(request, timeout=60) as response:
            data = response.read()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        network, schedule, alert_index = build(archive)
    metadata = {
        "source": SOURCE,
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    for path, records in ((OUTPUT, network), (SCHEDULE, schedule), (ALERT_INDEX, alert_index)):
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w",
                                         encoding="utf-8", newline="\n") as stream:
            cache = Path(stream.name)
            json.dump({**metadata, **records}, stream, separators=(",", ":"))
            stream.write("\n")
        try:
            cache.replace(path)
        finally:
            cache.unlink(missing_ok=True)
    print(f"Wrote {len(network['stations'])} stations and "
          f"{sum(map(len, network['lines'].values()))} shapes to {OUTPUT.name}")


if __name__ == "__main__":
    main()
