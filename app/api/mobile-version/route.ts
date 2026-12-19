import { NextResponse } from "next/server";
import releaseHistory from "./release-history.json";

export const dynamic = "force-dynamic";

const previousReleaseNotes = [
  "Android v1.2.81 adds the Signature Not Captured Client Pickup flow using the same four partial-pickup reasons; it records the reason in staff audit logs without creating a false signature.",
  "Android v1.2.80 includes the reviewed staff-only CRM notice placement: active notes appear above the customer name without exposing author, email, role, or technical audit metadata.",
  "Mobile Send to Ferry can resolve the exact shipment scanned by staff to its linked container while retaining the existing server-side readiness, port, and permission checks.",
  "Unknown-carrier Check-In handling remains limited to the unresolved Check-In stage; assigning the correct customer restores normal workflow progression without bypassing label ownership validation.",
  "Scanner workflow lookup now includes the latest check-in measurements and related consolidation context for the shipment details view.",
  "Authorized staff with the Android private-note permission can view staff-only customer notes in Customer Lookup; creator identity and dates remain hidden in the scanner UI.",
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
  "The updater compatibility endpoint ignores legacy cache-busting parameters and redirects to the complete signed CDN URL, so Android receives the APK bytes instead of a 403 response.",
  "Android release 1.2.78 is signed with the existing Caribex certificate and includes the active-stage Refresh and Customer Lookup navigation safeguards.",
  "A compatible 1.2.77 rollback APK is available with Android code 1304 and the original Caribex signing certificate. Because Android requires monotonically increasing version codes, a later forward release after this rollback must use code 1305 or higher.",
]

const release1282Notes = [
  "Android 1.2.82 / code 1309 includes today’s ferry Set Aside notice fix and all earlier 1.2.81 pickup-signature and staff-note changes.",
  "When another scanner updates the same shipment first, Container Unloading and normal workflow actions clear stale shipment details and show a clear rescan message instead of reporting a false success.",
  "Connected concurrency conflicts are not queued as offline work; existing scanner authentication, staff permissions, audit behavior, and retry safeguards remain in place.",
  "Ferry Set Aside feedback stays in one modal rather than appearing again as a duplicate global notice.",
  "Production APK package, signature, version, and checksum were verified. Android TypeScript checks and 104 regression tests passed, with one existing authentication test skipped.",
  "Admin Updates records the recent web and Android commits. The signed-build script now generates release notes from mobile commits for each build.",
  "The compatible rollback preserves the exact 1.2.81 application payload and uses Android code 1310. After installing that rollback, an in-place forward return requires a later APK with code 1311 or higher; code 1309 cannot install over 1310."
];

const releaseNotes = [
  "Require commit reporting and refresh Android build notes",
  "Sanitize mobile authentication and server OAuth telemetry",
  "Prepare Android 1.2.83 production release",
  "Android 1.2.83/code 1311 includes allow-listed mobile authentication diagnostics that do not log passwords, session tokens, or raw provider errors.",
  "Account and support actions use the shared Supabase server limits without staff blocking each other on shared Wi-Fi; authenticated logout remains independent of the limiter.",
  "Existing scanner permissions, concurrency handling, offline queue safeguards, ferry notices, pickup signatures, and staff-note behavior are preserved.",
  "The signed package, Caribex certificate, versions, permissions, ABIs, and checksums were verified twice. Mobile tests passed twice: 150 passed and one existing skipped test. Physical-device installation was not tested.",
  "The 1.2.82/code 1312 rollback restores the previous app workflow and omits the newer mobile logging safeguards; server permissions and rate limits stay active. Returning forward after rollback requires a later APK with code 1313 or higher.",
  "Current signed APK download links expire December 25, 2026; hosting links must be refreshed before that deadline."
];

