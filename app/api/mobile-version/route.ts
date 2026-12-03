import { NextResponse } from "next/server";
import releaseHistory from "./release-history.json";

export const dynamic = "force-dynamic";

const releaseNotes = [
  "Client Pickup can identify and select the customer automatically when staff scans a valid shipment before choosing a customer.",
  "The Another customer's box warning now includes the scanned shipment owner's account number and Show ID when available.",
  "Client Pickup signature completion verifies the current remaining packages, requires a real customer signature, and preserves partial-pickup reason safeguards.",
  "Send to Ferry reloads and selects the next available container after the final shipment in a container is dispatched; scanning does not reopen when none remains.",
  "Carrier detection now supports Walmart, Lowe's, Victoria's Secret, and Home Depot when the retailer is explicitly present on the scanned label.",
  "OnTrac tracking formats including 1LS, LS, LX, and BN are recognized; retailer identity is never guessed from a shared carrier barcode alone.",
  "SpeedX detection remains supported for SPX tracking labels.",
  "Receiving, Check In, Consolidation, keyboard visibility, and active-stage preservation fixes are included in this signed release.",
  "The Android Ferry scanner is invalidated when Admin closes or the operator changes roles, preventing a stale scan from reopening the Ferry screen.",
  "Role changes now clear Admin and Ferry state so the selected role remains on its own workflow screen.",
  "Manual-invoice-only records are excluded from Send to Ferry; only physical unloaded shipments are eligible for dispatch.",
  "Send to Ferry removes a container from the visible list after its final pending shipment is dispatched, while continuous scanning remains available.",
  "The Android Report button and alert badge are smaller and remain available from the workflow and Admin tools.",
  "Android TypeScript checks and 33 focused workflow regression tests passed; the signed Gradle release build completed successfully.",
  "Receiving duplicate scans now use the distinct red scan-error banner, double error beat, and error haptic feedback instead of a generic dialog.",
  "Container Unloading now automatically moves an eligible In Transit shipment to Unloaded after the scan and shows a success banner so scanning can continue immediately.",
  "Scanning a shipment that is already Unloaded opens its shipment details for review; successful unload scans do not open the detail dialog.",
  "The unnecessary workflow-action/status panel was removed from beneath Shipment Details while shipment information, internal notes, and scanning controls remain available.",
  "Unknown, invalid, duplicate, and wrong-stage scans continue to use clear red error or warning feedback without making an unsafe status change.",
  "The Android release is signed with the existing compatible Caribex update certificate so it can install over the previous app build.",
  "The Updates screen reads these server-published notes and the complete release history from the updater endpoint.",
  "Physical-device acceptance testing remains required.",
];

export async function GET() {
  return NextResponse.json(
    {
      app: "Caribex Warehouse Management",
      version: "1.2.59",
      version_code: 1280,
      apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/ZPyflCZPQfstxoEM.apk",
      filename: "Caribex-Warehouse-Management-1.2.59-1280-final.apk",
      apk_sha256: "fb8586246c5404a2fd2eb2af46f5a98b4fd70aee989efd7ecada0e6168d1169f",
      release_notes: releaseNotes,
      release_history: [
        { version: "1.2.59", version_code: 1280, release_notes: releaseNotes },
        { version: "1.2.58", version_code: 1279, release_notes: releaseNotes },
        { version: "1.2.57", version_code: 1278, release_notes: ["Built Android release containing the preceding workflow safeguards; superseded by the published 1.2.58 release with carrier-library and stale-metadata fixes."] },
        { version: "1.2.56", version_code: 1277, release_notes: releaseNotes },
        { version: "1.2.55", version_code: 1276, release_notes: ["Previous Android release before the role-navigation and stale Ferry scanner safeguards."] },
        { version: "1.2.54", version_code: 1274, release_notes: ["Previous Android release before the Ferry container-list and smaller Report button improvements."] },
        { version: "1.2.53", version_code: 1273, release_notes: ["Previous Android release before the 1.2.54 scan-feedback and unloading workflow improvements."] },
        { version: "1.2.52", version_code: 1269, release_notes: releaseNotes },
        { version: "1.2.51", version_code: 1264, release_notes: releaseNotes },
        { version: "1.2.50", version_code: 1262, release_notes: releaseNotes },
        { version: "1.2.49", version_code: 1260, release_notes: releaseNotes },
        { version: "1.2.48", version_code: 1258, release_notes: releaseNotes },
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
          version: "1.2.53",
          version_code: 1275,
          apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/eRNpLNomvanRNPcJ.apk",
          filename: "Caribex-Warehouse-Management-1.2.53-rollback-code-1275.apk",
          apk_sha256: "ad542d54360e13df87a61b87fdd613d3fe9ddb64b73ca93da58808c37d379ccd",
          release_notes: [
            "v1.2.53 is the previous application payload republished with Android code 1275 so phones already on code 1274 can install it.",
            "This rolls back the phone app only, not the server database. A later forward installation must use Android code greater than 1275.",
          ],
        },
      ],
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
