#!/bin/sh
# Acquisition explicite uniquement. Aucun téléchargement depuis l'application.
set -eu
mkdir -p .cache
cd .cache
get() {
  if [ ! -s "$2" ]; then
    curl -fsSL --retry 2 "$1" -o "$2.part"
    mv "$2.part" "$2"
  fi
}
get 'https://data.opentransportdata.swiss/dataset/10155d9d-5625-43a4-988c-88a69b3874ac/resource/2804b0d3-76d4-4533-bee9-5d8259c5cafd/download/gtfs_fp2027_20261219.zip' gtfs.zip
get 'https://extract.sitg.ge.ch/files/TPG_LIGNES-geojson.zip' lines.zip
get 'https://vector.sitg.ge.ch/arcgis/rest/services/OTC_AMENAG_TRANSPORT_COLLECTIF/MapServer/0/query?where=1%3D1&outFields=NOM_VOIE,TYPE_TC,BUS,TRAMS,DELIMITATION,CIRCVOIT,REMARQUE&outSR=2056&f=json' lanes.json
get 'https://app2.ge.ch/tergeoservices/rest/services/Hosted/SEGMENTS_INFOMOBILITE_LAST_RELATIONAL/FeatureServer/0/query?where=1%3D1&outFields=idsegment&outSR=2056&geometryPrecision=0&f=json' traffic-all.json
plan='https://app2.ge.ch/tergeoservices/rest/services/Hosted/PLAN_SITG_EPSG2056/VectorTileServer'
get "$plan?f=json" plan.json
for y in 17 18 19 20 21 22; do
  for x in 14 15 16 17 18 19 20; do
    get "$plan/tile/6/$y/$x.pbf" "$y-$x.pbf"
  done
done
# Plan régional simplifié, y compris les terminus en périphérie.
for y in 3 4 5 6; do
  for x in 2 3 4 5; do
    get "$plan/tile/4/$y/$x.pbf" "overview-$y-$x.pbf"
  done
done

get 'https://download.openstreetmap.fr/extracts/europe/switzerland/geneva-latest.osm.pbf' geneva.osm.pbf
