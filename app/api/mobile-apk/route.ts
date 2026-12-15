import { NextResponse } from "next/server";

const LATEST_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/WdobRnjjpcxCBNQh.apk?Expires=1797970771&Signature=SeL5Fy1Y10BXDJ-PftT0K1jw8tBlXLavhNFTtXWRZxaXLHGPKy07aC63kOAHP-dflpdY2kh5diw57noBFv-DSYiwkSgq-IYPo3~ca6YsceDlYrAS6lvINrIyLTZpGnCvlW2lNBr1SIT7EXgBZ2PoWfcKuukZhuDdmSNON~BBpOOPapO~Fxotst29Sc6w-VhFnaZGKSVvxxE2FB9Ba80-SDBcM4ySbN7d4GdO~acGY3Q9MmQsLW7HweOE9j0UKMYBHTNvp9ls~BS8jvGR4yUvsujCdULO6vASVDCK8NeTi-CorHt9DwCS4QaeIlSkoObB8xde7QH4Yijw3UvQ6MdrYEg__&Key-Pair-Id=K10M74EMLURLMC";
const ROLLBACK_APK_URL = "https://private-us-east-1.manuscdn.com/user_upload_by_module/session_file/310519663449196187/wewhKDJiPQCjWHEh.apk?Expires=1797970772&Signature=efEaTxLBv~6I7OPZMhuxjY5Kpo2AduVYGnvsS6PFVFSmEmAw-rwFNOF8DhVagGt7RBBifg6YPQeANq1kZPZZ4KkrvtXoQZ9nN36wjC~Jr4axIb39SFGLoq6QGMeCSZqW8nTivHl3CfD7RelKstZHo6VBGyAae8uJ4XkSxJGFvuQlfm~Tr4bO70tfeLwphXVIwW11dU-4dG7DwG5l-12XLZqrRn2DIl7bYYxBuT8rrQSUgvZz7MSPGZkw88TXjod-HEP54id~SwbsfXR9NUClLRPsrclYXImw-10StMR95eCVCcihE5JNcPx6rhCA9vrATqzLvOyxhOru1Q__&Key-Pair-Id=K10M74EMLURLMC";

export async function GET(request: Request) {
  const rollback = new URL(request.url).searchParams.get("rollback") === "1";
  // Legacy Android builds append download_attempt to this endpoint. Do not
  // forward that parameter to the signed CDN URL. Use 302 rather than 307:
  // older Expo/Android download handlers reliably follow the conventional
  // download redirect but can report a 307 response as a file error.
  return NextResponse.redirect(rollback ? ROLLBACK_APK_URL : LATEST_APK_URL, 302);
}
