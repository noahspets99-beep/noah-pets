# Pre-migration source inventory

185 JavaScript and JSX files parsed. This static call-site inventory includes SDK calls, repository consumers and transaction internals. Multiple rows can describe one logical operation. Dynamic REST requests and runtime behavior require separate review.

| File and line | Enclosing binding | Call | Arguments (abbreviated) |
| --- | --- | --- | --- |
| src/context/AdminStore.jsx:439 | publishCatalogChanges | getDocument | 'storeSettings', 'default' |
| src/context/AdminStore.jsx:450 | publishCatalogChanges | upsertDocument | 'storeSettings', 'default', { catalogRevision: Date.now(), catalogUpdatedAt: at, catalogChanges: [...prev.filter((chan |
| src/context/AdminStore.jsx:480 | ensureOrderNotifications | upsertDocument | 'adminNotifications', id, stripUndefined({ id, type: 'order', orderId: String(order.id), title: 'New order', message |
| src/context/AdminStore.jsx:594 | loadStaticCollections | listCollection | 'products' |
| src/context/AdminStore.jsx:595 | loadStaticCollections | listCollection | 'categories' |
| src/context/AdminStore.jsx:596 | loadStaticCollections | listCollection | 'coupons' |
| src/context/AdminStore.jsx:597 | loadStaticCollections | listCollection | 'customers' |
| src/context/AdminStore.jsx:598 | loadStaticCollections | listCollection | 'reviews' |
| src/context/AdminStore.jsx:599 | loadStaticCollections | listCollection | 'banners' |
| src/context/AdminStore.jsx:600 | loadStaticCollections | getDocument | 'taxSettings', 'default' |
| src/context/AdminStore.jsx:601 | loadStaticCollections | getDocument | 'shippingSettings', 'default' |
| src/context/AdminStore.jsx:602 | loadStaticCollections | listCollection | 'blogPosts' |
| src/context/AdminStore.jsx:603 | loadStaticCollections | getDocument | 'seoSettings', 'default' |
| src/context/AdminStore.jsx:604 | loadStaticCollections | listCollection | 'homepageSections' |
| src/context/AdminStore.jsx:605 | loadStaticCollections | getDocument | 'storeSettings', 'default' |
| src/context/AdminStore.jsx:606 | loadStaticCollections | listCollection | 'brands' |
| src/context/AdminStore.jsx:720 | loadStaticCollections | upsertDocument | 'homepageSections', s.id, stripUndefined({ key: s.key, title: s.title, enabled: s.enabled !== false, sortOrder: Numb |
| src/context/AdminStore.jsx:794 | loadStaticCollections | subscribeCollection | 'adminNotifications', [fsQuery.orderBy('createdAt', 'desc'), fsQuery.limit(40)], { onData: (rows) => { if (cancelled) return const list = (rows \|\| []) .map((n) => ({ ...n, |
| src/context/AdminStore.jsx:827 | loadStaticCollections | subscribeCollection | 'orders', [], { onData: (rows) => { if (cancelled) return const normalized = (rows \|\| []) .map(normalize |
| src/context/AdminStore.jsx:918 | markNotificationRead | patchDocument | 'adminNotifications', id, { read: true } |
| src/context/AdminStore.jsx:931 | markAllNotificationsRead | patchDocument | 'adminNotifications', n.id, { read: true } |
| src/context/AdminStore.jsx:963 | createProduct | upsertDocument | 'products', product.id, stripUndefined(product) |
| src/context/AdminStore.jsx:996 | updateProduct | upsertDocument | 'products', id, stripUndefined(patch) |
| src/context/AdminStore.jsx:1010 | deleteProduct | removeDocument | 'products', id |
| src/context/AdminStore.jsx:1028 | bulkUpdateProducts | upsertDocument | 'products', id, stripUndefined(next) |
| src/context/AdminStore.jsx:1043 | bulkDeleteProducts | removeDocument | 'products', id |
| src/context/AdminStore.jsx:1074 | duplicateProduct | upsertDocument | 'products', copy.id, stripUndefined(copy) |
| src/context/AdminStore.jsx:1092 | adjustStock | upsertDocument | 'products', productId, patch |
| src/context/AdminStore.jsx:1111 | createCoupon | upsertDocument | 'coupons', coupon.id, stripUndefined(coupon) |
| src/context/AdminStore.jsx:1129 | updateCoupon | upsertDocument | 'coupons', id, stripUndefined(patch) |
| src/context/AdminStore.jsx:1141 | deleteCoupon | upsertDocument | 'coupons', id, { status: 'Expired', active: false, updatedAt: new Date().toISOString(), } |
| src/context/AdminStore.jsx:1165 | createCategory | upsertDocument | 'categories', category.id, stripUndefined(category) |
| src/context/AdminStore.jsx:1177 | updateCategory | upsertDocument | 'categories', id, stripUndefined(patch) |
| src/context/AdminStore.jsx:1190 | deleteCategory | removeDocument | 'categories', id |
| src/context/AdminStore.jsx:1216 | updateOrderStatus | patchDocument | 'orders', id, patch |
| src/context/AdminStore.jsx:1253 | updateOrderPets | patchDocument | 'orders', id, patch |
| src/context/AdminStore.jsx:1269 | updateReviewStatus | patchDocument | 'reviews', id, { status } |
| src/context/AdminStore.jsx:1303 | createReview | upsertDocument | 'reviews', id, stripUndefined(review) |
| src/context/AdminStore.jsx:1325 | updateReview | upsertDocument | 'reviews', id, stripUndefined(patch) |
| src/context/AdminStore.jsx:1343 | deleteReview | removeDocument | 'reviews', id |
| src/context/AdminStore.jsx:1369 | createBrand | upsertDocument | 'brands', id, stripUndefined(brand) |
| src/context/AdminStore.jsx:1401 | updateBrand | upsertDocument | 'brands', id, stripUndefined(patch) |
| src/context/AdminStore.jsx:1421 | deleteBrand | removeDocument | 'brands', id |
| src/context/AdminStore.jsx:1446 | createBanner | upsertDocument | 'banners', banner.id, stripUndefined(banner) |
| src/context/AdminStore.jsx:1467 | updateBanner | upsertDocument | 'banners', id, stripUndefined(patch) |
| src/context/AdminStore.jsx:1480 | deleteBanner | removeDocument | 'banners', id |
| src/context/AdminStore.jsx:1500 | saveSettings | upsertDocument | 'storeSettings', 'default', stripUndefined(next) |
| src/context/AdminStore.jsx:1503 | saveSettings | upsertDocument | 'taxSettings', 'default', stripUndefined({ defaultRate: taxPercent, updatedAt: new Date().toISOString(), }) |
| src/context/AdminStore.jsx:1526 | saveSettings | upsertDocument | 'shippingSettings', 'default', stripUndefined(shipPatch) |
| src/context/AdminStore.jsx:1558 | persistHomepageSection | upsertDocument | 'homepageSections', section.id, stripUndefined({ key: section.key, title: section.title, enabled: section.enabled !== fals |
| src/context/AdminStore.jsx:1636 | saveSeoSettings | upsertDocument | 'seoSettings', 'default', stripUndefined(next) |
| src/context/AdminStore.jsx:1662 | saveShippingSettings | upsertDocument | 'shippingSettings', 'default', stripUndefined(next) |
| src/context/AdminStore.jsx:1664 | saveShippingSettings | upsertDocument | 'storeSettings', 'default', stripUndefined({ deliveryFee: next.standardShippingFee, freeDeliveryThreshold: next.freeSh |
| src/context/AdminStore.jsx:1694 | saveTaxSettings | upsertDocument | 'taxSettings', 'default', stripUndefined(next) |
| src/context/AdminStore.jsx:1695 | saveTaxSettings | upsertDocument | 'storeSettings', 'default', stripUndefined({ taxPercent: next.defaultRate, updatedAt: next.updatedAt, }) |
| src/context/AdminStore.jsx:1728 | createBlogPost | upsertDocument | 'blogPosts', id, stripUndefined(post) |
| src/context/AdminStore.jsx:1760 | updateBlogPost | upsertDocument | 'blogPosts', id, stripUndefined(next) |
| src/context/AdminStore.jsx:1771 | deleteBlogPost | removeDocument | 'blogPosts', id |
| src/context/CatalogProvider.jsx:185 | applyChange | getDocument | 'products', id |
| src/context/CatalogProvider.jsx:204 | unsub | subscribeDocument | 'storeSettings', 'default', { onData: (doc) => { if (cancelled) return const changes = Array.isArray(doc?.catalogChang |
| src/context/ShopContext.jsx:142 | syncOrders | listCollection | 'orders', [ fsQuery.where('customerId', '==', user.uid), ] |
| src/context/ShopContext.jsx:433 | refreshQuotedCart | getDocument | 'products', id |
| src/context/ShopContext.jsx:602 | cancelOrder | patchDocument | 'orders', orderId, patch |
| src/services/cache/publicStorefront.js:106 | fetchStorefront | listCollection | 'products' |
| src/services/cache/publicStorefront.js:107 | fetchStorefront | listCollection | 'categories' |
| src/services/cache/publicStorefront.js:108 | fetchStorefront | listCollection | 'coupons' |
| src/services/cache/publicStorefront.js:110 | fetchStorefront | listCollection | 'banners', [fsQuery.where('active', '==', true)] |
| src/services/cache/publicStorefront.js:113 | fetchStorefront | listCollection | 'blogPosts', [fsQuery.where('status', '==', 'Published')] |
| src/services/cache/publicStorefront.js:115 | fetchStorefront | listCollection | 'homepageSections' |
| src/services/cache/publicStorefront.js:117 | fetchStorefront | listCollection | 'reviews', [fsQuery.where('status', '==', 'Approved')] |
| src/services/cache/publicStorefront.js:120 | fetchStorefront | listCollection | 'brands', [fsQuery.where('active', '==', true)] |
| src/services/cache/publicStorefront.js:122 | fetchStorefront | getDocument | 'seoSettings', 'default' |
| src/services/cache/publicStorefront.js:123 | fetchStorefront | getDocument | 'shippingSettings', 'default' |
| src/services/cache/publicStorefront.js:124 | fetchStorefront | getDocument | 'taxSettings', 'default' |
| src/services/cache/publicStorefront.js:125 | fetchStorefront | getDocument | 'storeSettings', 'default' |
| src/services/cache/publicStorefront.js:230 | loadPublicCoupons | listCollection | 'coupons' |
| src/services/cache/publicStorefront.js:271 | watchCatalogFreshness | listCollection | 'products', [ fsQuery.orderBy('updatedAt', 'desc'), fsQuery.limit(1), ] |
| src/services/firestore/repository.js:41 | listCollection | getDocs | q |
| src/services/firestore/repository.js:62 | subscribeCollection | onSnapshot | q, (snap) => { onData?.(snap.docs.map((d) => ({ id: d.id, ...d.data() }))) }, (err) => { console.error(`subscribeCollection(${name})`, err?.code \|\| err?.message \|\| err) |
| src/services/firestore/repository.js:83 | getDocument | getDoc | doc(db, name, id) |
| src/services/firestore/repository.js:92 | upsertDocument | setDoc | doc(db, name, id), data, { merge: true } |
| src/services/firestore/repository.js:100 | patchDocument | updateDoc | doc(db, name, id), data |
| src/services/firestore/repository.js:108 | removeDocument | deleteDoc | doc(db, name, id) |
| src/services/firestore/repository.js:118 | subscribeDocument | onSnapshot | doc(db, name, id), (snap) => { onData?.(snap.exists() ? { id: snap.id, ...snap.data() } : null) }, (err) => { console.error(`subscribeDocument(${name}/${id})`, err?.code \|\| err?.message \|\|  |
| src/services/firestoreExportService.js:229 | listParentDocumentIds | getDocs | query(colRef, ...constraints) |
| src/services/firestoreExportService.js:315 | probeConcreteCollectionClient | getCountFromServer | colRef |
| src/services/firestoreExportService.js:328 | probeConcreteCollectionClient | getDocs | query(colRef, limit(1)) |
| src/services/firestoreExportService.js:703 | exportSingleCollection | getDocs | query(colRef, ...constraints) |
| server/adminAuth.js:36 | requireAdmin | get |  |
| server/adminAuth.js:36 | requireAdmin | collection | 'adminUsers' |
| server/firestoreExport.js:279 | registerFirestoreExportRoutes | listCollections |  |
| server/firestoreExport.js:293 | entry | get | info.hierarchyKey |
| server/firestoreExport.js:308 | ensureGroupEntry | set | info.hierarchyKey, entry |
| server/firestoreExport.js:323 | colRef | collection | concretePath |
| server/firestoreExport.js:328 | registerFirestoreExportRoutes | get |  |
| server/firestoreExport.js:341 | registerFirestoreExportRoutes | listDocuments |  |
| server/firestoreExport.js:350 | registerFirestoreExportRoutes | get |  |
| server/firestoreExport.js:401 | registerFirestoreExportRoutes | listCollections |  |
| server/firestoreExport.js:454 | colRef | collection | collectionPath |
| server/firestoreExport.js:460 | registerFirestoreExportRoutes | get |  |
| server/firestoreExport.js:481 | registerFirestoreExportRoutes | listDocuments |  |
| server/firestoreExport.js:494 | registerFirestoreExportRoutes | listCollections |  |
| server/orders.js:268 | createPendingOrder | set | orderId, order |
| server/orders.js:280 | createPendingOrder | set | omitUndefined(forPersist(order)) |
| server/orders.js:280 | createPendingOrder | collection | 'orders' |
| server/orders.js:282 | createPendingOrder | set | orderId, order |
| server/orders.js:340 | persistPaidOrder | set | payload, { merge: true } |
| server/orders.js:340 | persistPaidOrder | collection | 'orders' |
| server/orders.js:363 | persistPaidOrder | writeFirestoreDocument | { collectionName: 'orders', documentId: orderId, data: doc, idToken, } |
| server/orders.js:377 | getOrder | get | id |
| server/orders.js:380 | getOrder | get |  |
| server/orders.js:380 | getOrder | collection | 'orders' |
| server/orders.js:396 | getOrderByRazorpayOrderId | get |  |
| server/orders.js:396 | getOrderByRazorpayOrderId | collection | 'orders' |
| server/orders.js:425 | current | get | id |
| server/orders.js:428 | updateOrder | set | id, next |
| server/orders.js:431 | updateOrder | set | { ...patch, updatedAt }, { merge: true } |
| server/orders.js:431 | updateOrder | collection | 'orders' |
| server/orders.js:442 | updateOrder | set | { ...patch, updatedAt }, { merge: true } |
| server/orders.js:442 | updateOrder | collection | 'orders' |
| server/orders.js:459 | order | get | orderId |
| server/orders.js:492 | existingOrderId | get | razorpayPaymentId |
| server/orders.js:496 | markOrderPaid | get | existingOrderId |
| server/orders.js:527 | markOrderPaid | set | orderId, next |
| server/orders.js:528 | markOrderPaid | set | razorpayPaymentId, orderId |
| server/orders.js:544 | markOrderPaid | runTransaction | async (tx) => { const ref = db.collection('orders').doc(String(orderId)) const snap = awai |
| server/orders.js:545 | ref | collection | 'orders' |
| server/orders.js:546 | markOrderPaid | get | ref |
| server/orders.js:552 | payRef | collection | 'payments' |
| server/orders.js:553 | markOrderPaid | get | payRef |
| server/orders.js:603 | markOrderPaid | set | ref, patch, { merge: true } |
| server/orders.js:604 | markOrderPaid | set | payRef, { internalOrderId: orderId, razorpayOrderId: razorpayOrderId \|\| order.razorpayOrderId, raz |
| server/orders.js:654 | applyInventoryDeduction | set | id, [] |
| server/orders.js:655 | applyInventoryDeduction | get | id |
| server/orders.js:664 | ref | collection | 'products' |
| server/orders.js:665 | applyInventoryDeduction | get | ref |
| server/orders.js:682 | lines | get | id |
| server/orders.js:725 | applyInventoryDeduction | set | ref, patch, { merge: true } |
| server/pricing.js:85 | cached | get | productId |
| server/pricing.js:101 | fetchPublicProduct | set | productId, { at: Date.now(), data } |
| server/pricing.js:152 | lookupCouponDoc | get |  |
| server/pricing.js:152 | lookupCouponDoc | collection | 'coupons' |
| server/pricing.js:210 | resolveShippingSettings | get |  |
| server/pricing.js:210 | resolveShippingSettings | collection | 'shippingSettings' |
| server/pricing.js:244 | resolveTaxRate | get |  |
| server/pricing.js:244 | resolveTaxRate | collection | 'taxSettings' |
| server/pricing.js:282 | resolveLineItem | get |  |
| server/pricing.js:282 | resolveLineItem | collection | 'products' |
| functions/src/orders.js:242 | createPendingOrder | set | orderId, order |
| functions/src/orders.js:254 | createPendingOrder | set | omitUndefined(forPersist(order)) |
| functions/src/orders.js:254 | createPendingOrder | collection | 'orders' |
| functions/src/orders.js:256 | createPendingOrder | set | orderId, order |
| functions/src/orders.js:314 | persistPaidOrder | set | payload, { merge: true } |
| functions/src/orders.js:314 | persistPaidOrder | collection | 'orders' |
| functions/src/orders.js:336 | persistPaidOrder | writeFirestoreDocument | { collectionName: 'orders', documentId: orderId, data: doc, idToken, } |
| functions/src/orders.js:350 | getOrder | get | id |
| functions/src/orders.js:353 | getOrder | get |  |
| functions/src/orders.js:353 | getOrder | collection | 'orders' |
| functions/src/orders.js:369 | getOrderByRazorpayOrderId | get |  |
| functions/src/orders.js:369 | getOrderByRazorpayOrderId | collection | 'orders' |
| functions/src/orders.js:398 | current | get | id |
| functions/src/orders.js:401 | updateOrder | set | id, next |
| functions/src/orders.js:404 | updateOrder | set | { ...patch, updatedAt }, { merge: true } |
| functions/src/orders.js:404 | updateOrder | collection | 'orders' |
| functions/src/orders.js:415 | updateOrder | set | { ...patch, updatedAt }, { merge: true } |
| functions/src/orders.js:415 | updateOrder | collection | 'orders' |
| functions/src/orders.js:432 | order | get | orderId |
| functions/src/orders.js:465 | existingOrderId | get | razorpayPaymentId |
| functions/src/orders.js:469 | markOrderPaid | get | existingOrderId |
| functions/src/orders.js:504 | markOrderPaid | set | orderId, next |
| functions/src/orders.js:505 | markOrderPaid | set | razorpayPaymentId, orderId |
| functions/src/orders.js:521 | markOrderPaid | runTransaction | async (tx) => { const ref = db.collection('orders').doc(String(orderId)) const snap = awai |
| functions/src/orders.js:522 | ref | collection | 'orders' |
| functions/src/orders.js:523 | markOrderPaid | get | ref |
| functions/src/orders.js:529 | payRef | collection | 'payments' |
| functions/src/orders.js:530 | markOrderPaid | get | payRef |
| functions/src/orders.js:579 | markOrderPaid | set | ref, patch, { merge: true } |
| functions/src/orders.js:580 | markOrderPaid | set | payRef, { internalOrderId: orderId, razorpayOrderId: razorpayOrderId \|\| order.razorpayOrderId, raz |
| functions/src/pricing.js:79 | cached | get | productId |
| functions/src/pricing.js:95 | fetchPublicProduct | set | productId, { at: Date.now(), data } |
| functions/src/pricing.js:146 | lookupCouponDoc | get |  |
| functions/src/pricing.js:146 | lookupCouponDoc | collection | 'coupons' |
| functions/src/pricing.js:179 | resolveLineItem | get |  |
| functions/src/pricing.js:179 | resolveLineItem | collection | 'products' |
| functions/src/pricing.js:305 | resolveShippingSettings | get |  |
| functions/src/pricing.js:305 | resolveShippingSettings | collection | 'shippingSettings' |
| functions/src/pricing.js:335 | resolveTaxRate | get |  |
| functions/src/pricing.js:335 | resolveTaxRate | collection | 'taxSettings' |

## Import reachability

- api/index.js ? indirect dependency
- functions/index.js ? no matched static dependency
- functions/local-server.js ? no matched static dependency
- functions/src/app.js ? indirect dependency
- functions/src/firestoreRest.js ? no matched static dependency
- functions/src/orders.js ? matched call
- functions/src/pricing.js ? matched call
- functions/src/razorpayClient.js ? no matched static dependency
- functions/src/util.js ? no matched static dependency
- scripts/cache-policy.test.mjs ? no matched static dependency
- scripts/coupon-discount.test.mjs ? no matched static dependency
- scripts/firestore-export.test.mjs ? indirect dependency
- scripts/generate-sitemap.js ? no matched static dependency
- scripts/order-whatsapp.test.mjs ? no matched static dependency
- scripts/pet-category.test.mjs ? no matched static dependency
- scripts/shipping-fee.test.mjs ? no matched static dependency
- scripts/stock-availability.test.mjs ? no matched static dependency
- server/adminAuth.js ? matched call
- server/createApp.js ? indirect dependency
- server/firestoreExport.js ? matched call
- server/firestoreRest.js ? no matched static dependency
- server/local-server.js ? no matched static dependency
- server/orders.js ? matched call
- server/pricing.js ? matched call
- server/razorpayClient.js ? no matched static dependency
- server/util.js ? no matched static dependency
- src/App.jsx ? indirect dependency
- src/admin/components/ActionMenu.jsx ? no matched static dependency
- src/admin/components/AdminLayout.jsx ? indirect dependency
- src/admin/components/AdminSidebar.jsx ? no matched static dependency
- src/admin/components/AdminToastStack.jsx ? indirect dependency
- src/admin/components/AdminTopbar.jsx ? no matched static dependency
- src/admin/components/Charts.jsx ? no matched static dependency
- src/admin/components/EmptyState.jsx ? no matched static dependency
- src/admin/components/Modal.jsx ? no matched static dependency
- src/admin/components/PageHeader.jsx ? no matched static dependency
- src/admin/components/Pagination.jsx ? no matched static dependency
- src/admin/components/ProductForm.jsx ? indirect dependency
- src/admin/components/Skeleton.jsx ? no matched static dependency
- src/admin/components/StatusBadge.jsx ? no matched static dependency
- src/admin/printOrder.js ? no matched static dependency
- src/admin/productConstants.js ? no matched static dependency
- src/admin/utils.js ? no matched static dependency
- src/components/AccessoriesSection.jsx ? indirect dependency
- src/components/BestSellers.jsx ? indirect dependency
- src/components/BottomNav.jsx ? no matched static dependency
- src/components/BrandMark.jsx ? no matched static dependency
- src/components/BrandsSection.jsx ? indirect dependency
- src/components/CareTipsSection.jsx ? indirect dependency
- src/components/CartDrawer.jsx ? no matched static dependency
- src/components/DealsSection.jsx ? indirect dependency
- src/components/DeferUntilVisible.jsx ? no matched static dependency
- src/components/DeliveryTNSection.jsx ? indirect dependency
- src/components/FaqSection.jsx ? no matched static dependency
- src/components/FeaturedProducts.jsx ? indirect dependency
- src/components/FoodSection.jsx ? indirect dependency
- src/components/Footer.jsx ? indirect dependency
- src/components/Header.jsx ? indirect dependency
- src/components/HeroSection.jsx ? indirect dependency
- src/components/MobileMenu.jsx ? no matched static dependency
- src/components/NewArrivalsSection.jsx ? indirect dependency
- src/components/Newsletter.jsx ? no matched static dependency
- src/components/PetCategorySection.jsx ? indirect dependency
- src/components/PetProductsRow.jsx ? indirect dependency
- src/components/ProductCard.jsx ? no matched static dependency
- src/components/PromoBanner.jsx ? indirect dependency
- src/components/ReviewsSection.jsx ? indirect dependency
- src/components/ScrollToTop.jsx ? no matched static dependency
- src/components/SectionHeader.jsx ? no matched static dependency
- src/components/ShopByPetSection.jsx ? indirect dependency
- src/components/ShopCategorySection.jsx ? no matched static dependency
- src/components/StoreLayout.jsx ? indirect dependency
- src/components/Toast.jsx ? no matched static dependency
- src/components/TrustFeatures.jsx ? no matched static dependency
- src/components/seo/Breadcrumbs.jsx ? no matched static dependency
- src/components/seo/JsonLd.jsx ? no matched static dependency
- src/components/seo/SeoHead.jsx ? no matched static dependency
- src/config/admin.js ? no matched static dependency
- src/config/store.js ? no matched static dependency
- src/context/AdminStore.jsx ? matched call
- src/context/AuthProvider.jsx ? no matched static dependency
- src/context/CatalogProvider.jsx ? matched call
- src/context/ShopContext.jsx ? matched call
- src/context/StoreContentProvider.jsx ? indirect dependency
- src/context/admin-store-context.js ? no matched static dependency
- src/context/auth-context.js ? no matched static dependency
- src/context/shop-context.js ? no matched static dependency
- src/context/useAdminStore.js ? no matched static dependency
- src/context/useAuth.js ? no matched static dependency
- src/context/useShop.js ? no matched static dependency
- src/data/adminBanners.js ? no matched static dependency
- src/data/adminCategories.js ? no matched static dependency
- src/data/adminCoupons.js ? no matched static dependency
- src/data/adminCustomers.js ? no matched static dependency
- src/data/adminDashboard.js ? no matched static dependency
- src/data/adminOrders.js ? no matched static dependency
- src/data/adminProducts.js ? no matched static dependency
- src/data/adminReviews.js ? no matched static dependency
- src/data/blogPosts.js ? no matched static dependency
- src/data/catalog.js ? no matched static dependency
- src/data/faqs.js ? no matched static dependency
- src/data/homepageSections.js ? no matched static dependency
- src/data/indiaCities.js ? no matched static dependency
- src/data/products.js ? no matched static dependency
- src/data/seedOrders.js ? no matched static dependency
- src/data/shippingTax.js ? no matched static dependency
- src/lib/categoryProducts.js ? no matched static dependency
- src/lib/checkoutDraft.js ? no matched static dependency
- src/lib/checkoutPaymentMode.js ? no matched static dependency
- src/lib/couponDiscount.js ? no matched static dependency
- src/lib/firebase.js ? no matched static dependency
- src/lib/firestoreCsv.js ? no matched static dependency
- src/lib/orderStatus.js ? no matched static dependency
- src/lib/orderWhatsApp.js ? no matched static dependency
- src/lib/petType.js ? no matched static dependency
- src/lib/schema.js ? no matched static dependency
- src/lib/sellableStock.js ? no matched static dependency
- src/lib/shippingFee.js ? no matched static dependency
- src/lib/slug.js ? no matched static dependency
- src/lib/zipArchive.js ? no matched static dependency
- src/main.jsx ? indirect dependency
- src/pages/AboutPage.jsx ? no matched static dependency
- src/pages/AccountPage.jsx ? no matched static dependency
- src/pages/BlogListPage.jsx ? indirect dependency
- src/pages/BlogPostPage.jsx ? indirect dependency
- src/pages/CartPage.jsx ? no matched static dependency
- src/pages/CategoryPage.jsx ? indirect dependency
- src/pages/CheckoutPage.jsx ? no matched static dependency
- src/pages/ContactPage.jsx ? no matched static dependency
- src/pages/FaqPage.jsx ? no matched static dependency
- src/pages/HomePage.jsx ? indirect dependency
- src/pages/LocationPage.jsx ? indirect dependency
- src/pages/NotFoundPage.jsx ? no matched static dependency
- src/pages/OffersPage.jsx ? indirect dependency
- src/pages/OrderDetailPage.jsx ? no matched static dependency
- src/pages/OrdersPage.jsx ? no matched static dependency
- src/pages/PrivacyPage.jsx ? no matched static dependency
- src/pages/ProductDetailPage.jsx ? indirect dependency
- src/pages/ReturnsPage.jsx ? no matched static dependency
- src/pages/SearchPage.jsx ? indirect dependency
- src/pages/ShippingPage.jsx ? no matched static dependency
- src/pages/ShopHomePage.jsx ? indirect dependency
- src/pages/ShopPage.jsx ? indirect dependency
- src/pages/TermsPage.jsx ? no matched static dependency
- src/pages/WishlistPage.jsx ? indirect dependency
- src/pages/admin/AdminLogin.jsx ? no matched static dependency
- src/pages/admin/BannersPage.jsx ? indirect dependency
- src/pages/admin/BlogAdminPage.jsx ? indirect dependency
- src/pages/admin/BrandsPage.jsx ? indirect dependency
- src/pages/admin/CategoriesPage.jsx ? indirect dependency
- src/pages/admin/CouponsPage.jsx ? indirect dependency
- src/pages/admin/CustomersPage.jsx ? indirect dependency
- src/pages/admin/DashboardPage.jsx ? indirect dependency
- src/pages/admin/DatabaseExportPage.jsx ? indirect dependency
- src/pages/admin/HomepagePage.jsx ? indirect dependency
- src/pages/admin/InventoryPage.jsx ? indirect dependency
- src/pages/admin/OrderDetailPage.jsx ? indirect dependency
- src/pages/admin/OrdersPage.jsx ? indirect dependency
- src/pages/admin/PaymentsPage.jsx ? indirect dependency
- src/pages/admin/ProductFormPage.jsx ? indirect dependency
- src/pages/admin/ProductsPage.jsx ? indirect dependency
- src/pages/admin/ReportsPage.jsx ? indirect dependency
- src/pages/admin/ReviewsPage.jsx ? indirect dependency
- src/pages/admin/SeoPage.jsx ? indirect dependency
- src/pages/admin/SettingsPage.jsx ? indirect dependency
- src/pages/admin/ShippingPage.jsx ? indirect dependency
- src/services/adminAuth.js ? no matched static dependency
- src/services/adminServices.js ? indirect dependency
- src/services/cache/cachePolicy.js ? no matched static dependency
- src/services/cache/indexedDbCache.js ? no matched static dependency
- src/services/cache/publicStorefront.js ? matched call
- src/services/catalogMapper.js ? no matched static dependency
- src/services/categoryService.js ? indirect dependency
- src/services/couponService.js ? indirect dependency
- src/services/customerAuth.js ? no matched static dependency
- src/services/customerService.js ? indirect dependency
- src/services/firestore/repository.js ? matched call
- src/services/firestoreExportService.js ? matched call
- src/services/inventoryService.js ? no matched static dependency
- src/services/orderService.js ? indirect dependency
- src/services/payment/paymentProvider.js ? no matched static dependency
- src/services/payment/paymentService.js ? no matched static dependency
- src/services/productService.js ? indirect dependency
- src/services/reviewService.js ? indirect dependency
- src/services/storageUpload.js ? no matched static dependency
