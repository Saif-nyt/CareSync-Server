#!/usr/bin/env bash
# Focused verification of the booking pipeline and collision guard (CH-2).
set -u
B=http://localhost:5001
O="Origin: http://localhost:3000"
CT="Content-Type: application/json"
T="$TMPDIR/book"; rm -rf "$T"; mkdir -p "$T"
PASS=0; FAIL=0
check() { if [ "$2" = "$3" ]; then printf "  PASS  %-46s %s\n" "$1" "$3"; PASS=$((PASS+1));
  else printf "  FAIL  %-46s expected=%s got=%s\n" "$1" "$2" "$3"; FAIL=$((FAIL+1)); fi; }
PW=$(grep '^ADMIN_PASSWORD=' "/Users/saiful/Projects/Assignment 10/Assignment 10/.env" | cut -d= -f2-)
D=$(python3 -c "import datetime;print((datetime.date.today()+datetime.timedelta(days=7)).isoformat())")

curl -s -o /dev/null -X POST $B/api/auth/sign-in/email -H "$CT" -H "$O" -c "$T/admin.jar" \
  -d "{\"email\":\"admin@caresync.com\",\"password\":\"$PW\"}"

curl -s -o /dev/null -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -c "$T/doc.jar" \
  -d "{\"name\":\"Dr Booking Probe\",\"email\":\"book.$RANDOM@example.com\",\"password\":\"Password123\",\"providerType\":\"DOCTOR\"}"
PROFILE=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $B/api/doctors/me/profile -H "$CT" -H "$O" -b "$T/doc.jar" -d "{\"headline\":\"Consultant Cardiologist\",\"departmentSlug\":\"cardiology\",\"specialty\":\"Cardiology\",\"qualifications\":[\"MBBS\"],\"registrationNumber\":\"BMDC-PROBE-$RANDOM\",\"experienceYears\":10,\"consultationFee\":1800,\"bio\":\"Treats coronary artery disease and runs a preventive cardiology clinic.\",\"city\":\"Dhaka\",\"area\":\"Gulshan 2\",\"modes\":[\"ONLINE\"],\"languages\":[\"Bangla\"]}")
check "practitioner profile saved" 200 "$PROFILE"

MY=$(curl -s $B/api/account/me -b "$T/doc.jar" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['user']['id'])")
PEND=$(curl -s $B/api/admin/doctors/pending -b "$T/admin.jar")
DID=$(echo "$PEND" | python3 -c "
import json,sys
items=json.load(sys.stdin)['data']['items']
print(next((i['_id'] for i in items if i.get('userId')=='$MY'), ''))")
echo "  pending application for this doctor: $DID"
[ -n "$DID" ] && curl -s -o /dev/null -w "  verify -> %{http_code}\n" -X POST $B/api/admin/doctors/$DID/verify \
  -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"decision":"VERIFIED"}'
if [ -n "$DID" ]; then
  curl -s -o /dev/null -X PATCH $B/api/admin/doctors/$DID/fixture -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"isTestFixture":true}'
fi

