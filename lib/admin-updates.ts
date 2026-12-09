export type AdminUpdate = {
  date: string;
  version: string;
  area: string;
  platform: string;
  summary: string;
  reference?: string;
};

export const RECENT_ADMIN_UPDATES: AdminUpdate[] = [
  {
    date: "2026-12-09",
    version: "Android 1.2.74 / code 1298",
    area: "Package Details, Ferry Dispatch, and scanner notices",
    platform: "Android app and Admin web",
    summary: "Released the signed Android scanner build with a separate non-overlapping Set Aside notice, scroll-safe Package Details actions, no duplicate Shipment Found dialogs, and one visible pending-operation notice at a time. Customer Lookup permission errors remain in-app while real session expiration safeguards remain active.",
    reference: "0ee7b7f",
  },
  {
    date: "2026-12-09",
    version: "Android 1.2.73 / code 1297",
    area: "Customer Lookup and Client Pickup scanning",
    platform: "Android app and Admin web",
    summary: "Released the signed Android scanner build with permission-denied responses kept inside the app, genuine session-expiration safeguards preserved, and Scan plus Manual Entry available in Client Pickup before a customer is selected. A valid scan can identify the customer and load all pending pickup shipments.",
    reference: "0ee7b7f",
  },
  {
    date: "2026-12-09",
    version: "Android 1.2.72 / code 1296",
    area: "Scanner queue synchronization and release verification",
    platform: "Android app and Admin web",
    summary: "Released the signed Android scanner build with serialized offline-queue mutations, account-scoped pending work cleared on sign-out, authentication-safe replay behavior, and verified updater metadata. Source checks and regression tests passed before the release build.",
    reference: "1f5a1e3",
  },
  {
    date: "2026-12-07",
    version: "Web Admin v1.0.4 · Shipments v1.0.9 · Reports v1.2.6 · Ferry v1.0.10",
    area: "Shipment activity and Admin labels",
    platform: "Admin and Staff web",
    summary: "Shipment history now focuses on workflow or status changes, problems, notes, and tracked field changes while keeping Last scanned separate. Recognized shipment, package, and account labels are shown in English in the updated Admin views.",
  },
  {
    date: "2026-12-07",
    version: "Web Ferry v1.0.9",
    area: "Ferry manifest and bills",
    platform: "Admin web",
    summary: "Restored the Ferry Manifest as the primary workspace and added a compact Bills icon control so container bills open separately without obscuring manifest controls or reports.",
    reference: "8fde063",
  },
  {
    date: "2026-12-07",
    version: "Web Scanner Devices v1.0.2",
    area: "Active Scanner Devices",
    platform: "Admin web",
    summary: "Widened the active scanner-device page so operator, device, platform, app version, state, heartbeat, and revoke controls remain readable together on desktop screens.",
    reference: "5b3e2e9",
  },
  {
    date: "2026-12-07",
    version: "Android 1.2.65 / code 1289",
    area: "Scanner telemetry and offline queue",
    platform: "Android app and Admin web",
    summary: "Added device label, platform, app-version reporting, heartbeat visibility, and idempotent offline status-operation replay. Admin Scanner Devices reads the redacted metadata from the active-session API.",
    reference: "9a419b2",
  },
  {
    date: "2026-12-06",
    version: "Web Ferry v1.0.8",
    area: "Ferry manifests",
    platform: "Admin web",
    summary: "Added read-only container bills grouped by port and customer, using the payment ledger for paid and remaining balances. Roatán and unknown destinations are excluded.",
    reference: "f045b25",
  },
  {
    date: "2026-12-06",
    version: "Web Admin",
    area: "Shipment details",
    platform: "Admin and Staff web",
    summary: "Unified the Admin and Staff shipment-detail dialogs so the same operational shipment information and actions are available in both views.",
    reference: "7f574fd",
  },
  {
    date: "2026-12-06",
    version: "Web Reports v1.2.5",
    area: "Reports",
    platform: "Admin web",
    summary: "Reports activity now shows the customer and tracking details needed to identify each reported shipment.",
    reference: "cbebfec",
  },
  {
    date: "2026-12-06",
    version: "Web Shipments",
    area: "Shipment lists",
    platform: "Admin and Staff web",
    summary: "Manual invoice records are excluded from physical shipment tabs so invoice-only records do not appear as packages awaiting warehouse workflow.",
    reference: "9731fb3",
  },
  {
    date: "2026-12-06",
    version: "Web Admin",
    area: "Labels and dispatches",
    platform: "Admin web",
    summary: "Improved label tracking visibility and ferry dispatch status presentation.",
    reference: "19beef4",
  },
  {
    date: "2026-12-05",
    version: "Web Portal",
    area: "Customer Portal alerts",
    platform: "Admin web and customer portal",
    summary: "Added managed customer-portal announcements with versioning and the ability to publish or remove a notice from customer view.",
    reference: "bdfe6fb",
  },
  {
    date: "2026-12-05",
    version: "Android 1.2.64 / code 1287",
    area: "Android workflow",
    platform: "Android app",
    summary: "Released the current Android workflow build with compatible rollback metadata and the existing signing certificate.",
    reference: "b1470ce",
  },
  {
    date: "2026-12-05",
    version: "Android 1.2.60 / code 1281",
    area: "Staff permissions and updater",
    platform: "Android app and web updater",
    summary: "Released the workflow-permission and updater improvements that preceded the current Android release.",
    reference: "20f2893",
  },
  {
    date: "2026-12-04",
    version: "Web Shipment Details",
    area: "Ferry status",
    platform: "Customer and Admin web",
    summary: "Shipment details now distinguish the normal workflow status from the separate ferry-dispatch status.",
    reference: "1656636",
  },
];
