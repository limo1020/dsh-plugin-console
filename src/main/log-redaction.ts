export function safeLogText(text: string): string {
  // Most activity lines are progress messages and package names. Only run the
  // URL and query patterns when their mandatory separators are present.
  let out = text
  if (out.includes('://') && out.includes('@')) {
    out = out.replace(/([\w+.-]+:\/\/)[^/\s?#]*@/g, '$1[已隐藏]@')
  }
  if (out.includes('=') && (out.includes('?') || out.includes('&'))) {
    out = out.replace(/([?&](?:[^=&\s]*(?:token|key|signature|credential)|sig|auth|password)=)[^&#\s]+/gi, '$1[已隐藏]')
  }
  return out
    .replace(/((?:_authToken|_auth|password|proxy-authorization|authorization)\s*[:=]\s*)(?:"[^"]*"|(?:basic |bearer )?[^\s,;]+)/gi, '$1[已隐藏]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|npm_[A-Za-z0-9]{20,})\b/g, '[已隐藏]')
}
