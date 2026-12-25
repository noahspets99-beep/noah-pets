# Firebase to Supabase migration verification

## Release status

The source and destination matched at the migration snapshot. Production traffic still uses the existing Vercel release. Use the cutover procedure below before sending traffic to this checkout. The Firebase project is `noahpets`. Firebase Authentication remains the identity provider. Vercel serves the SPA and Express API.

## Source and destination

A read-only Firestore traversal used a single read time, paginated collection discovery, and included missing parent documents when discovering nested collections. It found 15 populated collections and zero nested collections. The rules also declare subcategories, productVariants, adminUsers, customers, users, addresses, cart, wishlist and orderItems. None had source documents at this snapshot. Check again at cutover.

| Collection | CSV | Firestore | Supabase |
| --- | ---: | ---: | ---: |
| adminNotifications | 17 | 17 | 17 |
| banners | 4 | 4 | 4 |
| blogPosts | 7 | 7 | 7 |
| brands | 2 | 2 | 2 |
| categories | 9 | 9 | 9 |
| coupons | 3 | 3 | 3 |
| homepageSections | 20 | 20 | 20 |
| orders | 25 | 25 | 25 |
| payments | 9 | 9 | 9 |
| products | 445 | 445 | 445 |
| reviews | 3 | 3 | 3 |
| seoSettings | 1 | 1 | 1 |
| shippingSettings | 1 | 1 | 1 |
| storeSettings | 1 | 1 | 1 |
| taxSettings | 1 | 1 | 1 |
| **Total** | **548** | **548** | **548** |

The importer compared source cells and identifiers and rehearsed a second import in local PostgreSQL. Promotion independently compared the typed live documents with the CSV export format, then checked complete JSON payload equality against Supabase. This preserves numeric-looking strings, object and array values, absent fields, nulls, variants, image URLs, Firebase UIDs and Razorpay references. Seven order-access hashes were compared separately. Images remain at their original URLs.

Order totals sum to **₹50,762**. The nine payment records sum to **₹24,245**, or **2,424,500 paise**. Every payment matched an exported order and its amount. Eleven orders are marked paid. Two lack a payment record in the source. Two product category references have no corresponding category document. The import retained these records exactly. Reconcile the two paid orders against the merchant ledger before relying on payment counts. No financial transaction or refund was initiated.

## Schema, permissions and authentication

