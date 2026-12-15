import { NextResponse } from "next/server";

const LATEST_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/BMQYQPWVQwODGjcV.apk?Expires=1797971093&Signature=B~iRZ67lXhLpKLi4cK4JvQFC4iRgv46qabBvClSyHaUVCBMgIkhbW3ic18sREAKhxLOsNlEqTvHo32rq49T6QPrYhkxTiReSvR~EtwAq5UVNCOHfk6rlOV-AtiCy6eMkGrAjigh1gaIZajbxU92g5ZP~d7T~om06-b-whcp0E0LMjXUeyZbkFAVbcBzmS~jBW-O9Awr2aW4G6D-3KWvpXj5AR54wZG4nZnXqhkq~KAaBS~Eq5MAMqB09PKG8za9S6G7zSpBsrBJweTuuQWAv0E8cLprWhSI1q7EAbj4zJ2VbLJFO8cVOyH01Wa8t8r7yNBnQfxY2GONCnhvs-8TpVQ__&Key-Pair-Id=K10M74EMLURLMC";
const ROLLBACK_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/UOWBElELRvbPPMsf.apk?Expires=1797971093&Signature=L7-ayHcLNsdqH49g98iumOEqBEgc2dou0wBhPX1cnMxCOukyXgw72tj27roSTFbO57c609NF98nNSuN~WMtPKdtWsDb52j~lxDBxaXUpjnCMtoshiXRvdYQ9U52du8p~bS6~CzmdJezi9gSR3e4pVW8KNL2aBUUQxPuQ-defzl0gidYhwRuv~EZt5UQaZE~l9Kbg2lAiTxhZbmDJYigXRKP7q~FCZwAZrC4oDOAfV6GjN36J~iZm-i2SKrn-6c3kz6eySES8GTMRXW~c6TzSAg1JPrTqeITOlRMOjDw6rAjieZxfr1DFKCq9SJ-0iQsmjvpeIIu6UvkqPzwatGBNBg__&Key-Pair-Id=K10M74EMLURLMC";

export async function GET(request: Request) {
  const rollback = new URL(request.url).searchParams.get("rollback") === "1";
  // Legacy Android builds append download_attempt to this endpoint. Do not
  // forward that parameter to the signed CDN URL. Use 302 rather than 307:
  // older Expo/Android download handlers reliably follow the conventional
  // download redirect but can report a 307 response as a file error.
  return NextResponse.redirect(rollback ? ROLLBACK_APK_URL : LATEST_APK_URL, 302);
}
