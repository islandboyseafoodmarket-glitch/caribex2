import { NextResponse } from "next/server";

const LATEST_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/uKnPLRqQLGURceQK.apk?Expires=1797884130&Signature=j8zbFBz3mumWe1qYvOiVCUAJq4TDr3cHfVKQlsj3pMWkeLcx2RqXTyJEbMLAVFsybdC9juNNAtXqgv8L318HU2JCR32Qowh6iMkzVYae-85c9hBSokuHTsIF9PdeVE4pkTOY0y~q-wi3H0AexFOqPMKhjyGI92ngN2DzgJEIZMpVmCuCYTJFClL~34h9WaY6cN24xLQtRGqEfjdWdNyI5HX2P0e2MW5ch5gdFyNu~CsiZniyyp0WZRVh44hlU7r9J8qP7HFIfMR7AhU14b~FqeJ~31m6BN0mm4dBdha52-jUgwMZLxA3~a1mdYY6jrTWXnZ8SPngmT86WvWk~TS2ew__&Key-Pair-Id=K10M74EMLURLMC";
const ROLLBACK_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/lJaFtQviJTFKEMvj.apk?Expires=1797884737&Signature=koBGQmldkK0b4877ZeCbHEL8HCWV3aqhnesSENfpWGMnC0oSU6sMYt6-5U8Cri60tf-BycWspuEQlEN6Panml87Gs0j2ilJtLX2o2T0hBxFJXLr7yIPKVxiBVaZ3~g93xVqzTmMX7Z7O1TQptOGihV4NrvOLlzexvgeokNb3I5nOMB4HojNpCrRPek~KItPFbuhR9B0b41ymnMckLKy9j2RofWs-Xi4oqiMfhPJcrLhvJa7Hq1sfQPPz9XH8T6C4ntRuJmi46DwKY-JGt7r~B7avqibZ~4kR1eiGnXO6qaO-aozQiNWxu-F38ImaVHMISyIR5Pzre-fzldNR34uJhA__&Key-Pair-Id=K10M74EMLURLMC";

export async function GET(request: Request) {
  const rollback = new URL(request.url).searchParams.get("rollback") === "1";
  // Legacy Android builds append download_attempt to this endpoint. Do not
  // forward that parameter to the signed CDN URL. Proxy the APK bytes instead
  // of redirecting: older Expo/Android download handlers can report a 307
  // response as a file error instead of following it.
  const upstream = await fetch(rollback ? ROLLBACK_APK_URL : LATEST_APK_URL, {
    cache: "no-store",
  });
  if (!upstream.ok || !upstream.body) {
    return NextResponse.json({ error: "APK download unavailable" }, { status: 502 });
  }
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Content-Disposition": `attachment; filename="Caribex-Warehouse-Management-${rollback ? "1.2.76-rollback-code-1302" : "1.2.77"}.apk"`,
      "Content-Length": upstream.headers.get("content-length") || "",
      "Content-Type": "application/vnd.android.package-archive",
    },
  });
}
