#!/usr/bin/env python3
"""Build public/highways.json from public domain road data.

The lower 48 come from Natural Earth. It barely covers Alaska and Hawaii, so
those come from the Census Bureau's primary and secondary roads.

    curl -L -o roads.zip https://naciscdn.org/naturalearth/10m/cultural/ne_10m_roads_north_america.zip
    curl -LO https://www2.census.gov/geo/tiger/TIGER2024/PRISECROADS/tl_2024_02_prisecroads.zip
    curl -LO https://www2.census.gov/geo/tiger/TIGER2024/PRISECROADS/tl_2024_15_prisecroads.zip
    unzip -d roads '*.zip'
    python3 build-highways.py roads public/highways.json
"""
import json
import re
import struct
import sys

CLASSES = {'Interstate': 'i', 'Federal': 'us'}
TOLERANCE = 0.004  # degrees, about a quarter mile


def read_dbf(path):
    data = open(path, 'rb').read()
    count, header, size = struct.unpack('<IHH', data[4:12])
    fields, offset = [], 32
    while data[offset] != 13:
        fields.append((data[offset:offset + 11].split(b'\0')[0].decode(), data[offset + 16]))
        offset += 32
    for row in range(count):
        at = header + row * size + 1
        record = {}
        for name, length in fields:
            record[name] = data[at:at + length].decode('utf8', 'replace').strip()
            at += length
        yield record


def read_shp(path):
    """Yield each record's lines (lists of [lon, lat])."""
    data = open(path, 'rb').read()
    offset = 100
    while offset < len(data):
        length = struct.unpack('>I', data[offset + 4:offset + 8])[0] * 2
        body = data[offset + 8:offset + 8 + length]
        offset += 8 + length
        if struct.unpack('<I', body[:4])[0] != 3:  # not a polyline
            yield []
            continue
        parts, total = struct.unpack('<II', body[36:44])
        starts = list(struct.unpack(f'<{parts}I', body[44:44 + 4 * parts])) + [total]
        at = 44 + 4 * parts
        points = [list(struct.unpack_from('<dd', body, at + 16 * i)) for i in range(total)]
        yield [points[a:b] for a, b in zip(starts, starts[1:])]


def simplify(points):
    """Douglas-Peucker, iteratively."""
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        (x0, y0), (x1, y1) = points[first], points[last]
        dx, dy = x1 - x0, y1 - y0
        norm = (dx * dx + dy * dy) ** 0.5
        worst, index = 0, None
        for i in range(first + 1, last):
            x, y = points[i]
            distance = abs(dy * (x - x0) - dx * (y - y0)) / norm if norm else ((x - x0) ** 2 + (y - y0) ** 2) ** 0.5
            if distance > worst:
                worst, index = distance, i
        if worst > TOLERANCE:
            keep[index] = True
            stack += [(first, index), (index, last)]
    return [[round(x, 3), round(y, 3)] for (x, y), k in zip(points, keep) if k]


def natural_earth_routes(base):
    for record, lines in zip(read_dbf(base + '.dbf'), read_shp(base + '.shp')):
        kind = CLASSES.get(record['class'])
        if record['country'] != 'United States' or record['state'] in ('Alaska', 'Hawaii'):
            continue
        # Skips business and spur variants
        if kind and re.fullmatch(r'\d+', record['number']):
            yield kind, f"{'I' if kind == 'i' else 'US'}-{record['number']}", lines


def census_routes(base, state):
    for record, lines in zip(read_dbf(base + '.dbf'), read_shp(base + '.shp')):
        name = record['FULLNAME']
        interstate = state == 'HI' and re.search(r'\bH-? ?(201|1|2|3)\b', name)
        numbered = re.search(r'^(?:State (?:Rte|Hwy)|A[Kk] Rte|Hwy) (\d{1,3})$', name)
        if interstate:
            yield 'i', f'H-{interstate[1]}', lines
        else:
            # Unnumbered roads are still drawn, just not labelled
            yield 'st', f'{state}-{numbered[1]}' if numbered else '', lines


def main(source, out):
    found = [natural_earth_routes(f'{source}/ne_10m_roads_north_america'),
             census_routes(f'{source}/tl_2024_02_prisecroads', 'AK'),
             census_routes(f'{source}/tl_2024_15_prisecroads', 'HI')]
    routes = {}
    for kind, label, lines in (item for items in found for item in items):
        routes.setdefault((kind, label), []).extend(simplify(line) for line in lines if len(line) > 1)
    features = [{'type': 'Feature', 'properties': {'kind': kind, 'label': label},
                 'geometry': {'type': 'MultiLineString', 'coordinates': lines}}
                for (kind, label), lines in sorted(routes.items())]
    with open(out, 'w') as f:
        json.dump({'type': 'FeatureCollection', 'features': features}, f, separators=(',', ':'))
    print(f'{len(features)} routes:', ' '.join(label for _, label in sorted(routes) if re.match('(H|AK|HI)-', label)))


if __name__ == '__main__':
    main(*sys.argv[1:3])