SLOT=$(curl -s -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/doc.jar" \
  -d "{\"date\":\"$D\",\"startTime\":\"10:00\",\"endTime\":\"10:30\",\"fee\":1800,\"mode\":\"ONLINE\"}")
echo "  slot response: $(echo "$SLOT" | head -c 220)"
SLOT_ID=$(echo "$SLOT" | python3 -c "import sys,json;print(json.load(sys.stdin).get('data',{}).get('_id',''))" 2>/dev/null)
check "slot created" yes "$([ -n "$SLOT_ID" ] && echo yes || echo no)"

curl -s -o /dev/null -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -c "$T/pat.jar" \
  -d "{\"name\":\"Booking Patient\",\"email\":\"bookpat.$RANDOM@example.com\",\"password\":\"Password123\",\"providerType\":\"PATIENT\"}"

B1=$(curl -s -o "$T/b1.json" -w '%{http_code}' -X POST $B/api/appointments -H "$CT" -H "$O" -b "$T/pat.jar" -d "{\"slotId\":\"$SLOT_ID\",\"mode\":\"ONLINE\"}")
check "first booking accepted" 201 "$B1"
APP=$(python3 -c "import json;print(json.load(open('$T/b1.json'))['data']['_id'])" 2>/dev/null || echo "")
B2=$(curl -s -o "$T/b2.json" -w '%{http_code}' -X POST $B/api/appointments -H "$CT" -H "$O" -b "$T/pat.jar" -d "{\"slotId\":\"$SLOT_ID\"}")
check "duplicate booking rejected" 409 "$B2"
echo "  duplicate body: $(cat "$T/b2.json")"

echo "  -- admin retrieval --"
ADMIN_FIRST=$(curl -s "$B/api/appointments?scope=all&limit=8" -b "$T/admin.jar" | python3 -c "
import sys,json
items=json.load(sys.stdin)['data']['items']
print(items[0]['_id'] if items else '')")
check "admin list surfaces newest booking first" "$APP" "$ADMIN_FIRST"
check "admin appointments API is no-store" "no-store" "$(curl -s -D - -o /dev/null -b "$T/admin.jar" "$B/api/appointments?scope=all&limit=8" | tr -d '\r' | awk 'tolower($1)=="cache-control:"{print $2}')"
ADMIN_DETAIL=$(curl -s -o "$T/admin-detail.json" -w '%{http_code}' "$B/api/appointments/$APP" -b "$T/admin.jar")
check "admin can open booking detail" 200 "$ADMIN_DETAIL"
check "admin detail matches booking id" "$APP" "$(python3 -c "import json;print(json.load(open('$T/admin-detail.json'))['data']['_id'])" 2>/dev/null || echo '')"
check "unauthenticated appointment list rejected" 401 "$(curl -s -o /dev/null -w '%{http_code}' "$B/api/appointments?scope=all")"
check "patient cannot access admin analytics" 403 "$(curl -s -o /dev/null -w '%{http_code}' "$B/api/analytics/platform" -b "$T/pat.jar")"

echo "  -- 10 concurrent bookings on a fresh slot --"
S2=$(curl -s -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/doc.jar" \
  -d "{\"date\":\"$D\",\"startTime\":\"11:00\",\"endTime\":\"11:30\",\"fee\":1800,\"mode\":\"ONLINE\"}")
S2_ID=$(echo "$S2" | python3 -c "import sys,json;print(json.load(sys.stdin).get('data',{}).get('_id',''))" 2>/dev/null)
for i in $(seq 1 10); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST $B/api/appointments -H "$CT" -H "$O" -b "$T/pat.jar" -d "{\"slotId\":\"$S2_ID\"}" >> "$T/race.txt" &
done
wait
WON=$(grep -c '^201$' "$T/race.txt" || true); LOST=$(grep -c '^409$' "$T/race.txt" || true)
echo "    201=$WON 409=$LOST"
check "exactly one concurrent winner" 1 "$WON"
check "nine conflicts" 9 "$LOST"

echo "  -- cancellation frees the slot --"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/appointments/$APP/cancel -H "$CT" -H "$O" -b "$T/pat.jar" -d '{"reason":"Rebooking for a later date"}')
check "patient cancels" 200 "$C"
R=$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/appointments -H "$CT" -H "$O" -b "$T/pat.jar" -d "{\"slotId\":\"$SLOT_ID\"}")
check "freed slot rebookable" 201 "$R"

echo "  -- operator status transitions --"
APP2=$(curl -s $B/api/appointments?scope=upcoming -b "$T/pat.jar" | python3 -c "
import sys,json;items=json.load(sys.stdin)['data']['items'];print(items[0]['_id'] if items else '')")
T1=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH $B/api/appointments/$APP2/status -H "$CT" -H "$O" -b "$T/doc.jar" -d '{"status":"CONFIRMED"}')
check "operator confirms" 200 "$T1"
T2=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH $B/api/appointments/$APP2/status -H "$CT" -H "$O" -b "$T/doc.jar" -d '{"status":"COMPLETED"}')
check "invalid transition rejected" 409 "$T2"
T3=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH $B/api/appointments/$APP2/status -H "$CT" -H "$O" -b "$T/pat.jar" -d '{"status":"IN_PROGRESS"}')
check "patient cannot transition" 403 "$T3"

A=$(curl -s $B/api/analytics/operator -b "$T/doc.jar")
echo "  analytics: $(echo "$A" | head -c 200)"
AV=$(echo "$A" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d['data']['totals']['appointments'])" 2>/dev/null || echo "")
check "operator analytics accessible" yes "$([ -n "$AV" ] && echo yes || echo no)"

echo
echo "  PASSED: $PASS  FAILED: $FAIL"
[ "$FAIL" -eq 0 ]