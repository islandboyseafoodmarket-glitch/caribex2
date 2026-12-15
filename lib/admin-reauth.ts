import { createClient } from "@supabase/supabase-js";
import { supabase } from "./supabaseClient";

/** Re-authenticate the current account with its password without persisting a second client session. */
export async function reauthenticateCurrentUser(password: string): Promise<string> {
  const normalizedPassword = password;
  if (!normalizedPassword) throw new Error("Enter your current password to continue.");

  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const currentUser = sessionData.session?.user;
  if (sessionError || !currentUser?.id || !currentUser.email) {
    throw new Error("Could not identify the signed-in account. Please sign in again.");
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error("Password verification is unavailable. Please contact an administrator.");
  }

  const verificationClient = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const { data, error } = await verificationClient.auth.signInWithPassword({
    email: currentUser.email,
    password: normalizedPassword,
  });
  if (error || !data.user || data.user.id !== currentUser.id || !data.session?.access_token) {
    throw new Error("The password could not be verified. Check it and try again.");
  }
  return data.session.access_token;
}
