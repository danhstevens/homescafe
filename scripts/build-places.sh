#!/usr/bin/env bash
# Builds the national places table from OpenStreetMap (Geofabrik US extract).
# Runs on the server; needs ~15 GB free disk during the build, osmium-tool and bun.
#   ssh homescafe 'setsid bash /opt/homescafe/app/scripts/build-places.sh > /tmp/places.log 2>&1 < /dev/null &'
# Result: /opt/homescafe/data/places.sqlite (read by src/data/places.ts).
set -euo pipefail
WORK=${WORK:-/opt/homescafe/osm}
APP=${APP:-/opt/homescafe/app}
OUT=${OUT:-/opt/homescafe/data/places.sqlite}
sudo mkdir -p "$WORK" && sudo chown "$(id -un)" "$WORK"
cd "$WORK"

command -v osmium >/dev/null || sudo apt-get install -y osmium-tool

if [ ! -f us.osm.pbf ]; then
  echo "$(date) downloading"
  curl -sSL --retry 3 -o us.osm.pbf.part https://download.geofabrik.de/north-america/us-latest.osm.pbf
  mv us.osm.pbf.part us.osm.pbf
fi

# Keep in step with PLACE_CATEGORIES in src/data/places.ts.
echo "$(date) filtering"
osmium tags-filter us.osm.pbf --overwrite -o poi.osm.pbf \
  nwr/highway=trailhead \
  nwr/leisure=park,nature_reserve,playground,dog_park,fitness_centre,golf_course \
  nwr/shop=supermarket \
  nwr/amenity=school,cafe,library,hospital,pharmacy,place_of_worship,university,college \
  nwr/railway=station,halt \
  nwr/natural=beach

echo "$(date) exporting"
osmium export poi.osm.pbf --overwrite -f geojsonseq -o places.geojsonseq --geometry-types=point,polygon

echo "$(date) loading"
cd "$APP" && /usr/local/bin/bun scripts/load-places.ts "$WORK/places.geojsonseq" "$WORK/places.sqlite"
sudo install -o homescafe -g homescafe -m 640 "$WORK/places.sqlite" "$OUT"
rm -f "$WORK/us.osm.pbf" "$WORK/poi.osm.pbf" "$WORK/places.geojsonseq" "$WORK/places.sqlite"
# The server opens the places file once; restart it to pick up the new one.
sudo systemctl restart homescafe
echo "$(date) done"
