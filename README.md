# Jeevan Kavach

Jeevan Kavach is an AI-powered healthcare platform offering health monitoring, emergency support, blood donor matching, hospital discovery, insurance guidance, and maternal care to make healthcare accessible and reliable for every family.

Working full-stack health-protection app: React frontend, Express API, SQLite database, and an AI layer with provider failover.
Four roles: citizen, village volunteer (ASHA), doctor, district officer.

## Run it
```bash
npm install
npm run build        # builds the React app into client/dist
npm start            # http://localhost:4000 (seeds demo data on first run)
```
Development with hot reload: `npm run dev` (API on 4000) and `npm --prefix client run dev` (UI on 5173).

Demo logins, password `demo1234`: citizen `9000000001`, volunteer `9000000010`, doctors `9000000020/21/22`, officer `9000000099`.

## AI
Copy `.env.example` to `.env` and add any of `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`. Calls go Groq, then Gemini, then OpenAI, then Anthropic; a provider that fails 3 times is skipped for 60 s.
With no key, or if all fail, built-in rules answer, so the app never breaks. Used for: plain-language result explanation (English/Telugu), health assistant, consult-note draft for the doctor (doctor edits before saving).
Safety: emergency symptoms in chat always get the "call 108" reply from code, never from a model. The risk level comes from a transparent rules engine (IDRS, BP and glucose cut-offs), not from the AI.