- `noah_import.documents` is a private snapshot keyed by collection and original text ID. It retains the CSV cells alongside a preliminary typed payload. The live Firebase snapshot supplies the authoritative types during promotion.
- `public.noah_records` uses a composite primary key and a JSONB document payload. Numbers in JSONB use PostgreSQL numeric semantics. Payment rows reference their original orders through a deferred foreign key. Checks enforce the rupee/paise relationship. Indexes cover customer order lookup, provider identifiers, coupon codes and timestamp ordering.
- `public.noah_storefront` projects allowed fields and published rows. `noah_storefront_snapshot` batches public data. The browser fetches article bodies separately. Private raw rows have RLS. Firebase issuer, audience and text subject determine identity. Customers can read their own orders and request a conditional cancellation. Admin operations require a server-issued claim or a protected UID. Generic browser writes to payments and financial order fields are denied.
- `noah_private` protects admin UIDs, guest access hashes, checkout request fingerprints and inventory holds. Orders and payments use trusted backend transactions. `noah_changes` contains revision markers. Only the marker table is added to the Realtime publication. Customer subscriptions use their own UID marker.
- Firebase Admin SDK backfilled the authenticated role on 54 existing users and preserved existing claims. A new user receives the role through the authenticated Vercel endpoint when first accessing private data. The client waits for Firebase initialization and refreshes its ID token after issuance. Real Firebase tokens passed the configured third-party integration. [Supabase Firebase integration](https://supabase.com/docs/guides/auth/third-party/firebase-auth)
- The published browser key is public by design. The session pooler password stays server-side. The PostgreSQL client checks both the server certificate and hostname against the Supabase CA. [Supabase SSL configuration](https://supabase.com/docs/guides/platform/ssl-enforcement)

## Checkout and Razorpay

The API reads the requested product IDs, coupon and shipping/tax settings in one SQL statement. Checkout keys protect retries. The checkout flow places a 30-minute inventory hold before starting a gateway order. Payment processing locks the order and product rows, verifies the stored Razorpay order and amount, and commits payment, inventory and order changes together. Repeated callbacks return the existing result. A late successful payment that cannot be fulfilled creates an inventory exception and admin notification for reconciliation. The gateway URLs and signature mechanisms remain in place.

## Tests executed

| Area | Result |
| --- | --- |
| CSV import, local rerun, live source comparison and hosted destination comparison | Passed for all 548 records |
| Existing automated tests | All seven test files passed |
| Firebase email/password registration and login | Passed with isolated test accounts |
| Claim issuance and third-party JWT verification | Passed against Firebase and Supabase |
| Password reset | Trusted reset-link generation passed. Email delivery and password redemption were not tested |
| PostgreSQL RLS and grants | Owner isolation, cross-project denial, restricted schemas, conditional cancellation and protected payment fields passed |
| Admin database operations | Create, nested merge, patch and delete passed across 15 collection types in a rolled-back transaction. Atomic stock adjustment and payment constraints passed |
| Checkout and payment | Real database, mocked gateway. Authoritative price, retry of order creation, blocked competing checkout, failed payment, invalid checkout and webhook signatures, and concurrent duplicate callbacks passed |
| Storefront browser | Local Chrome at 1440×900 and 390×844 opened home, shop, search, offers, blog, cart, empty checkout, orders, wishlist, account and admin login without JavaScript exceptions. Images and fonts were suppressed for route checks. This is not a visual parity audit |
| Production build | Vite production build passed. Vite reported a chunk over its recommended 500 kB threshold |
| Type check | No standalone type-check script exists |

Tests used isolated Firebase identities and synthetic checkout IDs. The integration test removes its test records and accounts. The policy suite rolls back its entire transaction. No deployed customer record was used as a write fixture. No live Razorpay credentials were needed by either suite.

## Requests and costs

The original homepage provider issued 12 logical Firestore reads per cold load. Browser inspection saw one successful storefront RPC on a cold homepage at each tested viewport. The storefront caches public results for 24 hours, validates the revision on a warm start and subscribes to a public change marker. Search already debounces input. Checkout always reads the database. Each backend instance reuses a TLS pool capped at two connections.

One hosted snapshot response measured 685,942 decoded bytes for 445 products and public content. The observed request took 1.30 s from this workstation. A warm-cache PostgreSQL EXPLAIN ANALYZE measured 94.36 ms. These are individual observations. No matching Firestore wire-size or latency benchmark was collected. The current shared catalogue context still needs a complete summary list for search, cart validation and category counts. The first request does not meet a 24-product network-page target. Admin list reads are bounded per request but some screens still load all pages and aggregate locally. The current database measured about 15.3 MB including Supabase-managed schemas.

The Free plan lists 500 MB of database space per project, 5 GB of egress, 50,000 monthly active third-party users, two million Realtime messages and 200 peak Realtime connections. Monitor actual compressed egress, database growth and peak connected shoppers. Review usage before sustained traffic approaches any quota. Firebase handles identity and leaves database reads to Supabase after cutover. No new Firebase Function or paid service was activated. [Supabase plan quotas](https://supabase.com/docs/guides/platform/billing-on-supabase)

## Reproduction and deployment

1. Install root dependencies with `npm ci` and isolated migration dependencies with `npm ci --prefix scripts/database`. Keep source CSVs in the ignored local migration directory. Preserve an access-controlled copy of the original exports and typed snapshot. The staged index removals preserve local files. Previous Git history still contains the CSVs.
2. Set the browser Supabase URL and publishable key in Vercel. Set the TLS session-pooler DATABASE_URL and existing Firebase Admin credentials only as server environment variables. Preserve the existing Firebase public configuration, Razorpay secrets, webhook URL, custom domain and API rewrites. Rotate the database password shared in the conversation before release. Update the ignored local file and Vercel together.
3. From the repo root run `node scripts/database/import.mjs --local`, then `node scripts/database/import.mjs --supabase`. The hosted importer aborts on divergence. Run `node scripts/database/snapshot.mjs` with the authorized Firebase CLI session, then `node scripts/database/promote.mjs source-<timestamp>.json`. The private snapshot filename is printed by the reader. The promotion transaction aborts on new collections, changed source documents or differing destination rows. Keep the Firebase project configured in Supabase Authentication.
4. Run `node scripts/database/claims.mjs` for any accounts added since backfill. Run `node scripts/database/verify-policies.mjs`, `node scripts/database/verify.mjs`, `node --test scripts/*.test.mjs`, `npm run lint` and `npm run build`. For local browser testing run the Vite server and the existing payment API. Test any gateway interaction with test mode or the supplied mock suite.
5. Before cutover, schedule a write pause covering checkout, administrative edits and old clients. Drain or queue gateway callbacks so none can be lost. Capture a fresh consistent Firestore snapshot and compare each path and value against the verified baseline. Reconcile added, changed and deleted records, including already-created Razorpay orders. Review destructive changes separately. Recheck counts, amounts, inventory and provider IDs before promoting a Vercel release. The import guard intentionally rejects an unreviewed delta.
6. After approval, deploy using the existing Vercel project. Test the SPA, the existing domain, the Firebase sign-in flow, one public catalogue read, an authorized admin read, and signed webhook delivery. Observe errors and reconciliation alerts before reopening checkout. No production deployment was performed during this migration.

## Rollback

Before the first Supabase business write, the previous Vercel release and Firestore remain available. After writes have started, pause checkout/admin writes, retain pending gateway callbacks and take a fresh Supabase backup. Reconcile every new payment, order, stock adjustment and admin change against the last source snapshot before routing writes back. Reverting the Vercel release alone after new orders arrive risks divergent ledgers. Restore traffic only after the callback queue and both ledgers agree. Obtain approval before any destructive restore or production change.

## Files and limitations

The query inventory records direct calls and module reachability. The migration scripts and SQL implement import, promotion, authentication and repeatable tests. The server database, pricing, orders, admin authorization and export modules replace Firestore operations. The former disabled Functions modules forward to the Vercel implementation. The frontend database module handles Firebase tokens, Data API reads, transactional write RPCs and scoped Realtime. The context and cache changes preserve existing component-facing shapes. Existing image-upload code references Firebase Storage in the admin product form. The migration did not add storage or change image URLs.

Existing customer/admin passwords, Google sign-in, full password-reset delivery, every UI control and a production deployment have not been verified. The source has no customer review-submission form. Admin moderation and published review reads are present. A provider-side payment test and write-frozen final synchronization remain release checks. The Firestore source and Vercel production deployment were left intact.
