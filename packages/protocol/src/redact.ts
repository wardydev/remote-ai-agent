export function redactText(text: string, secrets: string[] = []): string {
  let output = text;
  for (const secret of secrets.filter(value => value.length >= 6).sort((a,b) => b.length-a.length)) output = output.split(secret).join('[REDACTED]');
  return output.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+/gi,'Bearer [REDACTED]')
    .replace(/((?:^|\n)\s*(?:cookie|set-cookie)\s*:\s*)[^\r\n]*/gi,'$1[REDACTED]')
    .replace(/([?&](?:code|authorization_code|session|sessionid|access_token|refresh_token|id_token|cookies?)=)[^&'"\s)]+/gi,'$1[REDACTED]')
    .replace(/(["'](?:cookies?|set-cookie|session|sessionid|access_token|refresh_token|id_token|authorization|proxy_password|proxy_username|proxyUser|proxyPass)["']\s*:\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi,'$1"[REDACTED]"')
    .replace(/\b([A-Za-z0-9.-]+:\d{1,5}):[^:\s"']+:[^\s"']+/g,'$1:[REDACTED]')
    .replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g,'[REDACTED]')
    .replace(/\bsk-(?:di-|proj-)?[A-Za-z0-9_-]{10,}/g,'[REDACTED]')
    .replace(/([?&](?:api[-_]?key|token|password|authkey|appkey|cookie)=)[^&'"\s)]+/gi,'$1[REDACTED]')
    .replace(/(\b(?:https?|socks5?):\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[REDACTED]@')
    .replace(/(\$?[\w]*(?:appkey|authkey|password|passwd|token|secret|api[_-]?key|cookie)[\w]*\s*=\s*)(?:"[^"\r\n]*"|'[^'\r\n]*')/gi,'$1"[REDACTED]"')
    .replace(/((?:x-api-key|authorization)\s*:\s*)[^'"\r\n]+/gi,'$1[REDACTED]')
    .replace(/(["'](?:appkey|authkey|password|passwd|token|secret|api[_-]?key)["']\s*(?:=>|:)\s*)["'][^'"\r\n]*["']/gi,'$1"[REDACTED]"')
    .replace(/((?:password|passwd|token|secret|api[_-]?key)\s*=\s*)[^\s,'";]+/gi,'$1[REDACTED]')
    .replace(/((?:password|passwd|token|secret|api[_-]?key)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,'$1[REDACTED]')
    .replace(/\b(?:62|08)\d{8,14}\b/g,'[PHONE_REDACTED]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[EMAIL_REDACTED]')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g,'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'');
}
