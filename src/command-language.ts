/** Language for user-facing command text. Never used to select a wire format. */
export function commandLanguage(env: NodeJS.ProcessEnv = process.env): "en" | "ar" {
  if (env.ORBIT_LANG === "ar" || env.ORBIT_LANG === "en") return env.ORBIT_LANG;
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANGUAGE || env.LANG || "";
  return /^ar(?:$|[-_.@:])/i.test(locale) ? "ar" : "en";
}
