import { createClient } from "@supabase/supabase-js";

// TEST BRANCH ONLY - DO NOT MERGE.
// Always uses the "KHL Tracker Testing" database, whatever Vercel is set to,
// so nothing done here can reach the real records. The key is a publishable
// (browser) key; the database itself only opens for the owner's login.
const supabaseUrl = "https://hkcgdzlpmgjpwuooyqyf.supabase.co";
const supabaseKey = "sb_publishable_NalaG87we_o3y2rtRsgX6A_BV9amhsJ";

export const supabase = createClient(supabaseUrl, supabaseKey);
