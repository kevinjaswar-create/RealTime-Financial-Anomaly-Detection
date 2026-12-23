# SentinelSSL Firestore Security Specification

## Data Invariants
1. Every document ID matches `^[a-zA-Z0-9_\-]+$` and has length `<= 128`.
2. User profiles (`/users/{uid}`) contain PII (`email`); only the owner (`request.auth.uid == uid`) or a verified Admin may read them. Users cannot escalate their own `role` or `active` flag on create or update.
3. Initial admin bootstrap is strictly restricted to `request.auth.token.email == 'kevinjaswar@gmail.com'` with `request.auth.token.email_verified == true`.
4. All operational records (`datasets`, `model_versions`, `alerts`, `drift_events`, `adaptations`, `evaluations`, `audit_logs`) bind `ownerId == request.auth.uid` on creation and never allow changing `ownerId` or `createdAt` after creation.
5. `audit_logs` are append-only (no `update` or `delete` by non-admins).
6. List queries enforce `resource.data.ownerId == request.auth.uid || isAdmin()` so no blanket reads can scrape other users' records.

## Adversarial Payloads Tested (Dirty Dozen)
1. Unauthenticated read on `/users/abc` -> DENIED
2. Self-elevation on `/users/{uid}` create with `role: "admin"` by non-bootstrapped user -> DENIED
3. Self-elevation on `/users/{uid}` update changing `role` -> DENIED
4. Email spoofing on `/admins/{uid}` with `email_verified: false` -> DENIED
5. Shadow field injection (`isVerified: true`) on `/alerts/{id}` create -> DENIED
6. Oversized string (`> 1000` chars) on `reviewNotes` -> DENIED
7. Invalid ID poisoning (`id` > 128 chars or containing spaces/slashes) -> DENIED
8. Spoofing `ownerId` to another user's UID on `/datasets/{id}` create -> DENIED
9. Mutating immutable `ownerId` or `createdAt` on `/alerts/{id}` update -> DENIED
10. Cross-user `get` on `/users/otherUid` PII document -> DENIED
11. Modifying/deleting immutable `/audit_logs/{id}` as standard user -> DENIED
12. Invalid enum value (`riskLevel: "SUPER_CRITICAL"`) on `/alerts/{id}` -> DENIED
