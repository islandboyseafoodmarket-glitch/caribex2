import { NextResponse } from "next/server";

const LATEST_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/xlDStoNpPYURdlmI.apk?Expires=1798066821&Signature=dR8wvx-CdO4A~Nv3iWGjXtZ~56SrGsLGyEtJQEAV6weEM4MkXdiHXgKvJv7DnnSFGPLnIXi4Vm~qs5ZCITFbnAS8Cf34H1SLFbUE1d0hsypWVHcJUXLnbQg7VHXEi0ORatN6aIiSg-WE6ZRhmRuECM0jO2CDA5-lj8GOJsArhu4XJ1HfMrYV4PrSC2Cge~30V3DS81nn1-ECaTiXPHvlUCLs8bwh8FCl~3J-L3hFNXFTaaIJ8VpFHRTVB-RlRnqc2cYhFrg7Kb65sYGWtyPbZKPYSYhDdQZshadB8pIWk9qT~rAA-nqO6Bl3ieGsvgOrS4VXSdIghBQlZ1CHtQ2T~w__&Key-Pair-Id=K10M74EMLURLMC";
const ROLLBACK_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/kiVDLAIrOPsVLgUc.apk?Expires=1798000309&Signature=tQDrRBFE6l4-Kx-UKfG7LbVQW0ddt5iPDD0gYdzjVgVQvwZoNZae9aP3P19nsB29aWA1IXq0nZrF6wqTSkZKJcQRyHhL5yUjwoKBzZFFLurX7mibM5669y~2GmflUozbTD1i5E4mhHB9BL4ayoyvP562LMjw4-99-oj69nWC7eZelwx552tuMNyQvgPbiPq2~cJYfm81P9rPKduk~BOaU9EbbT2xM28WZXTzT~PmokC7wgoUSzV7JkKgjo9LxDeR028YFZq6bmnxmr7RB6THCr8gjCT0gKZzDzgBOb~jXPT1Y9nzfHBRf8JegHqjELB-E6SjhpFWpLG57nWM5Isqzg__&Key-Pair-Id=K10M74EMLURLMC";

export async function GET(request: Request) {
  const rollback = new URL(request.url).searchParams.get("rollback") === "1";
  // Legacy Android builds append download_attempt to this endpoint. Do not
  // forward that parameter to the signed CDN URL. Use 302 rather than 307:
  // older Expo/Android download handlers reliably follow the conventional
  // download redirect but can report a 307 response as a file error.
  return NextResponse.redirect(rollback ? ROLLBACK_APK_URL : LATEST_APK_URL, 302);
}
