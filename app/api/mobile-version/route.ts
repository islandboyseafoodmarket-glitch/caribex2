import { NextResponse } from "next/server";
import releaseHistory from "./release-history.json";

export const dynamic = "force-dynamic";

const releaseNotes = [
  "Staff permissions are now configurable per workflow stage and operational tool: Receiving, Check In, Container Unloading, Client Pickup, Customer Lookup, and Send to Ferry.",
  "Staff can add approved operational fees but cannot edit billing data, prices, totals, discounts, credits, customer assignments, or delete/archive shipments through the Android workflow.",
  "The Receiving dialog uses native pan handling instead of Android height resizing, keeping the full manual-entry form usable when the keyboard opens.",
  "Select customer or account now becomes the active typing field in the same row, with matching customer suggestions shown directly underneath while typing.",
  "The permission checks are enforced by the server as well as the Android UI, including scanner-session validation and legacy shipment-workflow compatibility.",
  "Container Unloading now shows the ferry set-aside banner and opens the To ferry screen with the scanned tracking number preloaded; repeat scans show Sent to Ferry and booking status in Shipment Details.",
  "Scan Again from unloading clears the prior shipment and opens the camera for the next package, while Update Package and other manual-entry dialogs remain keyboard-scrollable.",
  "The Android build is 1.2.65 / code 1289 with a durable offline queue for network and server failures; queued operations show Pending, not complete and replay with idempotent operation IDs.",
  "Scanner authentication now sends redacted device metadata and app version, heartbeat activity is visible in Admin Scanner Devices, and device sessions can be monitored or revoked.",
  "Android TypeScript checks, regression tests, and the signed production Gradle build completed successfully. Physical-device acceptance testing remains required.",
];

export async function GET() {
  return NextResponse.json(
    {
      app: "Caribex Warehouse Management",
      version: "1.2.65",
      version_code: 1289,
      apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/TobeAowyWkflxNir.apk",
      filename: "Caribex-Warehouse-Management-1.2.65-1289-release.apk",
      apk_sha256: "302a989457c7caa90e0b7f185bdd2f8c36d168abd27d65ecf2f759d7dd22c4a5",
      release_notes: releaseNotes,
      release_history: [
        { version: "1.2.64", version_code: 1287, release_notes: releaseNotes },
        { version: "1.2.63", version_code: 1286, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/NXDBfEioddagGfZD.apk", apk_sha256: "24c0fb264117f559621d2d4a308c9870ec4ca824de245ee2341079ca53a21727", release_notes: ["Previous Android release with the Receiving-dialog keyboard fix before the unified customer selector change."] },
        { version: "1.2.60", version_code: 1281, release_notes: ["Previous production release before the unified Receiving customer selector and final keyboard handling changes."] },
        { version: "1.2.59", version_code: 1280, release_notes: ["Previous production release before granular staff permissions and the Receiving-dialog keyboard fix."] },
        { version: "1.2.58", version_code: 1279, release_notes: ["Previous production release with the preceding workflow and carrier safeguards."] },
        { version: "1.2.57", version_code: 1278, release_notes: ["Built Android release containing the preceding workflow safeguards; superseded by the published 1.2.58 release with carrier-library and stale-metadata fixes."] },
        { version: "1.2.56", version_code: 1277, release_notes: ["Previous production release before the later workflow safeguards."] },
        { version: "1.2.55", version_code: 1276, release_notes: ["Previous Android release before the role-navigation and stale Ferry scanner safeguards."] },
        { version: "1.2.54", version_code: 1274, release_notes: ["Previous Android release before the Ferry container-list and smaller Report button improvements."] },
        { version: "1.2.53", version_code: 1273, release_notes: ["Previous Android release before the 1.2.54 scan-feedback and unloading workflow improvements."] },
        { version: "1.2.52", version_code: 1269, release_notes: ["Previous production release before the later workflow safeguards."] },
        { version: "1.2.51", version_code: 1264, release_notes: ["Previous production release before the later workflow safeguards."] },
        { version: "1.2.50", version_code: 1262, release_notes: ["Previous production release before the later workflow safeguards."] },
        { version: "1.2.49", version_code: 1260, release_notes: ["Previous production release before the later workflow safeguards."] },
        { version: "1.2.48", version_code: 1258, release_notes: ["Previous production release before the later workflow safeguards."] },
        { version: "1.2.47", version_code: 1256, release_notes: [
          "One active scanner session per account: a newer phone sign-in replaces the older scanner session.",
          "The sign-in update prompt clearly asks the operator to install a newer release.",
        ] },
        { version: "1.2.46", version_code: 1255, release_notes: [
          "Customer Lookup and Send to Ferry were added to the mobile Admin menu and removed from individual workflow stages.",
          "Dispatches filtering supports Client ID, Show ID, and ferry booking number on the web dashboard.",
          "v1.2.46 uses Android code 1255 and the existing compatible signing certificate.",
        ] },
        { version: "1.2.45", version_code: 1254, release_notes: [
          "Dispatches filtering now supports Client ID, formatted Show ID, and ferry booking number.",
          "The web Admin and Staff warehouse view includes the Dispatches surface alongside the existing Ferry Manifest page.",
          "Admin Customer Lookup and Ferry tools were added to the mobile Admin menu for controlled staff workflows.",
          "v1.2.45 uses Android code 1254 and the existing compatible signing certificate.",
        ] },
        { version: "1.2.44", version_code: 1252, release_notes: releaseNotes },
        { version: "1.2.43", version_code: 1250, release_notes: releaseNotes },
        { version: "1.2.40", version_code: 1243, release_notes: [
          "Customer Pickup uses fresh server data: invoice-only billing records and consolidated children are excluded from physical package counts.",
          "Unloaded port suffixes and English/Spanish status aliases are recognized; a pickup timestamp overrides a stale status label.",
          "Application Report is available in every workflow stage and native dialog. It is text-only and saved in Admin Activity logs, separate from package notes/photos.",
          "All containers now opens a compact fixed-height dropdown instead of a long strip; it closes after selecting a container.",
          "The last collected package in a container opens the required customer signature. A partial collection requires a staff/admin reason first.",
          "Success, error, and stage notices use one floating top banner for 10 seconds. Sync preserves stage and unsaved drafts; sign-out clears them.",
          "Already-unloaded scans show Package Details. Only Update Package opens the internal note, problem flag, and photo editor; it does not advance the stage.",
          "Updates now has New updates and All updates tabs with every published note, including release history, without the old 12-note limit.",
          "v1.2.40 uses Android code 1243. v1.2.37 rollback uses code 1244 and the same signing certificate.",
        ] },
        ...releaseHistory,
      ],
      rollback_releases: [
        {
          app: "Caribex Warehouse Management",
          version: "1.2.63",
          version_code: 1288,
          apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/giUcepgTeeIxjrUo.apk",
          filename: "Caribex-Warehouse-Management-1.2.63-rollback-code-1288.apk",
          apk_sha256: "4dd4398b5d7daad9175c95442781dd58d44c5dd9d0ed12fe7cd42fb217a7fa52",
          release_notes: [
          "v1.2.63 is the previous application payload republished with Android code 1288 so phones on 1.2.65/code 1289 can install it as a rollback.",
          "This rolls back the phone app only, not the server database. A later forward installation must use Android code greater than 1288.",
          ],
        },
      ],
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