export async function GET() {
  return NextResponse.json(
    {
      app: "Caribex Warehouse Management",
      version: "1.2.83",
      version_code: 1311,
      apk_url: "https://www.caribexlogisticsgroup.com/api/mobile-apk",
      filename: "Caribex-Warehouse-Management-1.2.83-1311-release.apk",
      apk_sha256: "8ae5825164ce462383e7c9ea88f2a1e3fa933656fe99797555211917b30d2e92",
      release_notes: releaseNotes,
      release_history: [
        { version: "1.2.82", version_code: 1309, apk_url: "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/jVdIkiPefUfiGpuO.apk?Expires=1798156730&Signature=mm4opi~S5gCk7ftkCxzCTPckLNpbCwLkscW4WekokN8ZoaHEyXrz~ttRix7jaYnLV9V~we8s9ddtnwdG2djyM5xGV-ewyEdw2QMtVrMsap47szhhaa2V-CiNXVxeRdTU6sRJfVqrqax2u~XaWad0ZeBdm5UJhbgiWBc8iHyvXOTxIyAG7mVU5DQ9CeXzE7jYyTrqk5QI5BBXEwgvTdzx4BbDQvBvOrgx2cj9PRFS~LUU9RblNIatiIOUEBUouvN6TldLhcpbpYeXkf4~3PPZH-Hk~S3c0nsYKJRRv9iLwAMFxXaxKbYxZiqXLiQygpH7JoCRx1erSxUEgtrikGEhxw__&Key-Pair-Id=K10M74EMLURLMC", apk_sha256: "0894ea990ba9feb8cfa7e8135b3033af5517160c84270d5de7be25cafb603f40", release_notes: release1282Notes },
        { version: "1.2.81", version_code: 1308, apk_url: "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/xlDStoNpPYURdlmI.apk?Expires=1798066821&Signature=dR8wvx-CdO4A~Nv3iWGjXtZ~56SrGsLGyEtJQEAV6weEM4MkXdiHXgKvJv7DnnSFGPLnIXi4Vm~qs5ZCITFbnAS8Cf34H1SLFbUE1d0hsypWVHcJUXLnbQg7VHXEi0ORatN6aIiSg-WE6ZRhmRuECM0jO2CDA5-lj8GOJsArhu4XJ1HfMrYV4PrSC2Cge~30V3DS81nn1-ECaTiXPHvlUCLs8bwh8FCl~3J-L3hFNXFTaaIJ8VpFHRTVB-RlRnqc2cYhFrg7Kb65sYGWtyPbZKPYSYhDdQZshadB8pIWk9qT~rAA-nqO6Bl3ieGsvgOrS4VXSdIghBQlZ1CHtQ2T~w__&Key-Pair-Id=K10M74EMLURLMC", apk_sha256: "2720482cb5155840c6dc6ef71d65ceaef25c9d93689769437cac6c1592ebb0e7", release_notes: previousReleaseNotes },
        { version: "1.2.79", version_code: 1305, apk_url: "https://www.caribexlogisticsgroup.com/api/mobile-apk", apk_sha256: "281974906602426f466c85b63219d2c95d9be0f9bcb9df6c318f76d9f12f4e1f", release_notes: ["Previous forward release before v1.2.80. Its payload is preserved in the v1.2.79/code 1307 rollback artifact below so it can be installed over code 1306."] },
        { version: "1.2.78", version_code: 1303, apk_url: "https://www.caribexlogisticsgroup.com/api/mobile-apk", apk_sha256: "2d9f819b9241c660a26220500fe08aedfb4fb972afbb946ad06f874c6210f1d3", release_notes: previousReleaseNotes },
        { version: "1.2.77", version_code: 1301, release_notes: ["Previous 1.2.77 production payload before the 1.2.78 navigation release."] },
        { version: "1.2.76", version_code: 1300, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/ibsojLuDSSaGHOXH.apk", apk_sha256: "0429c3e035cf6c8aa980f661018bb887f533d355fd1ee44eb48c67289c61e508", release_notes: previousReleaseNotes },
        { version: "1.2.75", version_code: 1299, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/RudwIbUgIMypyfaX.apk", apk_sha256: "5bbf0d703922e627fe38925825dc3ab681033e264e8da7332c994216a2717ab0", release_notes: previousReleaseNotes },
        { version: "1.2.74", version_code: 1298, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/IWnqkyMkyQrTydfN.apk", apk_sha256: "4f26990f112db6b55978df481d0486d60220f68163151dc054929ff70ce55237", release_notes: previousReleaseNotes },
        { version: "1.2.73", version_code: 1297, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/kTcSwgoYjIDeXfER.apk", apk_sha256: "3eb444187b8a53c724098f0af91772d6458e0270f8420f51a7e37c72793481f8", release_notes: previousReleaseNotes },
        { version: "1.2.72", version_code: 1296, apk_url: "https://files.manuscdn.com/user_upload_by_module/session_file/310519663449196187/LXyMubVcCfgspQZs.apk", apk_sha256: "44637ca0239829b9adb41b6573129645529a3a24175d0dd3a9d0e0084dfe9095", release_notes: previousReleaseNotes },
        { version: "1.2.64", version_code: 1287, release_notes: previousReleaseNotes },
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
        { version: "1.2.44", version_code: 1252, release_notes: previousReleaseNotes },
        { version: "1.2.43", version_code: 1250, release_notes: previousReleaseNotes },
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
  "app": "Caribex Warehouse Management",
  "version": "1.2.82",
  "version_code": 1312,
  "apk_url": "https://www.caribexlogisticsgroup.com/api/mobile-apk?rollback=1",
  "filename": "Caribex-Warehouse-Management-1.2.82-1312-rollback.apk",
  "apk_sha256": "9e17b700fb1ee7748f1f32c81dcc00f7c99ba47692c000c551256aa35d4aece6",
  "release_notes": [
    "Previous 1.2.82 workflow rebuilt with the same Caribex certificate and Android code 1312 so it can replace 1.2.83/code 1311. In-app and native version codes are synchronized.",
    "Rollback affects only the phone app, not the server or database. It omits the newer mobile authentication logging safeguards; server permissions and shared rate limits remain active.",
    "After installing rollback code 1312, returning forward requires a later APK with code 1313 or higher; the 1311 APK cannot replace 1312 in place.",
    "Rollback tests and typechecks passed twice: 104 passed and one existing skipped test. Package, certificate, versions, permissions, ABIs, and checksum were verified twice. Physical-device installation was not tested."
  ]
},
        {
          app: "Caribex Warehouse Management",
          version: "1.2.81",
          version_code: 1310,
          apk_url: "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/ovDmeqRpijSFSDGC.apk?Expires=1798156705&Signature=PgBchxwk9T1ih4dMObOgP8Vj6XqoO8mEvVIsKobtu84SfF0--CI56MipME9qLkoE59rv-57mkpvSBpnxI5dJL1u57qkoEavD4c096y8~pBfBV-o0OiRzje334T9pLdZGspl26vCYt0nqLl~HFgLwDSc9Opw~4CnydAHNKxmxGGjP48y277fZUiV6jUe92ZBuJTLOcxKAo6zeXs9y2YHvW9wsOUitak6Yoci0kx4Q-o38G0hwMAfIIyCOIYzTHpP-FwxBlWXYnOpH-kQlsYmfs9oIKShlay5E-CykyTp3Tz5gAqjDOJe2gxi58YI4DGcp3nRCXJfvlZhEibHhzNrc9Q__&Key-Pair-Id=K10M74EMLURLMC",
          filename: "Caribex-Warehouse-Management-1.2.81-1310-rollback.apk",
          apk_sha256: "a3fa177c3e730730a43f9fc4f546dce567f1bea7fe7c14987d254b84117c7171",
          release_notes: [
            "Exact previously published 1.2.81 application payload, re-signed with the existing Caribex certificate using code 1310 so Android permits rollback from 1.2.82/code 1309.",
            "Rollback changes only the phone app, not the server or database. A later in-place forward return requires code 1311 or higher; the 1309 APK cannot install over rollback code 1310.",
          ],
        },
      ],
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
