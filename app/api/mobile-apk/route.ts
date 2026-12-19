import { NextResponse } from "next/server";

const LATEST_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/qQoeouuOszIEfuTM.apk?Expires=1798247026&Signature=Q6hQlJerPY8l~FEfO4xoF4Tv4vGMMCZPkAVINt6RqTXB~MZXXmp5vB9UrifnDvzY65ELrM~ZfBqmtOfW-Y8nAW1f5psZL8P~8lrLdVd4cRRFJVb6ueEZAio9O01RpHUtW2bEPOG4TgUUqym8GvvDPBidXbSAdF2twbZ5dI2W22kKhrxcuo2oOlY~YfYPqkHO9DrOaG7Q-Jxap8pz7RJOEyeQsNrgVVQ9XMBNMZNWDO~knIwuDolMMEkh8plqs0PiFKuiECiuMYgSZYKalC7sv5ssWIofxumDPXWvpn7wPeGDA4XbWTWs3mUAIhas4cWHhWMxi4N4fMhrbgT31FUanw__&Key-Pair-Id=K10M74EMLURLMC";
const ROLLBACK_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/QxIlxHpogQelcdbM.apk?Expires=1798247497&Signature=YRFzdeO2rtoMdS6-0NTbMXRo0RLwaRvGDzpEvikF0Ej8vKP5DuO7BLXSbDVyRTuTOsNzwa-m2kjysjocap3NiuGp-zjFp8ORjVKeY9VYtIB3iyn7Yhm7W6ho9TSIXpStRx2VfcVj0rM8gBzBSGdBel-YsaQXphakhlEDizak9~Npx51ozGmm5IUDVoZ0cLypGXuO3sYU6z9XrZ1oq2RjBpaAIzsZCDIxQxZSb5XH8Vy1TYxr2GFYFaWztaI6NWXTuaILFEw67nyT6pbtljdOSYkKgs2I3CXkYybho-JirO8FtVt0uQIoEqOjcIzV~4EWZ3EP6U5mqW8vAjaBw2mCRQ__&Key-Pair-Id=K10M74EMLURLMC";

export async function GET(request: Request) {
  const rollback = new URL(request.url).searchParams.get("rollback") === "1";
  // Legacy Android builds append download_attempt to this endpoint. Do not
  // forward that parameter to the signed CDN URL. Use 302 rather than 307:
  // older Expo/Android download handlers reliably follow the conventional
  // download redirect but can report a 307 response as a file error.
  const response = NextResponse.redirect(rollback ? ROLLBACK_APK_URL : LATEST_APK_URL, 302);
  response.headers.set("Cache-Control", "no-store, max-age=0");
  return response;
}
