# Pilot plan

How to take Clean Lane from a browser demo to a small pilot with real households.
Nothing in this document is built yet unless it says so.

## Where things stand

| Area | Today | Needed for a pilot |
| --- | --- | --- |
| Data | Saved in one browser. Nothing is shared between devices. | One shared database |
| Sign-in | None. Anyone can open any role. | Phone sign-in, one role per person |
| Rules (weights, points, claims) | Tested, in `src/domain/lifecycle.ts`, but run in the browser | The same rules, run on a server |
| Proof | Records are linked by hashes, but the device holder could rewrite the whole chain | Records written only by the server, never edited |
| SMS and support replies | Shown on screen. Nothing is sent. | A real sender and a real person answering |
| Partners, vouchers, audits | Illustrative | Signed agreements, or left out |

`src/domain/lifecycle.ts` has no browser or React code. It takes the current state
and an action, and returns the new state or a refusal. That is what lets a server
reuse it.

## Recommendation: Firebase

Use phone sign-in, Firestore and Cloud Functions.

| | Firebase | Supabase (Postgres) |
| --- | --- | --- |
| Working offline | Built in. It must be switched on for web apps. | We would have to build it |
| Phone sign-in | Built in | Built in, but needs a separate SMS provider |
| Points ledger, reports, audits | Harder. Queries are limited, so reports need an export. | Stronger. SQL, constraints and joins. |
| Fit with this project | Already used for the live demo | New |

Collectors lose signal in stairwells and basements, so working offline decides it.
If brand reporting becomes the main job, export the data to a reporting database
or revisit this choice.

**One design rule follows from this.** A call to a Cloud Function fails without a
signal, but a Firestore write waits on the phone and is sent later. So the collector's
phone writes a *pickup report* as a new document, and a function turns each report
into weights, records and points when it arrives. A report carries its own ID, so
sending it twice counts once.

## What runs on the server

Only the server may:

1. Create or change bookings after they are placed, lots, custody records and points.
2. Release points, after every bag in the booking is weighed at the hub.
3. Seal custody records. The server sets the time, not the phone.
4. Allocate recycled kilograms to a brand claim, in a transaction, so two claims made
   at the same moment cannot use the same kilogram.
5. Redeem vouchers, in a transaction, so points cannot be spent twice.

To make the proof checkable by outsiders, publish the latest hash of the day
somewhere Clean Lane cannot quietly change, such as an email to the partners.

## Roles and access

| Role | Can see | Can do |
| --- | --- | --- |
| Customer | Their own bookings, points and messages | Book, cancel, redeem, ask for help |
| Collector | Their own jobs, with address and phone, until the job is closed | Accept, report a pickup or a failed visit, hand over |
| Hub weigher | Lots handed to the hub, without the doorstep weight | Weigh, sort, dispatch |
| Recycler | Lots sent to them | Record yield and loss |
| Operator | Everything in their area | Assign, retry, resolve reviews, answer customers |
| Brand | Their claims and the lots behind them. No names or street addresses. | Claim recycled material |
| Public | The verify page: neighbourhood, weights, hashes | Nothing |

- **The collector and the hub weigher must be different people.** The server refuses a
  hub weight from the account that collected the bag.
- Staff accounts are created by an operator. Nobody picks their own role.
- The demo already hides names and street addresses from brands and the verify page, but
  only on screen. In the pilot, the server must not send them at all.

## Data and privacy

- **Collect:** name, phone, address, area, and pickup history. Nothing else.
- **Do not collect:** national ID, or photos of people or homes. If a bag photo is needed
  for a dispute, delete it when the dispute closes.
- **Keep custody records free of personal data.** They cannot be edited later, so they
  should hold a customer code instead of a name or address. The demo's records still hold
  names and addresses. Change this before the first real pickup.
- **Retention:** propose deleting phone and address 12 months after the last pickup.
  Confirm the period with a lawyer.
- **Consent wording (draft, English and Bangla needed):** "We use your name, phone and
  address to collect your recyclables and send you updates about them. Brands see the
  weight and the area, never your name or address. You can ask us to delete your details."
- **No demo data in the pilot.** Seeded bookings, "Pilot sample" area totals, illustrative
  sponsors and the demo role switcher must all be off. Use a separate Firebase project.

## Build order

1. **Foundation:** pilot project, sign-in, roles, access rules with tests.
2. **Booking and pickup:** customer app and collector app on shared data, including offline reports.
3. **Hub:** weighing, sorting and dispatch, with points released by the server.
4. **Messages:** SMS for booking confirmed, pickup today and points added. Support inbox for operators.
5. **Recycler and brand:** only once a recycler has agreed to report yields.

Steps 1 to 4 are enough to start. Step 5 can follow during the pilot.

Using Firestore also means moving from Firebase 12 to 13, which needs Node 24 on CI and
Netlify. `npm audit` lists four advisories in Firebase 12's Firestore part, which the demo
does not ship.

## Rollout

- **Where:** one area and a few buildings with a caretaker or committee who agrees to help.
- **First week:** staff and friends only, with real bags.
- **Then:** open to the agreed buildings. Do not add an area until the measures hold.

| Measure | Why it matters |
| --- | --- |
| Pickups completed in the promised window | The basic promise |
| Households that book a second time | Whether people want this |
| Bags where the doorstep and hub weights differ by more than 5% | Whether the numbers can be trusted |
| Time from pickup to points | Whether the reward feels real |
| Usable share after sorting | Whether households sort well |
| Cost per kilogram collected | Whether it can pay for itself |

Agree a target for each measure before the start. They are not set here because there is
no real data to base them on.

**Stop rule.** Pause new bookings and fix the cause if any of these happen: customer details
are exposed, points or claims are found to be wrong in the ledger, a collector is hurt or
unpaid, or bags are left uncollected for more than two days.

## Remaining app work, in order

1. Bangla on the hub, recycler, operator, traceability and evidence screens.
2. Installable app with an icon, which opens without a signal.
3. Security headers on the site.
4. The live pitch demo:
   - Audience names go straight to the big screen. Add a way to hide one.
   - Two phones acting on one booking overwrite each other. Use a transaction.
   - Switching to offline backup starts from an empty map. Carry the bookings over.
   - Anyone with the room code can rewrite a sealed record. Make records add-only.

## What only you can provide

- [ ] A Firebase project with billing switched on, and a named owner
- [ ] An SMS provider that can deliver in Bangladesh, and approval for the sender name
- [ ] Legal advice on personal data, consent and retention
- [ ] Legal advice on whether the claims meet EPR rules, and what an auditor must sign
- [ ] A hub with a certified scale, and a recycler willing to report yields
- [ ] Written permission before any real brand is shown as a partner
- [ ] A support phone number, and a person to answer it
- [ ] A decision on who pays collectors, how much, and when

## Costs

All to be quoted. None are estimated here.

| Item | Status |
| --- | --- |
| Firebase usage, including sign-in messages to Bangladesh numbers | To be quoted |
| SMS per message, and sender approval | To be quoted |
| Collector pay, transport and bags | To be quoted |
| Hub space and scale certification | To be quoted |
| Vouchers | To be quoted |
| Legal advice | To be quoted |