## New in v2
- **Medicine reminders**: schedule per medicine, tap to mark taken, stock falls per dose, server sends dose reminders and a refill alert at 3 days or less.
- **Telugu voice**: mic input (`te-IN`) and spoken answers in the assistant. Uses the browser's speech engines (Chrome on Android/desktop). The phone needs a Telugu text-to-speech voice installed; the app tells the user if it is missing.
- **Offline for ASHA (PWA)**: installable, app shell cached by a service worker. Without signal, screenings are scored on the phone with the same rules as the server (`client/src/risk.js` is generated from `server/services/risk.js`), stored with a client id, and uploaded when online. The server stores each client id once, so retries never duplicate. People and records opened earlier stay readable offline.
- **Risk heatmap** (admin): village-wise share of high or urgent people on a Leaflet map (OpenStreetMap tiles need internet).
- **Phone OTP login**: on the sign-in screen, "OTP login" texts a 6 digit code to a registered mobile (valid 5 min, single use, 5 wrong tries lock it, 30 s between requests, 5 per hour). It uses the same `TWILIO_*` keys as SOS and always goes by plain SMS. With no Twilio keys, outside production the code is shown on screen (demo mode); in production the option returns "SMS is not set up". For India SMS, Twilio needs DLT sender registration; for a trial account the receiving number must be verified in Twilio.
- **Outbreak early warning**: ASHA workers (and doctors, or people for themselves) report fever cases with the "Report fever" tab. For each village the server compares cases in the last 3 days with its normal rate over the 14 days before: **watch** at 3+ cases and 1.5x normal, **alert** at 5+ and 2x (change with `OUTBREAK_WATCH_MIN`, `OUTBREAK_ALERT_MIN`, `OUTBREAK_WATCH_RATIO`, `OUTBREAK_ALERT_RATIO`). A rise notifies the district officers and the village ASHA once per level per day. The officer's **Outbreak** tab shows each village with a 14-day chart and a downloadable PDF report. The officer view never shows names. A signal, not a diagnosis.
- **Audit log**: the officer's **Audit log** tab lists every sign-in (and failed one), every change anyone makes, and every time staff open a person's records (citizens reading their own data are not logged). It never stores request bodies, health values or passwords. Entries are hash-chained: **Verify integrity** detects edited or deleted rows. Export CSV to keep a copy off the server.
- **Voice-first screening**: on the Risk check tab, **Speak your details** takes one sentence ("BP నూట యాభై పై తొంభై ఐదు, షుగర్ 180 పరగడుపున, బరువు డెబ్బై కిలోలు, ఛాతీలో నొప్పి") and fills the form; **Ask me step by step** asks 13 short questions aloud (urgent symptoms first) and listens to each answer, with skip. It understands Telugu number words, Telugu and English digits, feet and inches, inches for waist, and negation ("ఛాతీ నొప్పి లేదు"). It only fills the form: the person checks the values and taps Check my risk. Values outside a sane range are rejected, and a symptom answer that is unclear or contradictory is asked again, never guessed. Speech recognition is the browser's own (Chrome on Android works best, needs internet); Telugu read-aloud needs a Telugu voice installed on the phone, otherwise questions stay on screen. A text box next to the mic uses the same parser, so it also works in browsers without speech support. Parser tests: `client/test/voiceParse.test.mjs` (run by `npm test`).
- **SOS messaging and live location**: set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` (and `TWILIO_WHATSAPP=1` for WhatsApp) to send each emergency contact a message with a map link and a live tracking link (`PUBLIC_URL` sets the link's domain). The patient's phone posts its position every 15 s; family open `/track/<token>` with no sign-in (expires after 12 h). Without Twilio keys the SOS still works and shows "not set up on server". Twilio needs a paid or trial account and, for India SMS, sender registration.

## v3: Lab report and prescription reader
Photo (camera or gallery) of a blood-test report or prescription. The phone shrinks it, a vision model (Groq, OpenAI or Anthropic, with failover) only **reads** the printed values, and fixed reference ranges in `server/services/labs.js` decide Normal, Borderline, High, Low or Dangerous (unit conversion included), so a misread flag or text printed on the page cannot make an abnormal value look normal. The explanation (Telugu or English, with local food tips such as ragi and jowar, questions to ask the doctor, read-aloud) is written from those statuses. Dangerous values notify the patient to see a doctor today. Prescriptions turn into medicine reminders only for lines the person confirms. If no vision model is available, the photo is kept and the person types the values; the rules still classify and explain. Set `GROQ_VISION_MODEL` to change the Groq vision model.

## v4: ASHA follow-up tracker
`/followups` gives each ASHA a visit list ranked by urgency: risk level plus days overdue, so an overdue urgent person always comes first. Recheck policy (`server/services/followup.js`): urgent 1 day, high 14 days, moderate 90, normal 365; a doctor's follow-up days or the ASHA's "visit again in N days" replaces the default; people never screened are due 7 days after registration. The ASHA can call, open the record and log a visit (screened, visited, not at home, declined, referred); visits logged offline sync later without duplicates. Three failed visits to a high-risk person alert the district officer. Each morning at 08:00 patients get a recheck reminder and the ASHA gets an overdue count. Citizens see their next recheck date on Home. "My work" shows the monthly report (registered, screened, high-risk found, visits, referrals, days worked); the officer dashboard shows overdue follow-ups.

## What is real
Auth (JWT, bcrypt), role and consent-based access checks on the server, risk scoring, doctor review queue, live chat (SSE) between patient and doctor, Jitsi video link, appointment slots with double-booking protection, claim and grievance state machines, SOS with nearest-hospital and ETA maths, rehab reminders from a server timer, wearable ingestion with anomaly rules, KPIs and CSV export.

## What is simulated (be honest in your presentation)
Health IDs are demo numbers, not the real ABDM registry. SOS alerts people in the app and calls `SOS_WEBHOOK_URL` if set; the SOS itself does not send an ambulance (the Ambulance tab asks the providers on the list, see v10; it is not connected to 108). Hospitals (including their scheme empanelment) and scheme rules are indicative samples. Wearable data comes from the ingest API (`POST /api/ingest` with `x-device-token`); a real watch needs a small bridge app.

## Tests
`npm test` runs 53 API, rules and AI-failover tests (mock LLM servers). `npm run e2e` drives the built app in Chromium through citizen, doctor, admin and volunteer flows (needs Playwright).

## Deploy
`render.yaml` and `Dockerfile` are included (Render with a 1 GB disk for SQLite). Set `JWT_SECRET` in production.

## API map
`/api/auth/*`, `/patients/:id/{screenings,consents,contacts,records,appointments,claims,grievances,cover,sos,rehab,wearable,assistant}`, `/appointments/:id/{messages,start,notes,ai-draft,rating}`, `/review-queue`, `/claims`, `/grievances`, `/sos`, `/pilot/kpis`, `/events` (SSE), `/notifications`, `/ai/status`, `/ingest`.

## v5: Doctor patient timeline

- `GET /api/patients/:id/timeline` combines BP, sugar and weight history, lab values by test, medicine adherence (14 days), wearable resting heart rate, reports and events into one view.
- Rule-based flags (not AI): BP at or above 140/90 in half of the last 5 checks, rising or improving trends, diabetes-range sugar, weight change, no BP check for 90 days, unreviewed high-risk screenings, abnormal or worsening labs, low adherence, medicine stock at zero.
- `POST /api/patients/:id/timeline/summary` (doctor only) asks the AI for a short summary and falls back to a rules-based one.
- Doctors see full history only if the patient has consented. Citizens and ASHA workers see the same data under the "Trends" tab.
- Seeded history is demo data.

## v6: Prescription PDF and referral
- The doctor's consult note can now carry up to 12 medicines (name, strength, how often, days, instructions) and one optional referral (PHC, CHC, district hospital or specialist, facility, urgency, reason). Old notes without these still work.
- `GET /api/appointments/:id/prescription.pdf` returns a printable prescription, with the referral letter in the same file when there is one. Allowed for the consult's doctor and the patient side (citizen, ASHA of the village); other doctors and the admin get 403.
- A referral adds a record, notifies the patient, and notifies the ASHA(s) of the patient's village so she can help the family reach the facility.
- `POST /api/appointments/:id/prescription/reminders` (patient side only) turns the prescribed medicines into reminders after the person taps the button. Times come from the frequency (`1-0-1`, twice daily, night); stock from the days; medicines already active are skipped.
- PDF uses built-in Latin fonts, so notes are in English. Registration number and digital signature are not included: this is a demo document, not a legally valid e-prescription.
- Added dependency: `pdfkit`. Tests: `npm test` now runs 59.

## v7: Mother and child tracker
- **Pregnancy**: the ASHA (or the woman) registers the first day of the last period. The app computes the due date (+280 days), the week, and four antenatal visit windows (by 12 weeks, 14 to 26, 28 to 34, 36 to term) shown as done, due, missed or later. Td doses are counted.
- **Antenatal visit log** (ASHA only): BP, haemoglobin, weight, Td, IFA, nine danger signs. Fixed rules decide the level (`server/services/mch.js`): any danger sign, BP 160/110 or more, or Hb under 7 is urgent; BP 140/90 or more, Hb under 11, age under 18 or 35 and above is high. Urgent alerts the doctors and tells the woman to go to the hospital or call 108. The profile level comes from age plus the latest visit only, so an old reading does not stay on her.
- **Delivery**: recording a live birth with the baby's name creates the child and starts the vaccine schedule; a new pregnancy can be registered afterwards.
- **Children and vaccines**: 23 doses from birth to 5 years (BCG, OPV, Hep B, Pentavalent, Rota, fIPV, PCV, MR, DPT boosters), each given, due, overdue (14 days after the due date) or later. The ASHA marks a dose given, and can undo a mistake. The schedule is indicative (UIP); the state or ANM schedule decides, and JE or other state-specific vaccines are not included.
- **ASHA work list**: `GET /api/mch/due` and the "Mother & child" tab list pregnant women and children due or missed in her area, urgent first. At 08:00 the mother or guardian gets a reminder and the ASHA a count.
- Doctors read this only with the patient's consent, like other records. The admin has no access. Demo data: Saraswathi (pregnant, week 22) and Baby Sunitha (vaccines partly due).
- Not done: offline logging for these visits (screenings and follow-ups already work offline), and Telugu text for this tab.
- Tests: `npm test` runs 66 now.

## v8: Automatic SOS from the wearable
- **Off by default.** The person (or their ASHA) turns it on in Wearable. Only then can a severe reading start anything.
- **Severe rules** (`server/services/wearable.js`): all 3 latest SpO2 readings under 90, or all 8 latest resting heart rates above 130. The old alert rules still run: moderate alerts (HR over 110, SpO2 under 92) and the personal-baseline rule only notify the person and are never severe.
- **Countdown, not instant SOS.** A severe alert starts a 60 second countdown (`AUTO_SOS_SECONDS`). The person gets a notification and a red banner on every tab with "I am OK, cancel". A timer checks every 5 seconds; each countdown is claimed once, so it can never send twice, and it survives a server restart (stored in `auto_sos`).
- **When it fires** it uses the normal SOS: nearest hospital and ETA, alerts to the village ASHA and district officers, family message through Twilio or the webhook, live tracking link. The SOS is labelled "AUTO SOS".
- **False-alarm guards**: readings older than 5 minutes never trigger; no countdown if an SOS is open from the last 30 minutes or one is already counting; after "I am OK" the same kind of alert cannot restart a countdown for 1 hour; turning the setting off cancels a running countdown.
- **Location**: a device can send `lat` and `lng` with its readings (`POST /api/ingest` or the session route). If the last position is under 30 minutes old it is used, otherwise the village centre. Without a bridge app that sends GPS, expect the village.
- **API**: `GET/PUT /api/patients/:id/auto-sos`, `POST /api/patients/:id/auto-sos/cancel`. Doctors and the admin cannot change it.
- Still simulated: no ambulance is dispatched, and a real watch needs a small bridge app. Thresholds are sensible defaults, not clinically validated; a doctor should review them before real use.
- Tests: `npm test` runs 73.

## v9: Aarogyasri and scheme finder
Cover tab: answer a few questions, see which schemes may apply, find a network hospital, and start the cashless claim from it.
- **Questions**: ration card (white, pink, none), family income per year (optional), family size, age of the oldest person in the family (defaults to the person's own age), whether the family is on the PM-JAY list, and CGHS / ESIC / ECHS-CAPF cover.
- **Rules** (`server/services/finder.js`, plain rules, no AI). Each result is **likely**, **check** or **unlikely**, with the reasons, the steps to take and the documents to carry, in English and Telugu (the language switch decides which is shown):
  - *Dr. NTR Vaidya Seva (Aarogyasri)*: white card with income up to ₹5 lakh is likely; no white card but income within ₹5 lakh, or income not given, is "check"; income above ₹5 lakh is unlikely even with a white card. Land limits and other exclusions are not asked, so the text tells the person to confirm.
  - *PM-JAY*: follows the person's answer about the government list, never income (the list decides). It sends them to mera.pmjay.gov.in, helpline 14555 or an Ayushman Mitra desk.
  - *Ayushman Vay Vandana*: someone aged 70 or above, no income limit. Notes CGHS (one-time choice), ESIC and private insurance, and that the ₹5 lakh is shared by all 70+ members.
  - *AP universal health policy*: always "check", because the 2025 Cabinet approval was found but its rollout was not confirmed. The proposed Jeevan Kavach pilot model is kept at the bottom, marked proposed.
- **Nearest network hospitals**: `GET /api/patients/:id/cover/hospitals?scheme=&need=&lat=&lng=`. Position is the phone's location if sent ("Use my phone location"), else the last known position (under 7 days old), else the village centre. Hospitals are filtered by scheme (Vay Vandana uses the PM-JAY network), and those with the needed treatment (heart, maternity, cancer, dialysis and so on) come first, then nearest first.
- **Link to the claim flow**: "Start claim here" fills the existing claim form with that hospital and the scheme. Claims now store `scheme`. If the hospital is not in the list or does not take the chosen scheme, the claim is still created and the response carries a `warning`, shown to the person.
- **Not real data**: the empanelment and specialties in `HOSPITAL_META` (`server/services/geo.js`) are a **sample for the four demo hospitals**, not the official Dr. NTR Vaidya Seva or PM-JAY network lists. Load the real lists into the `hospitals` table (`schemes`, `specialties` columns, JSON arrays such as `["ntr","pmjay"]`) before real use. Scheme limits and rules were checked against public pages and news in December 2026; they change, so review `finder.js` before real use.
- Database: additive migrations (`insurance.income`, `eldest_age`, `staff`; `claims.scheme`; `hospitals.schemes`, `specialties`). Old databases keep working, and an old client that sends only the previous fields still gets a result.
- Tests: `server/test/finder.test.js` (13 rules tests, no database needed) and 3 new API tests in `api.test.js`.

### v9.1: Family, coverage, documents and application tracking (Cover tab)
- **Family members** (`POST/DELETE /api/patients/:id/cover/family`): add each person with relation, age and PM-JAY list answer (up to 20). The oldest age in the list feeds the finder (a 73 year old mother turns Vay Vandana to likely), one member on the PM-JAY list lifts the family answer, and each person gets their own notes (Vay Vandana, Vaidya Seva, PM-JAY).
- **What is covered** (`coverage` in `GET .../cover`, text in `server/services/coverage.js`): plain-language rules (inpatient only, existing illness from day one under PM-JAY, 3 days before and 15 days after, usual exclusions, emergency first, no payment for covered care) and nine treatment groups that match the hospital specialties. Indicative, in English and Telugu.
- **Documents to carry** (`PUT .../cover/docs`): the list follows the schemes that apply (ration card for white card families, income certificate if there is no white card, age proof for 70+, e-KYC mobile, photo, doctor's note for admission). Ticks are saved; the card shows "x / y required documents ready".
- **Application tracking** (`POST .../cover/applications`, `.../applications/:id/advance`): Started, Applied, Verified, Card issued, one step at a time, one open application per scheme and person. It is the family's **own record**; nothing here is verified against the government systems. "Card issued" adds a health-record entry. Claim status keeps using the existing five-step claim tracker below it.
- `GET .../cover` now returns everything in one object (`schemes`, `best`, `family`, `checklist`, `coverage`, `applications`, `claims`, `grievances`); `PUT .../cover` returns the same.
- New tables `family_members`, `cover_docs`, `scheme_apps` (created automatically). 3 more logic tests and 3 more API tests.


## v6: Smart Blood Donor Network
A **Blood** tab for citizens and village volunteers (on each person), and a **Blood desk** for doctors, volunteers and the district officer.

- **Donor profiles**: a person registers a blood group, availability and (optionally) last donation date and phone location. A volunteer can register people who have no phone login. The profile shows why someone cannot donate right now and when they can again.
- **Eligibility is rules, not AI** (`server/services/blood.js`): age 18 to 65, waiting period since the last donation (90 days men, 120 days women), and not during an active pregnancy (read from the Mother and child record). These are sample values; set `RULES` to your blood bank's policy. The blood bank doctor still decides on the day.
- **Blood group matching**: a request for A+ alerts donors whose group can safely give to A+ (A+, A-, O+, O-). The standard red cell chart is in `GIVES`.
- **Nearby search**: nearest first, using the donor's saved GPS point or their village centre (same distance maths as SOS). Default radius 50 km. Search results show first name, village, group and distance only.
- **Emergency request**: urgency emergency, urgent or planned (open for 24 h, 3 days, 7 days). Up to 25 nearest eligible donors are alerted in the app (Telugu or English by their language setting). Emergency and urgent requests also try an SMS through the existing `TWILIO_*` settings (needs DLT sender registration in India). A donor with no login cannot be alerted directly, so the village volunteer is asked to phone them and can answer for them in the person's Blood tab. Emergency requests also notify the officer and the village volunteers.
- **Privacy**: a donor's phone number is shown to the requester (and staff) only after the donor accepts, and the requester's number goes only to donors who accepted. Requests have an expiry. Every change is in the audit log.
- **Verified profiles**: a doctor, the village volunteer or the officer confirms the blood group from a lab report, donor card, blood bank record or in person. Nobody can verify their own profile. Changing the blood group clears the verification. Verified donors sort first when distance ties. If you want stricter assurance, limit verification to doctors in `routes/blood.js`.
- **Blood bank connection**: each hospital has a stock table (units per group). A doctor can update their own hospital (matched by the doctor's location) and the officer can update any. A request shows nearby banks with the total of usable units and when staff last updated the figure; figures older than 48 hours are flagged, and hospitals with no figures show as "not tracked". There is no live link to a national blood bank system (for example e-RaktKosh); staff type the numbers in. An integration would write through `setStock()`.
- **Closing the loop**: when the requester marks "We got the blood", donors who accepted are recorded as having donated, which starts their waiting period.
- Officer summary (`GET /api/blood/summary`): donors ready by group, awaiting verification, open requests, low blood bank stock.
- API: `/api/blood/{info,donors/search,donors/pending,donors/:id/verify,banks,banks/:id/stock,summary,requests,requests/:id,requests/:id/respond,requests/:id/fulfil,requests/:id/cancel}` and `/api/patients/:id/blood-donor[/donated]`.
- Tests: `server/test/blood.test.js` (rules, matching, privacy, expiry, stock) and `server/test/blood.api.test.js` (routes and permissions).
- Demo data: seven sample donors (one verified by each kind of verifier, two waiting for verification, one on hold after a recent donation, one pregnant), stock for three hospitals with one stale figure and one untracked, and one open request.

## v7: Smart Hospital & Bed Availability
A **Hospitals** tab (citizen, volunteer on each person, doctor, officer) and a **Referrals** page (doctor, officer, volunteer).

**The rule: no fake live data.** Every bed figure carries where it came from and how old it is, and the server decides the label (`bedStatus()` in `server/services/hospitals.js`), not the screen:

| Label | When |
|---|---|
| **Live** | The hospital's own system sent it through the authenticated feed in the last 30 minutes. Nothing typed in by a person is ever "live". |
| **Reported** | Hospital staff typed it in, up to 6 hours ago (or a feed that went quiet). Shown with its age. |
| **Old figure** | Older than that. Still shown, greyed, with "call to confirm". |
| **Unknown** | No figures. Shown as "no bed information", never as full or empty. |
| **Demo** | Only with `SEED_DEMO_BEDS=1`. Labelled "DEMO figure, not real", never counts as fresh, cannot change a ranking. Off by default. |

**Real data integration.** The officer creates a feed key for a hospital (Hospitals, then Referrals page, "Live data feed"). The hospital's own system (HIS or a small script) posts counts every few minutes:

```
curl -X POST https://YOUR-HOST/api/ingest/beds \
  -H "x-hospital-key: hbk_..." -H "content-type: application/json" \
  -d '{"wards":{"icu":{"total":24,"available":6},"general":{"total":300,"available":41}}}'
```
Optional `as_of` (milliseconds, within the last 24 hours) if the figures are a few minutes old. Only a hash of the key is stored; creating a new key replaces the old one. Wards: emergency, general, icu, nicu, maternity, ventilator. What is **not** done: connecting to a specific state or national bed dashboard, or to ABDM's Health Facility Registry. Those need registration and credentials from the owner of that system. If one offers an API, write a small bridge that posts to the endpoint above (or calls `ingestBeds()`).

**Directory.** Government and private hospitals, nearest first, with filters for type, a bed type needed, and a facility. With a bed filter, hospitals with fresh free beds come first, then unknown or old, then fresh but full. A hospital is never hidden because its data is missing. The facility filter hides hospitals that have not listed facilities and says how many. The built-in four are marked "Sample listing" (government). The officer adds real hospitals, including private ones, with the official details. Facilities, phones and addresses are entered by hospital staff or the officer; nothing is invented.

**Distance and directions.** Straight-line distance with a 1.3 road factor and 40 km/h, labelled as an estimate (no live traffic). "Directions" opens the phone's maps app; the start point is sent only for a real GPS fix. "Call 108" is always on top.

**Referral tracking.** An ASHA worker or doctor refers a person to a hospital (urgency, bed needed, reason). It uses the person's existing hospital-access consent, shares only name, age, village, risk level and the reason, and is refused without consent. Status: sent, seen, accepted or declined (a decline needs a reason), arrived, cancelled, or **no reply** (after 30 min for emergency, 2 h urgent, 1 day routine; the sender is told to phone). The receiving hospital's doctors (matched by the doctor's hospital) and the patient get in-app alerts. If nobody at that hospital uses the app, the sender is told, and can record the hospital's phone answer, which is shown as "not confirmed by the hospital". The officer sees acceptance rate and median reply time per hospital.

Tests: `server/test/hospitals.test.js` (freshness rules, ranking, filters, feed keys, referral flow, expiry, stats) and `server/test/hospitals.api.test.js` (permissions and routes).


## v10: Emergency medical transport coordination
An **Ambulance** tab (citizen, and the volunteer for each person), an **Ambulance desk** (volunteer, officer) and a **Providers** list (officer). It upgrades the SOS: after an SOS (or on its own) the person asks the nearby ambulance providers, and the app tracks the answer.

**What is real**
- **Provider discovery**: `GET /api/transport/providers` ranks providers by distance from the phone's position (or the village), filtered by vehicle (basic, ALS, newborn). Straight-line distance, about 40 km/h, labelled as an estimate. A provider that said "unavailable" in the last 12 hours is listed but not contacted by the app; providers with no phone or webhook are listed (so the family can look for another number) but cannot be asked by the app.
- **Request**: `POST /api/patients/:id/transport` (`urgency` emergency or urgent, `need`, `reason`, optional `dest_hospital_id`, `lat`/`lng`, `contact_phone`). One open request per person. Pickup is the phone GPS, else the last known position under 30 minutes old, else the village centre, and the response says which. A request made within 30 minutes of an SOS is linked to it.
- **Asking providers**: the 3 nearest are asked at the same time, each by its own one-time link (SMS or WhatsApp through the existing `TWILIO_*` keys) and/or a signed webhook (`x-jk-signature` is an HMAC-SHA256 of the body with the provider's secret). The **first to accept wins**, decided by a single database update, and the others are told it was taken. If all say no, or nobody answers within 3 minutes (emergency) or 6 (urgent), the next 3 are asked, up to 3 rounds; after that the status is **No provider accepted** and everyone is told to call 108. Staff can also press "Ask the next providers now".
- **How a provider answers**: (1) taps its link (`/amb/<token>`, no account) to accept or decline, then marks on the way, arrived, patient on board, reached hospital, sharing its phone's position; or (2) its own system posts to `POST /api/ingest/ambulance` with `x-provider-key` (the officer creates the key, only a hash is stored), can send `{"available": true|false}`, and can poll `GET /api/ingest/ambulance/requests`. A crew that accepted can drop out (breakdown): the request goes back to the next providers. Repeat taps and retried webhooks are harmless. Status only moves forward, and a closed request cannot be revived by a late accept.
- **Staff phone answers**: the desk can record "I phoned X, they accepted". It is labelled **by phone** everywhere and is never shown as confirmed by the provider.
- **Emergency contact notifications**: the saved contacts get a message when the request is made, when a provider accepts (name, vehicle, estimated minutes), when the ambulance arrives, when the patient is on the way to hospital, when they reach it, and if nobody accepted. Needs Twilio; without keys nothing is sent and the screens say so.
- **GPS sharing and live tracking**: the family's existing `/track/<token>` page now also shows the ambulance status, provider, estimated minutes and the ambulance's last shared position. It never shows the driver's phone or the reason. A request with no SOS gets its own link.
- **Hospital coordination**: the destination is the nearest hospital that lists emergency care (else the nearest), or the one chosen. When an ASHA worker makes the request and the patient allows hospital access, it also creates a normal **referral** to that hospital. When the patient is on board, and again on arrival, the doctors of that hospital are notified (only if hospital access is allowed). If it is not, the ambulance still goes and nothing is shared.
- **Privacy**: a provider sees first name, age, pickup point and destination. The reason and the contact number appear only to the provider that holds the request. The reason is never put in the webhook or the SMS.
- **Status** for the patient side: Asking providers, Accepted, On the way, Arrived, To hospital, Reached, or Cancelled / No provider accepted / Expired (12 hours). Every step is in the person's health record and the audit log.
- API: `/api/transport/{meta,providers}`, `/api/patients/:id/transport`, `/api/transport`, `/api/transport/:id/{cancel,phone-update,more-providers}`, `/api/transport/admin/providers[/:id[/key]]`, public `/api/ambulance/respond/:token`, provider feed `/api/ingest/ambulance`.

**What is NOT done (be honest in your presentation)**
- **No connection to the 108 emergency service (EMRI/GVK) or any named operator.** That needs an agreement and credentials from the operator. The webhook and the key feed are the two ways a real operator's system could plug in; nobody is plugged in yet.
- The four built-in providers are **sample** entries (one per sample hospital). With demo data on they have fake demo phone numbers; with no Twilio keys the links they would have received are shown on screen ("Demo mode") so you can answer as the provider. In production, replace them with real operators and tick "Verified".
- Auto-SOS does not call an ambulance by itself, on purpose: a false alarm should not send a vehicle.
- Time and distance are estimates with no live traffic. The ambulance's position is only as fresh as the last time the provider's phone or system shared it.
- Not done: offline requests, Telugu text on the new screens (tab names only), payment or fare handling.
- Tests: `server/test/transport.test.js` (18: ranking, availability, status rules, first-accept-wins, escalation, timers, drop-out, permissions, referral and consent, phone answers, family page privacy, key feed, signed webhook, expiry). `npm test` now runs 185; two older tests in `api.test.js` (scheme finder and family members) fail on a clean copy of the project too and are not related to this feature.

## v11: District officer analytics (aggregate only)
An officer-only **District** tab (Admin) with seven views: Villages, Outbreaks, Mother and child, High risk, Medicines, Where to act, Monthly report. It answers from the data the app already holds and never shows an individual.

**How individuals are protected**
- Every view returns counts and rates only. No name, phone, health ID, patient id or per-person list is in any response (a test scans every response for every person's name, health ID and phone, and for those key names). The named worklist stays in each ASHA worker's own app.
- **Small-cell hiding**: a count of 1 to 4 people is hidden (`null`, shown as "hidden"); change the limit with `DISTRICT_MIN_CELL` (never below 1). Zero is shown. If exactly one cell in a column is hidden, the smallest remaining cell is hidden too (complementary suppression) so the district total cannot be subtracted to recover it. A rate is hidden when its numerator or denominator is hidden. A medicine fewer than 5 people take is not named. In the monthly report, "hidden" or "a few" means this.
- **Real people only by default.** The built-in demo people (`sample`) are counted only when the officer ticks "Include the demo people", and the response says so (`meta.includes_sample`).
- Officer role only (`admin`), and every read of `/api/district/*` is written to the hash-chained audit log.
- Honest limit: hiding small numbers lowers the chance of identifying someone, it is not a mathematical guarantee. Someone who already knows most of a small village could still guess. That is why access is role-limited and logged.

**What each view shows**
- **Village health conditions** (`GET /api/district/health`): registered, screened and coverage, risk levels, share with high blood pressure, high sugar, BMI 25+, tobacco, overdue high-risk rechecks. Rates are among screened people who have that reading.
- **Outbreak trends** (`/api/district/outbreaks`): 12 weekly fever counts per village, trend (rising, steady, falling), status from the existing alert/watch rule, symptoms in the last 14 days. Counts come from health-worker reports, so a quiet week can also mean fewer reports.
- **Mother and child** (`/api/district/mch`): active pregnancies, high-risk (age, BP, anaemia, danger signs), anaemic, missed antenatal visit, early registration, deliveries; children under 5, fully immunised at 12 months (BCG, OPV3, Penta3, MR1), children with an overdue vaccine, coverage by vaccine. Uses the app's existing fixed rules.
- **High-risk population** (`/api/district/high-risk`): counts of high or urgent people, overdue rechecks, high-risk pregnancies, children with overdue vaccines, people 60+ never screened, "priority people per 100", and age and sex bands. Each person is counted once in "priority people".
- **Medicine availability** (`/api/district/medicines`): two different things, labelled apart. (1) **Hospital stock** of 12 essential medicines (indicative list, not the state formulary), reported by hospital staff (`PUT /api/district/medicines/:hospitalId`, a doctor for their own hospital or the officer) or by a hospital's own system (`POST /api/ingest/medicines` with the same `x-hospital-key` as the bed feed). Status is out, low (under 7 days at the reported daily use), ok, **old entry** (nobody updated it for 7 days, so it is not trusted) or not reported. (2) **Medicines people hold at home**: how many people per village have 7 days or less of tablets, from what they typed into the app. This is not pharmacy stock.
- **Monthly report** (`/api/district/report`, `.pdf`, `.csv`, `?month=YYYY-MM`): screening, flags, fever cases and alert villages, antenatal and vaccine activity, SOS, ambulance requests (accepted, no provider, median minutes to accept), referrals, medicine shortages now and the top priority villages, by village and for the district. Medicine stock and priorities are as at generation time, not month end.
- **Where to act first** (`/api/district/allocation`): a transparent score out of 100 per village (fever outbreak 20, share at high or urgent risk 20, never screened 15, overdue high-risk rechecks 15, mother and child gaps 15, distance to hospital or no ambulance provider within 20 km 10, stock-outs at the nearest hospital 5), the top reasons with their points, and actions (field team, screening camp, extra ASHA visit days, antenatal and immunisation session, ambulance pre-positioning, resupply). Villages with very few people are marked low data and get no numbers.

**What is NOT done**
- **No staff, vehicle or budget numbers.** The app has no data on staff capacity, vehicles or money, so the recommendations rank villages and name actions, they do not say "send 3 ASHAs". The weights are my judgment, shown in full so the officer can disagree.
- Hospital pharmacy stock is only as good as the last update. It is a manual or feed entry, not a link to a state drug warehouse system.
- Data is what health workers recorded. Villages with weak recording look healthier than they are; low coverage is shown for that reason.
- Fever cases are health-worker case reports, not laboratory-confirmed disease.
- The demo population (`SEED_DEMO_DISTRICT=1`, about 180 invented people, off by default) exists only so the screens have something to show.
- Tests: `server/test/district.test.js` (15: hiding and neighbour hiding, minimum size, access, real versus demo, a scan for names/IDs/phones, exact figures for a constructed village, outbreak status, stock status and who may update it, the hospital key feed, rare medicines, ranking, report PDF/CSV, audit). `npm test` now runs 200; the two older failures (scheme finder, family members) are unrelated and fail on the original project too.

## v12: District dashboard, overview, village view, map, Telugu
Still officer-only and aggregate-only. Three new reads, all built on top of the v11 tables so the small-cell hiding has already been applied across every village before one is picked out (`server/services/districtView.js`):
- **Overview** (`GET /api/district/overview`): headline tiles (registered, screening coverage, high or urgent, priority people, high-risk pregnancies, immunisation, fever cases and trend, hospitals with a stock-out, low tablets at home), alert and watch villages, the five villages to act on first with their top reasons, and district-wide resupply actions.
- **Map** (`GET /api/district/map`): one marker per village (village centre, never a household) coloured by the "where to act" band. A village with only a handful of people registered is drawn grey with no score and no rate.
- **One village** (`GET /api/district/village/:name`, 404 if not in the district): its health, mother and child, high-risk row, 12-week fever chart, score breakdown by factor, reasons and suggested actions. Click any village name in any table to open it.
- District **Outbreaks** tab now has a district weekly fever chart (hidden weeks are left out, not drawn as zero).
- **Telugu**: tab names, headings, table headers and tiles follow the app language (`te`). Sentences written by the server (reasons, suggested actions, report notes) are still English.
- Every call is audited like the other `/api/district/*` reads.
- Tests: `server/test/districtView.test.js` (access, agreement with the v11 tables, a tiny village gets no numbers, no names, IDs or phones).
