# Family Photos pilot runbook

Use disposable accounts and synthetic media until every preflight check passes. Keep identities, device details, URLs, hashes and observations on a private recovery device. Record only aggregate outcomes in project tracking. A skipped test remains unresolved.

## 1. Prepare the owner and two test accounts

- Complete the [deployment checks](../deploy/photos/README.md#before-activation), including missing storage, log exclusions and private administrator setup. Confirm phone alerts with Console unavailable. Verify access to recovery credentials from a second device without depending on the original phone or Apple login.
- Use two separate non-admin accounts, A and B, in separate browser profiles. Complete the [family access matrix](family-cloud-plan.md#3-establish-the-family-boundary) on home Wi-Fi and again over cellular. Prove a successful Photos connection before counting any denials. Check that unauthenticated visitors cannot register or view media. Stop if the public sharing controls or access boundaries fail.
- Generate a fresh set in an unused local folder outside any library or sync service. Use Node.js 24 and run `bun install --frozen-lockfile` from the repository root first. Keep the same checkout for the comparison. No network credentials are needed for either command.

```sh
node apps/photos/src/pilot.ts create "$NEW_FIXTURES"
```

| Account | Keep private | Add to Family |
| --- | --- | --- |
| A | Dark card with one teal stripe | Light card with one teal stripe |
| B | Dark card with two orange stripes | Light card with two orange stripes |

## 2. Test both directions

1. Each account uploads only its own two cards. Confirm the owner can open each original. Before sharing, the other person must see neither card in search, timeline, previews or a fresh request for the original using their own session. Repeat with A and B reversed. Never transfer cookies or login tokens.
2. A invites B to a new **Family** album with permission to contribute. Each adds only the light card. Both originals are named `shared.png`. Check that the album contains both pictures. Repeat the private-card denials.
3. Download the two album originals independently as A and as B into different empty local folders. Use only the original PNGs, without previews, archives or sidecars. Keep both files if the browser prompts about a name collision. Renames are fine.

```sh
node apps/photos/src/pilot.ts check-album "$A_DOWNLOAD" "$B_DOWNLOAD"
```

Only `album_matched` passes the byte comparison. `private_fixture_found` means a private card appeared in the supplied files. Stop sharing and investigate. For `review`, check for missing, extra, linked or transformed files. Never delete a source to make the test pass. Matching downloads cannot prove access control. The tool cannot tell which account produced a folder.

4. Revoke B’s album access while signed in. Confirm a fresh request for A’s shared original fails and B can still open B’s own original. Check a previously saved URL from a fresh session. Separate cached copies from new downloads. Reinvite B and restore the intended two-card album before taking the recovery snapshot.
5. Use a separate test album for a disposable HEIC, Live Photo, edited image and long video. Test an exact duplicate, interrupt a transfer, reconnect and check background uploads. Compare downloaded originals, paired motion, edits, orientation, time zones and playback. Test deletion and recovery only on disposable items. Investigate duplicate handling item by item.

## 3. Rehearse loss before inviting a relative

Restore each independent destination separately with primary storage unavailable. Follow the [restore procedure](../apps/photos/README.md#check-a-restored-photos-snapshot-without-the-original-host). On the isolated instance, use fresh sessions and fresh download folders. Before uploading anything or changing membership, confirm the restored accounts see the original two-card album and their own private cards. Repeat the private-card denials and the album comparison in section 2. Compare the restored sample media against the pre-loss state. Recheck revocation and verify any access removed since the backup stays revoked before reopening the service.

Keep family access closed while checking for sessions and grants that were valid at the snapshot date. For each test account, sign in from a trusted replacement device. Confirm it can open its own private original and preview, then sign out all other sessions. Verify only the replacement session remains. While the simulated lost device still has a network route to the isolated instance, request the same original and preview again. Both must require a new login. Check that the replacement still works. Then remove the old device’s network access and verify it cannot reach Photos at all. Do not reconnect a real lost device for this test.

Record failures, snapshot times and elapsed time [in the private history](../apps/photos/README.md#record-backup-attempts-and-restore-drills). Confirm the latest recovery point is within 24 hours and the sample library was usable within a day. Stop if either destination or identity recovery fails.

## 4. Run a two-week pilot

| When | Owner check |
| --- | --- |
| Day 1 | Invite one consenting relative with their own accounts. Send the [short guide](family-photos.md) and verified private address separately. Watch them share one picture without coaching. |
| Days 2–7 | Check daily for failed backups, missing reports and low space. Confirm a cellular upload and a return from offline use. Ask what felt confusing. |
| Days 8–13 | Repeat bidirectional sharing and a sample original download. Ask the relative to find a picture and explain who can see it. |
| Day 14 | Reconcile every pilot original with its source and independent copies using the [inventory check](../apps/photos/README.md#verify-exported-originals). Document omissions, edits and paired files privately. Ask whether the relative wants to continue. |

Pause new imports on storage pressure, failed backups or unresolved discrepancies. For unexpected access, close family access, revoke affected sessions and grants, and retest with disposable accounts. Keep all source originals. Expand only after every discrepancy is resolved, recovery is current and the relative agrees.
