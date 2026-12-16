import { NextResponse } from "next/server";

const LATEST_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/wVaBhWhbjXeIzOpN.apk?Expires=1797999830&Signature=mpe05o~8lIhmSYnHspcRzthp4-H8ZFO1fk8dvzyYc-3tvhpP9b5F8B3a5MqFw5TS1GVZGBlkFcUeL-UodRP9Xjmqi9vvqC5oZ9Tt8wg~jxUfAgeFFqJjhG~lFdVL3jBpwTkdXotQ9sFNTHL3FAJ8E9hCrB6c6u64TwWGUbBFYPkMtLHIqnhWuz7Q9woYGrTWAEEbFT8TmMNsqyh76mcLQ25IPc2inIVJaHC-cIRnBDmQ8HYN2HF4K8ccjXtKCQiiMEzs5kxTludkQg0kwMnNwKAzpU9~PMz0IpVQ2bul9YqRfN1sNVJH4q2uSCj4zXTSWl-CT770PvM7ZTphTS~7MQ__&Key-Pair-Id=K10M74EMLURLMC";
const ROLLBACK_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/kiVDLAIrOPsVLgUc.apk?Expires=1798000309&Signature=tQDrRBFE6l4-Kx-UKfG7LbVQW0ddt5iPDD0gYdzjVgVQvwZoNZae9aP3P19nsB29aWA1IXq0nZrF6wqTSkZKJcQRyHhL5yUjwoKBzZFFLurX7mibM5669y~2GmflUozbTD1i5E4mhHB9BL4ayoyvP562LMjw4-99-oj69nWC7eZelwx552tuMNyQvgPbiPq2~cJYfm81P9rPKduk~BOaU9EbbT2xM28WZXTzT~PmokC7wgoUSzV7JkKgjo9LxDeR028YFZq6bmnxmr7RB6THCr8gjCT0gKZzDzgBOb~jXPT1Y9nzfHBRf8JegHqjELB-E6SjhpFWpLG57nWM5Isqzg__&Key-Pair-Id=K10M74EMLURLMC";

export async function GET(request: Request) {
  const rollback = new URL(request.url).searchParams.get("rollback") === "1";
  // Legacy Android builds append download_attempt to this endpoint. Do not
  // forward that parameter to the signed CDN URL. Use 302 rather than 307:
  // older Expo/Android download handlers reliably follow the conventional
  // download redirect but can report a 307 response as a file error.
  return NextResponse.redirect(rollback ? ROLLBACK_APK_URL : LATEST_APK_URL, 302);
}
