#!/usr/bin/env bash
# CareSync API end-to-end verification.
#
# Actors authenticate with cookie jars, exactly as a browser would: Better Auth
# issues a *signed* cookie value, so replaying the bare session token does not
# work.
set -u

B=http://localhost:5001
O="Origin: http://localhost:3000"
CT="Content-Type: application/json"
T="$TMPDIR/cs-test"
export BODY="$T/body.json"
mkdir -p "$T"; rm -f "$T"/*.jar "$T"/body.json
PASS=0; FAIL=0
DOC_ID=""
cleanup_fixture() {
  if [ -n "${DOC_ID:-}" ] && [ -f "$T/admin.jar" ]; then
    curl -s -o /dev/null -X PATCH "$B/api/admin/doctors/$DOC_ID/fixture" \
      -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"isTestFixture":true}' || true
  fi
}
trap cleanup_fixture EXIT

check() {
  if [ "$2" = "$3" ]; then printf "  PASS  %-52s %s\n" "$1" "$3"; PASS=$((PASS+1));
  else printf "  FAIL  %-52s expected=%s got=%s\n" "$1" "$2" "$3"; FAIL=$((FAIL+1)); fi
}
status() { curl -s -o "$T/body.json" -w '%{http_code}' "$@"; }
jget() { python3 -c "import json;d=json.load(open('$T/body.json'));print(d$1)" 2>/dev/null; }

ADMIN_PW=$(grep '^ADMIN_PASSWORD=' "/Users/saiful/Projects/Assignment 10/Assignment 10/.env" | cut -d= -f2-)

echo "=== 1. health & reference data ==="
check "GET /api/health" 200 "$(status $B/api/health)"
check "GET /api/departments" 200 "$(status $B/api/departments)"
check "six departments seeded" 6 "$(python3 -c "import json;print(len(json.load(open('$T/body.json'))['data']['items']))")"

echo
echo "=== 2. registration & derived roles ==="
DOC_EMAIL="dr.e2e.$RANDOM@example.com"
status -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -c "$T/doc.jar" \
  -d "{\"name\":\"Dr E2E Tester\",\"email\":\"$DOC_EMAIL\",\"password\":\"Password123\",\"providerType\":\"DOCTOR\"}" >/dev/null
check "doctor signup -> OPERATOR" OPERATOR "$(jget "['user']['role']")"
check "doctor signup -> PENDING" PENDING "$(jget "['user']['verificationStatus']")"

PAT_EMAIL="pat.e2e.$RANDOM@example.com"
status -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -c "$T/pat.jar" \
  -d "{\"name\":\"E2E Patient\",\"email\":\"$PAT_EMAIL\",\"password\":\"Password123\",\"providerType\":\"PATIENT\"}" >/dev/null
check "patient signup -> USER" USER "$(jget "['user']['role']")"
check "patient needs no verification" NOT_REQUIRED "$(jget "['user']['verificationStatus']")"

status -X POST $B/api/auth/sign-in/email -H "$CT" -H "$O" -c "$T/admin.jar" \
  -d "{\"email\":\"admin@caresync.com\",\"password\":\"$ADMIN_PW\"}" >/dev/null
check "admin sign-in" 200 "$(python3 -c "import json;print(200 if json.load(open('$T/body.json')).get('user') else 500)")"

echo
echo "=== 2b. password policy ==="
check "6+ character mixed-case password accepted" 200 "$(status -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -c "$T/policy.jar" -d '{"name":"Policy Tester","email":"policy.'"$RANDOM"'@example.com","password":"Abcdef1","providerType":"PATIENT"}')"
check "5-character password rejected" 400 "$(status -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -d '{"name":"Policy Tester","email":"policy2.'"$RANDOM"'@example.com","password":"Abcd1","providerType":"PATIENT"}')"
check "lowercase-only password rejected" 400 "$(status -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -d '{"name":"Policy Tester","email":"policy3.'"$RANDOM"'@example.com","password":"abcdef1","providerType":"PATIENT"}')"
check "uppercase-only password rejected" 400 "$(status -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -d '{"name":"Policy Tester","email":"policy4.'"$RANDOM"'@example.com","password":"ABCDEF1","providerType":"PATIENT"}')"

echo
echo "=== 3. unverified operator is gated (BR-38) ==="
FUTURE=$(python3 -c "import datetime;print((datetime.date.today()+datetime.timedelta(days=3)).isoformat())")
check "slot requires a practitioner profile first" 400 \
  "$(status -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/doc.jar" \
      -d "{\"date\":\"$FUTURE\",\"startTime\":\"09:00\",\"endTime\":\"09:30\",\"fee\":1500,\"mode\":\"ONLINE\"}")"

echo
echo "=== 4. practitioner profile (must exist before verification) ==="
E2E_REG="BMDC-E2E-$RANDOM"
cat > "$T/doctor-profile.json" <<EOF
{
  "headline": "Consultant Cardiologist",
  "departmentSlug": "cardiology",
  "specialty": "Cardiology",
  "qualifications": ["MBBS", "FCPS (Cardiology)"],
  "registrationNumber": "$E2E_REG",
  "experienceYears": 12,
  "consultationFee": 1800,
  "bio": "Treats coronary artery disease and runs a preventive cardiology clinic for high-risk families.",
  "city": "Dhaka",
  "area": "Gulshan 2",
  "modes": ["ONLINE", "IN_PERSON"],
  "languages": ["Bangla", "English"]
}
EOF
check "doctor saves profile" 200 "$(status -X PUT $B/api/doctors/me/profile -H "$CT" -H "$O" -b "$T/doc.jar" -d @"$T/doctor-profile.json")"

echo
echo "=== 5. admin verification + audit ==="
MY_ID=$(curl -s $B/api/account/me -b "$T/doc.jar" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['user']['id'])")
check "admin lists pending applications" 200 "$(status $B/api/admin/doctors/pending -b "$T/admin.jar")"
DOC_ID=$(python3 -c "
import json
items = json.load(open('$T/body.json'))['data']['items']
print(next((i['_id'] for i in items if i.get('userId') == '$MY_ID'), ''))")
check "admin approves practitioner" 200 \
  "$(status -X POST $B/api/admin/doctors/$DOC_ID/verify -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"decision":"VERIFIED","notes":"Credentials checked"}')"
check "operator analytics unlocks after approval" 200 "$(status $B/api/analytics/operator -b "$T/doc.jar")"

echo
echo "=== 5b. availability ==="
slot_payload() { printf '{"date":"%s","startTime":"%s","endTime":"%s","fee":%s,"mode":"%s"}' "$1" "$2" "$3" "$4" "$5"; }
check "doctor creates a slot" 201 "$(status -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/doc.jar" -d "$(slot_payload "$FUTURE" 10:00 10:30 1800 ONLINE)")"
SLOT_ID=$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['_id'])" 2>/dev/null || echo "")
check "overlapping slot rejected" 409 "$(status -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/doc.jar" -d "$(slot_payload "$FUTURE" 10:15 10:45 1800 ONLINE)")"
check "duplicate start-time rejected" 409 "$(status -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/doc.jar" -d "$(slot_payload "$FUTURE" 10:00 10:45 1800 ONLINE)")"
check "past slot rejected" 400 "$(status -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/doc.jar" \
  -d "$(slot_payload 2020-01-01 10:00 10:30 1800 ONLINE)")"

echo
echo "=== 6. compound search (CH-4) ==="
check "search by department" 200 "$(status "$B/api/doctors/search?department=cardiology")"
NV=$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['total'])"); check "verified doctor found" yes "$([ "$NV" -ge 1 ] && echo yes || echo no)"
status "$B/api/doctors/search?department=cardiology&maxFee=100" >/dev/null; check "fee floor excludes doctor" 0 "$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['total'])")"
status "$B/api/doctors/search?limit=1" >/dev/null; check "pagination limit honoured" 1 "$(python3 -c "import json;print(len(json.load(open('$T/body.json'))['data']['items']))")"
status "$B/api/doctors/search?location=Dhaka" >/dev/null; check "location filter matches" yes "$([ "$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['total'])")" -ge 1 ] && echo yes || echo no)"
status "$B/api/doctors/search?q=cardio" >/dev/null; check "free-text matches" yes "$([ "$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['total'])")" -ge 1 ] && echo yes || echo no)"
check "unknown sort rejected" 400 "$(status "$B/api/doctors/search?sort=DROP_TABLE")"
status "$B/api/doctors/search?q=dr.e2e" >/dev/null; check "unverified doctors excluded" 0 "$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['total'])")"
check "fixture marker endpoint requires admin" 403 "$(status -X PATCH $B/api/admin/doctors/$DOC_ID/fixture -H "$CT" -H "$O" -b "$T/pat.jar" -d '{"isTestFixture":true}')"
check "admin flags E2E practitioner as fixture" 200 "$(status -X PATCH $B/api/admin/doctors/$DOC_ID/fixture -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"isTestFixture":true}')"
status "$B/api/doctors/search?limit=50" >/dev/null; check "public catalogue excludes test fixtures" 0 "$(python3 -c "import json;d=json.load(open('$T/body.json'))['data'];print(sum(1 for i in d['items'] if i['_id']=='$DOC_ID'))")"
check "fixture public profile hidden" 404 "$(status "$B/api/doctors/$DOC_ID")"

echo
echo "=== 7. booking + collision prevention (CH-2) ==="
BOOK_BODY=$(printf '{"slotId":"%s","mode":"ONLINE","reason":"Follow-up for blood pressure review"}' "$SLOT_ID")
check "patient books the slot" 201 "$(status -X POST $B/api/appointments -H "$CT" -H "$O" -b "$T/pat.jar" -d "$BOOK_BODY")"
APP_ID=$(jget "['data']['_id']")
check "second booking of same slot rejected" 409 "$(status -X POST $B/api/appointments -H "$CT" -H "$O" -b "$T/pat.jar" \
  -d "{\"slotId\":\"$SLOT_ID\"}")"

echo "  -- 10 concurrent bookings against one fresh slot --"
FUTURE2=$(python3 -c "import datetime;print((datetime.date.today()+datetime.timedelta(days=4)).isoformat())")
status -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/doc.jar" \
  -d "$(slot_payload "$FUTURE2" 11:00 11:30 1800 ONLINE)" >/dev/null
RACE_SLOT=$(jget "['data']['_id']")
status -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -c "$T/race.jar" \
  -d "{\"name\":\"Race Patient\",\"email\":\"race.$RANDOM@example.com\",\"password\":\"Password123\",\"providerType\":\"PATIENT\"}" >/dev/null
rm -f "$T/race.txt"
for i in $(seq 1 10); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST $B/api/appointments -H "$CT" -H "$O" \
    -b "$T/race.jar" -d "{\"slotId\":\"$RACE_SLOT\"}" >> "$T/race.txt" &
done
wait
SUCCESS=$(grep -c '^201$' "$T/race.txt" || true)
CONFLICT=$(grep -c '^409$' "$T/race.txt" || true)
echo "    201=$SUCCESS  409=$CONFLICT"
check "exactly one concurrent booking won" 1 "$SUCCESS"
check "nine rejected with 409" 9 "$CONFLICT"

echo
echo "=== 8. analytics (CH-1) ==="
check "GET /api/analytics/operator" 200 "$(status $B/api/analytics/operator -b "$T/doc.jar")"
APPT_TOTAL=$(jget "['data']['totals']['appointments']")
check "aggregation counts appointments" yes "$([ "${APPT_TOTAL:-0}" -ge 1 ] && echo yes || echo no)"
check "revenue reported as zero (no payments)" 0 "$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['totals']['revenue'])")"
check "payment analytics enabled" True "$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['paymentAnalyticsAvailable'])")"
check "admin platform analytics" 200 "$(status $B/api/analytics/platform -b "$T/admin.jar")"

echo
echo "=== 9. permissions (CH-3) ==="
check "unauthenticated -> 401" 401 "$(status $B/api/appointments)"
check "patient on admin route -> 403" 403 "$(status $B/api/admin/users -b "$T/pat.jar")"
check "patient on platform analytics -> 403" 403 "$(status $B/api/analytics/platform -b "$T/pat.jar")"
check "patient on another's appointment -> 404" 404 \
  "$(status $B/api/appointments/00000000-0000-0000-0000-000000000000 -b "$T/pat.jar")"
check "patient cannot create a slot -> 403" 403 \
  "$(status -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/pat.jar" -d "$(slot_payload "$FUTURE" 15:00 15:30 100 ONLINE)")"

echo
echo "=== 10. JWT (CH-3) ==="
check "jwks endpoint" 200 "$(status $B/api/auth/jwks)"
check "jwks exposes a key" yes "$([ "$(python3 -c "import json;print(len(json.load(open('$T/body.json'))['keys']))")" -ge 1 ] && echo yes || echo no)"
JWT=$(curl -s $B/api/auth/token -b "$T/pat.jar" | python3 -c "import sys,json;print(json.load(sys.stdin).get('token',''))")
check "bearer JWT authenticates" 200 "$(status $B/api/account/me -H "Authorization: Bearer $JWT")"
check "bearer credential reported" jwt "$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['credential'])")"
check "tampered JWT -> 401" 401 "$(status $B/api/account/me -H "Authorization: Bearer ${JWT}x")"
check "unsigned JWT -> 401" 401 "$(status $B/api/account/me -H "Authorization: Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJhZG1pbiJ9.")"
status $B/api/account/me -H "Authorization: Bearer $JWT" >/dev/null
check "JWT cannot escalate role" USER "$(python3 -c "import json;print(json.load(open('$T/body.json'))['data']['user']['role'])")"

echo
echo "=== 11. cancellation + transitions ==="
check "patient cancels own appointment" 200 "$(status -X POST $B/api/appointments/$APP_ID/cancel -H "$CT" -H "$O" -b "$T/pat.jar" -d '{"reason":"Schedule conflict, will rebook"}')"
check "second cancel -> 409" 409 "$(status -X POST $B/api/appointments/$APP_ID/cancel -H "$CT" -H "$O" -b "$T/pat.jar" -d '{"reason":"Again please cancel this"}')"
check "released slot rebookable" 201 "$(status -X POST $B/api/appointments -H "$CT" -H "$O" -b "$T/pat.jar" -d "{\"slotId\":\"$SLOT_ID\"}")"
APP2=$(jget "['data']['_id']")
check "doctor confirms appointment" 200 "$(status -X PATCH $B/api/appointments/$APP2/status -H "$CT" -H "$O" -b "$T/doc.jar" -d '{"status":"CONFIRMED"}')"
check "invalid transition rejected" 409 "$(status -X PATCH $B/api/appointments/$APP2/status -H "$CT" -H "$O" -b "$T/doc.jar" -d '{"status":"COMPLETED"}')"
check "patient cannot transition status -> 403" 403 "$(status -X PATCH $B/api/appointments/$APP2/status -H "$CT" -H "$O" -b "$T/pat.jar" -d '{"status":"IN_PROGRESS"}')"

echo "  -- admin intervention audit (FR-APPT-13) --"
status -X POST $B/api/slots -H "$CT" -H "$O" -b "$T/doc.jar" \
  -d "$(slot_payload "$FUTURE" 12:00 12:30 1800 ONLINE)" >/dev/null
ADMIN_SLOT=$(jget "['data']['_id']")
status -X POST $B/api/appointments -H "$CT" -H "$O" -b "$T/pat.jar" -d "{\"slotId\":\"$ADMIN_SLOT\"}" >/dev/null
ADMIN_APP=$(jget "['data']['_id']")
check "admin force-cancels appointment" 200 "$(status -X POST $B/api/appointments/$ADMIN_APP/cancel -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"reason":"Administrative verification override"}')"
status $B/api/admin/audit-logs -b "$T/admin.jar" >/dev/null
check "admin cancellation audited with reason" yes "$(python3 -c "
import json
items = json.load(open('$T/body.json'))['data']['items']
hit = any(i.get('action') == 'APPOINTMENT_OVERRIDDEN' and i.get('targetId') == '$ADMIN_APP' and i.get('reason') == 'Administrative verification override' for i in items)
print('yes' if hit else 'no')")"

echo
echo "=== 12. records, reviews, profile, contact ==="
check "patient saves medical profile" 200 "$(status -X PUT $B/api/records/me/profile -H "$CT" -H "$O" -b "$T/pat.jar" -d '{"bloodGroup":"B+","allergies":["Penicillin"],"conditions":["Hypertension"],"medications":["Amlodipine 5mg"]}')"
check "patient records a symptom" 201 "$(status -X POST $B/api/records/me/symptoms -H "$CT" -H "$O" -b "$T/pat.jar" -d '{"symptoms":"Occasional dizziness when standing up quickly","severity":"MILD"}')"
REVIEW_BODY=$(printf '{"appointmentId":"%s","rating":5,"comment":"Very thorough consultation and everything was explained clearly."}' "$APP2")
check "review before completion -> 403" 403 "$(status -X POST $B/api/reviews -H "$CT" -H "$O" -b "$T/pat.jar" -d "$REVIEW_BODY")"
RX_BODY=$(printf '{"appointmentId":"%s","items":[{"medicine":"Amlodipine 5mg","dosage":"1 tablet daily","duration":"30 days"}]}' "$APP2")
check "prescription before consultation -> 400" 400 "$(status -X POST $B/api/records/prescriptions -H "$CT" -H "$O" -b "$T/doc.jar" -d "$RX_BODY")"

echo "  -- consultation completion, reviews and moderation --"
check "doctor starts consultation" 200 "$(status -X PATCH $B/api/appointments/$APP2/status -H "$CT" -H "$O" -b "$T/doc.jar" -d '{"status":"IN_PROGRESS"}')"
check "doctor completes consultation" 200 "$(status -X PATCH $B/api/appointments/$APP2/status -H "$CT" -H "$O" -b "$T/doc.jar" -d '{"status":"COMPLETED"}')"
check "patient reviews completed consultation" 201 "$(status -X POST $B/api/reviews -H "$CT" -H "$O" -b "$T/pat.jar" -d "$REVIEW_BODY")"
REVIEW_ID=$(jget "['data']['_id']")
check "doctor answers patient review" 200 "$(status -X POST $B/api/reviews/$REVIEW_ID/reply -H "$CT" -H "$O" -b "$T/doc.jar" -d '{"reply":"Thank you for the kind feedback."}')"
status $B/api/analytics/operator -b "$T/doc.jar" >/dev/null
check "visible review counted in analytics" 1 "$(jget "['data']['totals']['ratingCount']")"
status $B/api/admin/reviews -b "$T/admin.jar" >/dev/null
check "admin review list includes new review" yes "$(BODY_FILE="$T/body.json" REVIEW_ID="$REVIEW_ID" python3 -c 'import json, os; items = json.load(open(os.environ["BODY_FILE"]))["data"]["items"]; print("yes" if any(i["_id"] == os.environ["REVIEW_ID"] for i in items) else "no")')"
check "admin hides review" 200 "$(status -X PATCH $B/api/admin/reviews/$REVIEW_ID -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"hidden":true}')"
status $B/api/reviews/doctor/$DOC_ID >/dev/null
check "hidden review removed from public list" 0 "$(BODY_FILE="$T/body.json" APP="$APP2" python3 -c 'import json, os; items = json.load(open(os.environ["BODY_FILE"]))["data"]["items"]; print(sum(1 for i in items if i["appointmentId"] == os.environ["APP"]))')"
status $B/api/analytics/operator -b "$T/doc.jar" >/dev/null
check "hidden review excluded from analytics" 0 "$(jget "['data']['totals']['ratingCount']")"
check "admin restores review" 200 "$(status -X PATCH $B/api/admin/reviews/$REVIEW_ID -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"hidden":false}')"
status $B/api/admin/audit-logs -b "$T/admin.jar" >/dev/null
check "review moderation audited" yes "$(BODY_FILE="$T/body.json" REVIEW_ID="$REVIEW_ID" python3 -c 'import json, os; items = json.load(open(os.environ["BODY_FILE"]))["data"]["items"]; acts = {i["action"] for i in items if i.get("targetId") == os.environ["REVIEW_ID"]}; print("yes" if "REVIEW_HIDDEN" in acts and "REVIEW_RESTORED" in acts else "no")')"
check "patient updates own profile" 200 "$(status -X PATCH $B/api/profile -H "$CT" -H "$O" -b "$T/pat.jar" -d '{"phone":"+8801711000111","bio":"Managing hypertension with a monthly review."}')"
check "profile read returns full details" 200 "$(status $B/api/profile/me -b "$T/pat.jar")"
check "profile read includes saved phone" "+8801711000111" "$(jget "['data']['phone']")"
check "profile read includes saved bio" "Managing hypertension with a monthly review." "$(jget "['data']['bio']")"
check "profile read denied to guests" 401 "$(status $B/api/profile/me)"
check "avatar upload reports unconfigured" 422 "$(status -X POST $B/api/profile/avatar -H "$CT" -H "$O" -b "$T/pat.jar" -d "{\"image\":\"$(python3 -c "print('A'*80)")\"}")"
check "contact ticket accepted" 201 "$(status -X POST $B/api/contact -H "$CT" -H "$O" -d '{"name":"Test User","email":"test@example.com","subject":"Verification timeline","message":"Could you confirm how long practitioner verification usually takes?"}')"
check "contact validation rejects bad input" 400 "$(status -X POST $B/api/contact -H "$CT" -H "$O" -d '{"name":"T","email":"bad","subject":"x","message":"short"}')"

echo
echo "=== 12b. clinic profiles & verification ==="
CLINIC_EMAIL="clinic.e2e.$RANDOM@example.com"
status -X POST $B/api/auth/sign-up/email -H "$CT" -H "$O" -c "$T/clinic.jar" \
  -d "{\"name\":\"Clinic E2E Tester\",\"email\":\"$CLINIC_EMAIL\",\"password\":\"Password123\",\"providerType\":\"CLINIC\"}" >/dev/null
check "clinic signup -> OPERATOR" OPERATOR "$(jget "['user']['role']")"
CLINIC_NAME="E2E Care Clinic $RANDOM"
CLINIC_BODY=$(printf '{"name":"%s","description":"A neighbourhood outpatient clinic offering verified specialist consultations and diagnostics.","address":"House 12, Road 5, Dhanmondi","city":"Dhaka","area":"Dhanmondi","phone":"+8801711000222","facilities":["ECG","Pharmacy"],"hours":"Sat-Thu 9:00-21:00"}' "$CLINIC_NAME")
check "clinic saves its profile" 200 "$(status -X PUT $B/api/clinics/me/profile -H "$CT" -H "$O" -b "$T/clinic.jar" -d "$CLINIC_BODY")"
check "new clinic starts PENDING" PENDING "$(jget "['data']['verificationStatus']")"
CLINIC_ID=$(jget "['data']['_id']")
CLINIC_Q=$(python3 -c "import urllib.parse;print(urllib.parse.quote('$CLINIC_NAME'))")
status "$B/api/clinics?q=$CLINIC_Q" >/dev/null
check "pending clinic hidden from public directory" 0 "$(jget "['data']['items'].__len__()")"
check "patient cannot save a clinic profile" 403 "$(status -X PUT $B/api/clinics/me/profile -H "$CT" -H "$O" -b "$T/pat.jar" -d "$CLINIC_BODY")"
check "doctor account cannot save a clinic profile" 403 "$(status -X PUT $B/api/clinics/me/profile -H "$CT" -H "$O" -b "$T/doc.jar" -d "$CLINIC_BODY")"
check "admin lists pending clinics" 200 "$(status "$B/api/admin/clinics?status=PENDING" -b "$T/admin.jar")"
check "pending clinic listed for admin" yes "$(BODY_FILE="$T/body.json" CLINIC_ID="$CLINIC_ID" python3 -c 'import json, os; items = json.load(open(os.environ["BODY_FILE"]))["data"]["items"]; print("yes" if any(i["_id"] == os.environ["CLINIC_ID"] for i in items) else "no")')"
check "admin rejects clinic with notes" 200 "$(status -X POST $B/api/admin/clinics/$CLINIC_ID/verify -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"decision":"REJECTED","notes":"Register the facility address first."}')"
check "rejection note returned to clinic" "Register the facility address first." "$(jget "['data']['verificationNotes']")"
check "clinic resubmits and returns to PENDING" PENDING "$(status -X PUT $B/api/clinics/me/profile -H "$CT" -H "$O" -b "$T/clinic.jar" -d "$CLINIC_BODY" >/dev/null; curl -s $B/api/clinics/me/profile -b "$T/clinic.jar" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['verificationStatus'])")"
check "admin approves clinic" 200 "$(status -X POST $B/api/admin/clinics/$CLINIC_ID/verify -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"decision":"VERIFIED","notes":"Facility verified"}')"
status "$B/api/clinics?q=$CLINIC_Q" >/dev/null
check "verified clinic appears in public directory" 1 "$(jget "['data']['items'].__len__()")"
check "public clinic profile includes doctors list" 200 "$(status $B/api/clinics/$CLINIC_ID)"
check "verified clinic status mirrored on account" VERIFIED "$(curl -s $B/api/account/me -b "$T/clinic.jar" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['user']['verificationStatus'])")"
status $B/api/admin/audit-logs -b "$T/admin.jar" >/dev/null
check "clinic decisions audited" yes "$(BODY_FILE="$T/body.json" CLINIC_ID="$CLINIC_ID" python3 -c 'import json, os; items = json.load(open(os.environ["BODY_FILE"]))["data"]["items"]; acts = {i["action"] for i in items if i.get("targetId") == os.environ["CLINIC_ID"]}; print("yes" if "CLINIC_VERIFIED" in acts and "CLINIC_REJECTED" in acts else "no")')"

echo
echo "=== 13. audit trail ==="
check "audit log readable by admin" 200 "$(status $B/api/admin/audit-logs -b "$T/admin.jar")"
check "malformed audit limit falls back safely" 200 "$(status "$B/api/admin/audit-logs?limit=abc" -b "$T/admin.jar")"
check "malformed user limit falls back safely" 200 "$(status "$B/api/admin/users?limit=-5" -b "$T/admin.jar")"
check "verification was audited" yes "$([ "$(python3 -c "import json;print(len(json.load(open('$T/body.json'))['data']['items']))")" -ge 1 ] && echo yes || echo no)"
check "audit log denied to patient" 403 "$(status $B/api/admin/audit-logs -b "$T/pat.jar")"

AUDIT_SLUG="audit-e2e-$RANDOM"
DEPT_BODY=$(printf '{"name":"Audit E2E","slug":"%s","tagline":"Temporary verification category","description":"Created to verify department administration and its audit trail."}' "$AUDIT_SLUG")
check "admin creates department" 201 "$(status -X POST $B/api/departments -H "$CT" -H "$O" -b "$T/admin.jar" -d "$DEPT_BODY")"
AUDIT_DEPT=$(jget "['data']['_id']")
check "admin updates department" 200 "$(status -X PATCH $B/api/departments/$AUDIT_DEPT -H "$CT" -H "$O" -b "$T/admin.jar" -d '{"tagline":"Temporary verification category updated"}')"
check "admin deletes department" 200 "$(status -X DELETE $B/api/departments/$AUDIT_DEPT -H "$CT" -H "$O" -b "$T/admin.jar")"
status $B/api/admin/audit-logs -b "$T/admin.jar" >/dev/null
check "category changes audited" yes "$(BODY_FILE="$T/body.json" AUDIT_DEPT="$AUDIT_DEPT" python3 -c 'import json, os; items = json.load(open(os.environ["BODY_FILE"]))["data"]["items"]; actions = {i.get("action") for i in items if i.get("targetId") == os.environ["AUDIT_DEPT"]}; print("yes" if all(a in actions for a in ["DEPARTMENT_CREATED", "DEPARTMENT_UPDATED", "DEPARTMENT_DELETED"]) else "no")')"

echo
echo "================================"
echo " PASSED: $PASS    FAILED: $FAIL"
echo "================================"
[ "$FAIL" -eq 0 ]