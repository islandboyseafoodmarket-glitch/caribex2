import { NextResponse } from "next/server";

const LATEST_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/kldoLCAzHSsPIVkg.apk?Expires=1797975348&Signature=AAu2MxhOTqAcIwCZxwyP4EANiHwZ5smMhNN9vrEgRovYjamVjxY5mFoSn1xh5Jv4Q15~LPOSL1NEvS9a5ZtJKAsL1dIak6RY57u8FvF8fTeX8TjoPSwIdtMW2BbHcsOJ63EGzQI2yEDjnlWw1tM9wnaoZh3KVH-OgKY~TKNRtoVYFiiIH1~qbfOco2ZDIi1A4PyHEQsR4bG4WsKj9S3VoOhA2ckzlRYaofA9Ycg03n0fzi06RB5ieOciWCWav3GcWoO-qDwEpqzq6g2vqtrJYRiZjqQR6f7ZvMDuADg66TlqD5U9ZPw8ddrc~L2QGAs2HIJUP8LKN9VngAA-mzOkdQ__&Key-Pair-Id=K10M74EMLURLMC";
const ROLLBACK_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/UOWBElELRvbPPMsf.apk?Expires=1797971093&Signature=L7-ayHcLNsdqH49g98iumOEqBEgc2dou0wBhPX1cnMxCOukyXgw72tj27roSTFbO57c609NF98nNSuN~WMtPKdtWsDb52j~lxDBxaXUpjnCMtoshiXRvdYQ9U52du8p~bS6~CzmdJezi9gSR3e4pVW8KNL2aBUUQxPuQ-defzl0gidYhwRuv~EZt5UQaZE~l9Kbg2lAiTxhZbmDJYigXRKP7q~FCZwAZrC4oDOAfV6GjN36J~iZm-i2SKrn-6c3kz6eySES8GTMRXW~c6TzSAg1JPrTqeITOlRMOjDw6rAjieZxfr1DFKCq9SJ-0iQsmjvpeIIu6UvkqPzwatGBNBg__&Key-Pair-Id=K10M74EMLURLMC";

export async function GET(request: Request) {
  const rollback = new URL(request.url).searchParams.get("rollback") === "1";
  // Legacy Android builds append download_attempt to this endpoint. Do not
  // forward that parameter to the signed CDN URL. Use 302 rather than 307:
  // older Expo/Android download handlers reliably follow the conventional
  // download redirect but can report a 307 response as a file error.
  return NextResponse.redirect(rollback ? ROLLBACK_APK_URL : LATEST_APK_URL, 302);
}
