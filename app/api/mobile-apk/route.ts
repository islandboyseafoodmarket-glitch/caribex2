import { NextResponse } from "next/server";

const LATEST_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/jVdIkiPefUfiGpuO.apk?Expires=1798156730&Signature=mm4opi~S5gCk7ftkCxzCTPckLNpbCwLkscW4WekokN8ZoaHEyXrz~ttRix7jaYnLV9V~we8s9ddtnwdG2djyM5xGV-ewyEdw2QMtVrMsap47szhhaa2V-CiNXVxeRdTU6sRJfVqrqax2u~XaWad0ZeBdm5UJhbgiWBc8iHyvXOTxIyAG7mVU5DQ9CeXzE7jYyTrqk5QI5BBXEwgvTdzx4BbDQvBvOrgx2cj9PRFS~LUU9RblNIatiIOUEBUouvN6TldLhcpbpYeXkf4~3PPZH-Hk~S3c0nsYKJRRv9iLwAMFxXaxKbYxZiqXLiQygpH7JoCRx1erSxUEgtrikGEhxw__&Key-Pair-Id=K10M74EMLURLMC";
const ROLLBACK_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/ovDmeqRpijSFSDGC.apk?Expires=1798156705&Signature=PgBchxwk9T1ih4dMObOgP8Vj6XqoO8mEvVIsKobtu84SfF0--CI56MipME9qLkoE59rv-57mkpvSBpnxI5dJL1u57qkoEavD4c096y8~pBfBV-o0OiRzje334T9pLdZGspl26vCYt0nqLl~HFgLwDSc9Opw~4CnydAHNKxmxGGjP48y277fZUiV6jUe92ZBuJTLOcxKAo6zeXs9y2YHvW9wsOUitak6Yoci0kx4Q-o38G0hwMAfIIyCOIYzTHpP-FwxBlWXYnOpH-kQlsYmfs9oIKShlay5E-CykyTp3Tz5gAqjDOJe2gxi58YI4DGcp3nRCXJfvlZhEibHhzNrc9Q__&Key-Pair-Id=K10M74EMLURLMC";

export async function GET(request: Request) {
  const rollback = new URL(request.url).searchParams.get("rollback") === "1";
  // Legacy Android builds append download_attempt to this endpoint. Do not
  // forward that parameter to the signed CDN URL. Use 302 rather than 307:
  // older Expo/Android download handlers reliably follow the conventional
  // download redirect but can report a 307 response as a file error.
  return NextResponse.redirect(rollback ? ROLLBACK_APK_URL : LATEST_APK_URL, 302);
}
