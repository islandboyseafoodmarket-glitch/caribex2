import { NextResponse } from "next/server";
import releaseHistory from "./release-history.json";

export const dynamic = "force-dynamic";

const releaseNotes = [
  "Scanner error feedback now explicitly forces full player volume and unmuted playback when Scan sounds is enabled; the physical phone test must still confirm audibility.",
  "Admin Staff Activity now limits Package Scanned entries to scanner workflow sources, so unrelated activity is not shown as a stage scan.",
  "Startup queue reconciliation now clears completed unloads before the pending banner appears, so a lost response cannot leave a completed unload looking unfinished.",
  "Connected server responses are no longer mislabeled as offline work. Only genuine network failures are queued for retry, and completed operations are reconciled against authoritative server state.",
  "Package Details now has an opaque background, a separate top Set Aside notice, and internal scrolling so ferry status and action buttons are not clipped or covered.",
  "The normal Shipment Found dialog is suppressed while Container Unloading or Update Package is open, and Back clears the stale lookup instead of reopening a second dialog.",
  "Global and modal notices are de-duplicated so a pending-operation message appears only once.",
  "Customer Lookup permission-denied responses stay in the app instead of incorrectly signing the operator out; genuine expired or replaced scanner sessions still require sign-in.",
  "Client Pickup now exposes Scan and Manual Entry before a customer is selected, so scanning a valid package can identify the customer and load all pending pickup shipments.",
  "Scanner queue mutations are serialized so simultaneous scans and retries cannot overwrite each other in local storage.",
  "Pending scanner operations are cleared on sign-out and authentication failures are never replayed under another operator account.",
  "Queue replay reconciles operations that already completed on the server and preserves unresolved network work for retry.",
  "Receiving, Check In, Container Unloading, Client Pickup, Customer Lookup, and Send to Ferry keep their existing server-side permission checks.",
  "The Android build uses native pan handling so the keyboard remains available without shrinking the workflow pages and dialogs.",
  "Scanner device metadata, app version, and heartbeat information continue to appear in Admin Scanner Devices.",
  "Android TypeScript checks and the full regression suite passed before the signed release build.",
  "The updater now preserves the complete signed CDN URL so Android receives the APK bytes instead of a 403 response.",
  "A compatible 1.2.76 rollback APK is available with Android code 1302 and the original Caribex signing certificate.",
]

export async function GET() {
  return NextResponse.json(
    {
      app: "Caribex Warehouse Management",
      version: "1.2.77",
      version_code: 1301,
      apk_url: "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/uKnPLRqQLGURceQK.apk?Expires=1797884130&Signature=j8zbFBz3mumWe1qYvOiVCUAJq4TDr3cHfVKQlsj3pMWkeLcx2RqXTyJEbMLAVFsybdC9juNNAtXqgv8L318HU2JCR32Qowh6iMkzVYae-85c9hBSokuHTsIF9PdeVE4pkTOY0y~q-wi3H0AexFOqPMKhjyGI92ngN2DzgJEIZMpVmCuCYTJFClL~34h9WaY6cN24xLQtRGqEfjdWdNyI5HX2P0e2MW5ch5gdFyNu~CsiZniyyp0WZRVh44hlU7r9J8qP7HFIfMR7AhU14b~FqeJ~31m6BN0mm4dBdha52-jUgwMZLxA3~a1mdYY6jrTWXnZ8SPngmT86WvWk~TS2ew__&Key-Pair-Id=K10M74EMLURLMC",
      filename: "Caribex-Warehouse-Management-1.2.77-1301-release.apk",
      apk_sha256: "197e76604c172fdd4c227497d2e51f88ea8371fe562ce9d65ea84f8e2c8ef01d",
      release_notes: releaseNotes,
      release_history: [
        { version: "1.2.77", version_code: 1301, apk_url: "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/uKnPLRqQLGURceQK.apk?Expires=1797884130&Signature=j8zbFBz3mumWe1qYvOiVCUAJq4TDr3cHfVKQlsj3pMWkeLcx2RqXTyJEbMLAVFsybdC9juNNAtXqgv8L318HU2JCR32Qowh6iMkzVYae-85c9hBSokuHTsIF9PdeVE4pkTOY0y~q-wi3H0AexFOqPMKhjyGI92ngN2DzgJEIZMpVmCuCYTJFClL~34h9WaY6cN24xLQtRGqEfjdWdNyI5HX2P0e2MW5ch5gdFyNu~CsiZniyyp0WZRVh44hlU7r9J8qP7HFIfMR7AhU14b~FqeJ~31m6BN0mm4dBdha52-jUgwMZLxA3~a1mdYY6jrTWXnZ8SPngmT86WvWk~TS2ew__&Key-Pair-Id=K10M74EMLURLMC", apk_sha256: "197e76604c172fdd4c227497d2e51f88ea8371fe562ce9d65ea84f8e2c8ef01d", release_notes: releaseNotes },
        { version: "1.2.76", version_code: 1300, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/ibsojLuDSSaGHOXH.apk", apk_sha256: "0429c3e035cf6c8aa980f661018bb887f533d355fd1ee44eb48c67289c61e508", release_notes: releaseNotes },
        { version: "1.2.75", version_code: 1299, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/RudwIbUgIMypyfaX.apk", apk_sha256: "5bbf0d703922e627fe38925825dc3ab681033e264e8da7332c994216a2717ab0", release_notes: releaseNotes },
        { version: "1.2.74", version_code: 1298, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/IWnqkyMkyQrTydfN.apk", apk_sha256: "4f26990f112db6b55978df481d0486d60220f68163151dc054929ff70ce55237", release_notes: releaseNotes },
        { version: "1.2.73", version_code: 1297, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/kTcSwgoYjIDeXfER.apk", apk_sha256: "3eb444187b8a53c724098f0af91772d6458e0270f8420f51a7e37c72793481f8", release_notes: releaseNotes },
        { version: "1.2.72", version_code: 1296, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/LXyMubVcCfgspQZs.apk", apk_sha256: "44637ca0239829b9adb41b6573129645529a3a24175d0dd3a9d0e0084dfe9095", release_notes: releaseNotes },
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
          version: "1.2.76",
          version_code: 1302,
          apk_url: "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/lJaFtQviJTFKEMvj.apk?Expires=1797884737&Signature=koBGQmldkK0b4877ZeCbHEL8HCWV3aqhnesSENfpWGMnC0oSU6sMYt6-5U8Cri60tf-BycWspuEQlEN6Panml87Gs0j2ilJtLX2o2T0hBxFJXLr7yIPKVxiBVaZ3~g93xVqzTmMX7Z7O1TQptOGihV4NrvOLlzexvgeokNb3I5nOMB4HojNpCrRPek~KItPFbuhR9B0b41ymnMckLKy9j2RofWs-Xi4oqiMfhPJcrLhvJa7Hq1sfQPPz9XH8T6C4ntRuJmi46DwKY-JGt7r~B7avqibZ~4kR1eiGnXO6qaO-aozQiNWxu-F38ImaVHMISyIR5Pzre-fzldNR34uJhA__&Key-Pair-Id=K10M74EMLURLMC",
          filename: "Caribex-Warehouse-Management-1.2.76-rollback-code-1302.apk",
          apk_sha256: "332b7481f9fe8b074995880a4bd934eef536303302db258a6381625e8b6c0fc4",
          release_notes: [
          "v1.2.76 is the previous application payload republished with Android code 1302 so phones on 1.2.77/code 1301 can install it as a rollback.",
          "This rolls back the phone app only, not the server database. A later forward installation must use Android code greater than 1302.",
          ],
        },
      ],
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
